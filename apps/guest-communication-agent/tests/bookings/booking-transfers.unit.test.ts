import type { SupabaseClient } from "@supabase/supabase-js";
import { NonRetriableError } from "inngest";
import { describe, expect, it, vi } from "vitest";
import {
  type DueTransfer,
  type TransferRecordOutcome,
  claimDueTransfersRpc,
  recordTransferRpc,
} from "@/bookings/booking-db";
import {
  ACCOUNT_NOT_READY_ERROR,
  type CreateTransferArgs,
  DISPUTED,
  NOTHING_TO_PAY_OUT,
  REFUNDED_OUTSIDE_APP,
  type TransferDeps,
  type TransferOutcome,
  type TransferSummary,
  reconcileTransfer,
  redactStripeIds,
  runBookingTransfers,
  transferBooking,
} from "@/bookings/booking-transfers";
import { memoizingStep } from "../tenant-agent/memoizing-step";

vi.mock("@/lib/supabase.js", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/stripe/client", () => ({ agentStripe: vi.fn() }));

const BOOKING = "00000000-0000-0000-000b-0000000000b1";
const BOOKING_2 = "00000000-0000-0000-000b-0000000000b2";
const TENANT = "00000000-0000-0000-0000-00000000000a";
const ACCOUNT = "acct_test_host";

function due(overrides: Partial<DueTransfer> = {}): DueTransfer {
  return {
    booking_id: BOOKING,
    tenant_id: TENANT,
    // Not any total: the amount sent must be this claimed integer.
    amount_cents: 17777,
    currency: "EUR",
    stripe_account_id: ACCOUNT,
    stripe_charge_id: "ch_test_1",
    stripe_payment_intent_id: "pi_test_1",
    transfers_active: true,
    ...overrides,
  };
}

function fakeDeps(
  existing: TransferSummary[] = [],
  overrides: Partial<TransferDeps> = {},
  charge: { amountRefunded: number; disputed: boolean } = { amountRefunded: 0, disputed: false },
) {
  const calls: string[] = [];
  const created: { args: CreateTransferArgs; key: string }[] = [];
  const stripe = {
    listByGroup: vi.fn(async (group: string) => {
      calls.push(`list:${group}`);
      return existing;
    }),
    retrieveCharge: vi.fn(async (chargeId: string) => {
      calls.push(`charge:${chargeId}`);
      return charge;
    }),
    create: vi.fn(async (args: CreateTransferArgs, key: string): Promise<TransferSummary> => {
      calls.push("create");
      created.push({ args, key });
      return { id: "tr_new", destination: args.destination, amount: args.amount, reversed: false };
    }),
  };
  const deps = {
    stripe,
    latestChargeId: vi.fn(async (paymentIntentId: string): Promise<string | null> => {
      void paymentIntentId;
      return "ch_latest";
    }),
    record: vi.fn(async (bookingId: string, transferId: string): Promise<TransferRecordOutcome> => {
      void bookingId;
      void transferId;
      return "recorded";
    }),
    release: vi.fn(async (bookingId: string, error: string) => {
      void bookingId;
      void error;
      return true;
    }),
    skip: vi.fn(async (bookingId: string, reason: string) => {
      void bookingId;
      void reason;
      return true;
    }),
    ...overrides,
  };
  return { deps, stripe, calls, created };
}

describe("transferBooking", () => {
  it("lists the group and checks the charge before creating, with the claimed amount", async () => {
    const { deps, calls, created } = fakeDeps();
    await expect(transferBooking(due(), deps)).resolves.toBe("transferred");
    expect(calls).toEqual([`list:${BOOKING}`, "charge:ch_test_1", "create"]);
    expect(created).toEqual([
      {
        args: {
          amount: 17777,
          currency: "eur",
          destination: ACCOUNT,
          transfer_group: BOOKING,
          source_transaction: "ch_test_1",
          metadata: { booking_id: BOOKING, tenant_id: TENANT },
        },
        key: `booking-transfer-${BOOKING}`,
      },
    ]);
    expect(deps.record).toHaveBeenCalledWith(BOOKING, "tr_new");
    expect(deps.latestChargeId).not.toHaveBeenCalled();
  });

  it("records an existing transfer to the same account and amount, never creating", async () => {
    const { deps, stripe } = fakeDeps([
      { id: "tr_old", destination: ACCOUNT, amount: 17777, reversed: false },
    ]);
    await expect(transferBooking(due(), deps)).resolves.toBe("found_existing");
    expect(stripe.create).not.toHaveBeenCalled();
    expect(deps.record).toHaveBeenCalledWith(BOOKING, "tr_old");
  });

  it("ignores a fully reversed transfer in the group", async () => {
    const { deps, stripe } = fakeDeps([
      { id: "tr_reversed", destination: ACCOUNT, amount: 17777, reversed: true },
    ]);
    await expect(transferBooking(due(), deps)).resolves.toBe("transferred");
    expect(stripe.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["another account", { destination: "acct_other", amount: 17777 }],
    ["another amount", { destination: ACCOUNT, amount: 17776 }],
  ])("refuses a transfer in the group to %s: no create, no record", async (_, transfer) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps, stripe } = fakeDeps([{ id: "tr_odd", reversed: false, ...transfer }]);
    await expect(transferBooking(due(), deps)).rejects.toBeInstanceOf(NonRetriableError);
    expect(stripe.create).not.toHaveBeenCalled();
    expect(deps.record).not.toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toMatch(/acct_/);
    error.mockRestore();
  });

  it("uses the intent's latest charge when the payment has none", async () => {
    const { deps, created } = fakeDeps();
    await transferBooking(due({ stripe_charge_id: null }), deps);
    expect(deps.latestChargeId).toHaveBeenCalledWith("pi_test_1");
    expect(created[0]?.args.source_transaction).toBe("ch_latest");
  });

  it("throws (retry) when the intent has no charge yet, without creating", async () => {
    const { deps, stripe } = fakeDeps([], { latestChargeId: vi.fn(async () => null) });
    await expect(transferBooking(due({ stripe_charge_id: null }), deps)).rejects.toThrow(
      "no charge yet",
    );
    expect(stripe.create).not.toHaveBeenCalled();
  });

  it.each([
    ["transfers are not active", { transfers_active: false }],
    ["there is no account", { stripe_account_id: null }],
  ])(
    "releases the claim when %s and the group is empty, after a clean charge read",
    async (_, overrides) => {
      const { deps, stripe } = fakeDeps();
      await expect(transferBooking(due(overrides), deps)).resolves.toBe("account_not_ready");
      expect(stripe.listByGroup).toHaveBeenCalledWith(BOOKING);
      expect(stripe.retrieveCharge).toHaveBeenCalledWith("ch_test_1");
      expect(deps.release).toHaveBeenCalledWith(BOOKING, ACCOUNT_NOT_READY_ERROR);
      expect(deps.skip).not.toHaveBeenCalled();
      expect(stripe.create).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["transfers are not active", { transfers_active: false }],
    ["there is no account", { stripe_account_id: null }],
  ])(
    "skips a charge refunded or disputed in Stripe when %s, never releasing",
    async (_, overrides) => {
      const refunded = fakeDeps([], {}, { amountRefunded: 500, disputed: false });
      await expect(transferBooking(due(overrides), refunded.deps, vi.fn())).resolves.toBe(
        "skipped_refunded",
      );
      expect(refunded.deps.skip).toHaveBeenCalledWith(BOOKING, REFUNDED_OUTSIDE_APP);
      expect(refunded.deps.release).not.toHaveBeenCalled();

      const disputed = fakeDeps([], {}, { amountRefunded: 0, disputed: true });
      await expect(transferBooking(due(overrides), disputed.deps, vi.fn())).resolves.toBe(
        "skipped_disputed",
      );
      expect(disputed.deps.skip).toHaveBeenCalledWith(BOOKING, DISPUTED);
      expect(disputed.deps.release).not.toHaveBeenCalled();
    },
  );

  it("releases the claim of a host who is not ready when the intent has no charge yet", async () => {
    const { deps, stripe } = fakeDeps([], { latestChargeId: vi.fn(async () => null) });
    await expect(
      transferBooking(due({ transfers_active: false, stripe_charge_id: null }), deps),
    ).resolves.toBe("account_not_ready");
    expect(deps.release).toHaveBeenCalledWith(BOOKING, ACCOUNT_NOT_READY_ERROR);
    expect(stripe.retrieveCharge).not.toHaveBeenCalled();
    expect(stripe.create).not.toHaveBeenCalled();
  });

  it("records a transfer already sent to the account when the account is no longer ready, never releasing", async () => {
    const { deps, stripe } = fakeDeps([
      { id: "tr_sent", destination: ACCOUNT, amount: 17777, reversed: false },
    ]);
    await expect(transferBooking(due({ transfers_active: false }), deps)).resolves.toBe(
      "found_existing",
    );
    expect(deps.record).toHaveBeenCalledWith(BOOKING, "tr_sent");
    expect(deps.release).not.toHaveBeenCalled();
    expect(stripe.create).not.toHaveBeenCalled();
  });

  it("refuses a live transfer in the group of a booking without an account", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps } = fakeDeps([
      { id: "tr_sent", destination: ACCOUNT, amount: 17777, reversed: false },
    ]);
    await expect(
      transferBooking(due({ stripe_account_id: null, transfers_active: false }), deps),
    ).rejects.toBeInstanceOf(NonRetriableError);
    expect(deps.release).not.toHaveBeenCalled();
    expect(deps.record).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it.each([
    [
      "refunded outside the app",
      { amountRefunded: 500, disputed: false },
      REFUNDED_OUTSIDE_APP,
      "skipped_refunded",
    ],
    [
      "fully refunded and disputed",
      { amountRefunded: 17777, disputed: true },
      REFUNDED_OUTSIDE_APP,
      "skipped_refunded",
    ],
    ["disputed", { amountRefunded: 0, disputed: true }, DISPUTED, "skipped_disputed"],
  ] as const)(
    "skips a charge %s: no transfer, a warning without Stripe ids",
    async (_, charge, reason, outcome) => {
      const warn = vi.fn();
      const { deps, stripe } = fakeDeps([], {}, charge);
      await expect(transferBooking(due(), deps, warn)).resolves.toBe(outcome);
      expect(stripe.retrieveCharge).toHaveBeenCalledWith("ch_test_1");
      expect(deps.skip).toHaveBeenCalledWith(BOOKING, reason);
      expect(stripe.create).not.toHaveBeenCalled();
      expect(deps.record).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        "[transfers] charge refunded or disputed outside the app, not paid out",
        { booking_id: BOOKING, reason },
      );
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/\b(acct|ch|pi)_/);
    },
  );

  it("checks the intent's latest charge when the payment has none", async () => {
    const { deps, stripe } = fakeDeps([], {}, { amountRefunded: 1, disputed: false });
    await expect(transferBooking(due({ stripe_charge_id: null }), deps, vi.fn())).resolves.toBe(
      "skipped_refunded",
    );
    expect(stripe.retrieveCharge).toHaveBeenCalledWith("ch_latest");
  });

  it("skips a zero amount without Stripe", async () => {
    const { deps, stripe } = fakeDeps();
    await expect(transferBooking(due({ amount_cents: 0 }), deps)).resolves.toBe("skipped_zero");
    expect(deps.skip).toHaveBeenCalledWith(BOOKING, NOTHING_TO_PAY_OUT);
    expect(stripe.listByGroup).not.toHaveBeenCalled();
    expect(stripe.retrieveCharge).not.toHaveBeenCalled();
  });

  it("is already_transferred when the database already has the transfer", async () => {
    const { deps } = fakeDeps([], { record: vi.fn(async () => "already_recorded" as const) });
    await expect(transferBooking(due(), deps)).resolves.toBe("already_transferred");
  });
});

describe("runBookingTransfers", () => {
  it("retries a failed create through the step with the same idempotency key, once recorded", async () => {
    const { step, memo } = memoizingStep();
    const { deps, stripe, created } = fakeDeps();
    let attempts = 0;
    stripe.create.mockImplementation(async (args: CreateTransferArgs, key: string) => {
      attempts += 1;
      created.push({ args, key });
      if (attempts === 1) {
        throw new Error("Stripe error (rate_limit)");
      }
      return {
        id: "tr_retry",
        destination: args.destination,
        amount: args.amount,
        reversed: false,
      };
    });
    const runOne = (row: DueTransfer) =>
      step.run(`transfer-${row.booking_id}`, () =>
        transferBooking(row, deps),
      ) as Promise<TransferOutcome>;

    await expect(runOne(due())).rejects.toThrow("rate_limit");
    await expect(runOne(due())).resolves.toBe("transferred");
    // A later execution of the same run returns the memoized result.
    await expect(runOne(due())).resolves.toBe("transferred");
    expect(created.map((call) => call.key)).toEqual([
      `booking-transfer-${BOOKING}`,
      `booking-transfer-${BOOKING}`,
    ]);
    expect(deps.record).toHaveBeenCalledTimes(1);
    expect(deps.record).toHaveBeenCalledWith(BOOKING, "tr_retry");
    expect(memo.has(`transfer-${BOOKING}`)).toBe(true);
  });

  it("notes a failed booking, counts it and keeps the batch going", async () => {
    const log = vi.fn();
    const noteError = vi.fn(async () => "noted" as const);
    const runOne = vi.fn(async (row: DueTransfer): Promise<TransferOutcome> => {
      if (row.booking_id === BOOKING) {
        throw new Error(`No such destination: '${ACCOUNT}' for charge ch_test_1`);
      }
      return "transferred";
    });
    const counts = await runBookingTransfers({
      claim: async () => [due(), due({ booking_id: BOOKING_2 })],
      runOne,
      reconcile: async () => null,
      noteError,
      log,
    });
    expect(counts).toEqual({ failed: 1, transferred: 1 });
    expect(runOne).toHaveBeenCalledTimes(2);
    expect(noteError).toHaveBeenCalledWith(
      BOOKING,
      "No such destination: 'acct_***' for charge ch_***",
    );
    expect(log).toHaveBeenLastCalledWith("[transfers] run", { failed: 1, transferred: 1 });
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toMatch(/acct_[A-Za-z0-9]/);
    expect(logged).not.toMatch(/ch_[A-Za-z0-9]/);
  });

  it("keeps going when noting the error fails too", async () => {
    const log = vi.fn();
    const counts = await runBookingTransfers({
      claim: async () => [due(), due({ booking_id: BOOKING_2 })],
      runOne: async (row) => {
        if (row.booking_id === BOOKING) {
          throw new Error("boom");
        }
        return "skipped_zero";
      },
      reconcile: async () => null,
      noteError: async () => {
        throw new Error("database down");
      },
      log,
    });
    expect(counts).toEqual({ failed: 1, skipped_zero: 1 });
  });

  it.each([
    ["failed", 1],
    ["noted", 0],
    ["not_pending", 0],
  ] as const)("logs one error when noting the failure answers %s: %i", async (note, errors) => {
    const error = vi.fn();
    await runBookingTransfers({
      claim: async () => [due()],
      runOne: async () => {
        throw new Error("Stripe error (api_error)");
      },
      reconcile: async () => null,
      noteError: async () => note,
      log: vi.fn(),
      error,
    });
    expect(error).toHaveBeenCalledTimes(errors);
    if (errors > 0) {
      expect(error).toHaveBeenCalledWith("[transfers] payout failed for good", {
        booking_id: BOOKING,
        failures: 3,
      });
    }
  });

  it("counts every outcome and logs no account or charge id", async () => {
    const log = vi.fn();
    const outcomes: TransferOutcome[] = ["transferred", "account_not_ready", "transferred"];
    const rows = outcomes.map((_, index) => due({ booking_id: `booking-${index}` }));
    const counts = await runBookingTransfers({
      claim: async () => rows,
      runOne: async (row) => outcomes[Number(row.booking_id.slice(8))]!,
      reconcile: async () => null,
      noteError: async () => "noted" as const,
      log,
    });
    expect(counts).toEqual({ transferred: 2, account_not_ready: 1 });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/\b(acct|ch)_/);
  });
});

describe("a transfer sent at Stripe never ends as failed", () => {
  // The group is empty until create ran, then holds the new transfer.
  function sentDeps(record: TransferDeps["record"]) {
    const fake = fakeDeps([], { record });
    fake.stripe.listByGroup.mockImplementation(async () =>
      fake.stripe.create.mock.calls.length > 0
        ? [{ id: "tr_new", destination: ACCOUNT, amount: 17777, reversed: false }]
        : [],
    );
    return fake;
  }

  it("created, then record failed 3 times never notes an error", async () => {
    const { deps, stripe } = sentDeps(
      vi.fn(async (): Promise<TransferRecordOutcome> => {
        throw new Error("database down");
      }),
    );
    const noteError = vi.fn(async () => "failed" as const);
    const error = vi.fn();
    for (let run = 0; run < 3; run += 1) {
      await expect(
        runBookingTransfers({
          claim: async () => [due()],
          runOne: (row) => transferBooking(row, deps),
          reconcile: (row) => reconcileTransfer(row, deps),
          noteError,
          log: vi.fn(),
          error,
        }),
      ).resolves.toEqual({ failed: 1 });
    }
    expect(stripe.create).toHaveBeenCalledTimes(1);
    expect(noteError).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(3);
    expect(error).toHaveBeenCalledWith("[transfers] transfer sent but not recorded", {
      booking_id: BOOKING,
    });
  });

  it("records a sent transfer after a failed record", async () => {
    let records = 0;
    const { deps } = sentDeps(
      vi.fn(async (): Promise<TransferRecordOutcome> => {
        records += 1;
        if (records === 1) {
          throw new Error("database down");
        }
        return "recorded";
      }),
    );
    const noteError = vi.fn(async () => "noted" as const);
    const log = vi.fn();
    await expect(
      runBookingTransfers({
        claim: async () => [due()],
        runOne: (row) => transferBooking(row, deps),
        reconcile: (row) => reconcileTransfer(row, deps),
        noteError,
        log,
      }),
    ).resolves.toEqual({ found_existing: 1 });
    expect(noteError).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("[transfers] recorded a sent transfer after an error", {
      booking_id: BOOKING,
    });
  });

  it.each([
    ["finds nothing", async () => null],
    [
      "throws a group mismatch",
      async () => {
        throw new NonRetriableError("[transfers] transfer group mismatch");
      },
    ],
    [
      "fails as a step with a group mismatch (StepError keeps the name only)",
      async () => {
        const stepError = new Error("[transfers] transfer group mismatch");
        stepError.name = "NonRetriableError";
        throw stepError;
      },
    ],
  ])("still notes the error when the reconcile %s", async (_, reconcile) => {
    const noteError = vi.fn(async () => "noted" as const);
    await expect(
      runBookingTransfers({
        claim: async () => [due()],
        runOne: async () => {
          throw new Error("boom");
        },
        reconcile,
        noteError,
        log: vi.fn(),
      }),
    ).resolves.toEqual({ failed: 1 });
    expect(noteError).toHaveBeenCalledTimes(1);
    expect(noteError).toHaveBeenCalledWith(BOOKING, "boom");
  });

  it("leaves the booking pending, uncounted, when the reconcile fails for another reason", async () => {
    const noteError = vi.fn(async () => "noted" as const);
    const error = vi.fn();
    await expect(
      runBookingTransfers({
        claim: async () => [due()],
        runOne: async () => {
          throw new Error("boom");
        },
        reconcile: async () => {
          throw new Error("Stripe error (api_error) for ch_test_1");
        },
        noteError,
        log: vi.fn(),
        error,
      }),
    ).resolves.toEqual({ failed: 1 });
    expect(noteError).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith("[transfers] reconcile failed, left pending", {
      booking_id: BOOKING,
      error: "Stripe error (api_error) for ch_***",
    });
  });

  it("reconcileTransfer finds nothing for a zero amount or an empty group", async () => {
    const { deps, stripe } = fakeDeps();
    await expect(reconcileTransfer(due({ amount_cents: 0 }), deps)).resolves.toBeNull();
    expect(stripe.listByGroup).not.toHaveBeenCalled();
    await expect(reconcileTransfer(due(), deps)).resolves.toBeNull();
    expect(deps.record).not.toHaveBeenCalled();
  });
});

describe("redactStripeIds", () => {
  it("hides account, charge and intent ids but keeps the text", () => {
    expect(redactStripeIds("acct_123 ch_ABC pi_9 tr_keep")).toBe("acct_*** ch_*** pi_*** tr_keep");
  });
});

function fakeClient(result: { data: unknown; error: { code?: string; message: string } | null }) {
  const rpc = vi.fn(async () => result);
  return { client: { rpc } as unknown as SupabaseClient, rpc };
}

describe("transfer RPC wrappers", () => {
  it("recordTransferRpc maps a transfer already on another booking to NonRetriableError", async () => {
    const { client } = fakeClient({
      data: null,
      error: {
        code: "23505",
        message: 'duplicate key value violates unique constraint "booking_stripe_transfer_id_key"',
      },
    });
    await expect(recordTransferRpc(client, BOOKING, "tr_1")).rejects.toBeInstanceOf(
      NonRetriableError,
    );
  });

  it("recordTransferRpc throws a retryable error on any other database error", async () => {
    const { client } = fakeClient({ data: null, error: { code: "P0001", message: "nope" } });
    const failure = recordTransferRpc(client, BOOKING, "tr_1");
    await expect(failure).rejects.toThrow("[transfers] record_transfer failed: nope");
    await expect(failure).rejects.not.toBeInstanceOf(NonRetriableError);
  });

  it("recordTransferRpc refuses an unexpected outcome", async () => {
    const { client } = fakeClient({ data: "weird", error: null });
    await expect(recordTransferRpc(client, BOOKING, "tr_1")).rejects.toThrow("returned");
  });

  it("claimDueTransfersRpc passes the batch size and refuses a malformed row", async () => {
    const { client, rpc } = fakeClient({ data: [due()], error: null });
    await expect(claimDueTransfersRpc(client, 50)).resolves.toEqual([due()]);
    expect(rpc).toHaveBeenCalledWith("claim_due_transfers", { batch_size: 50 });

    const bad = fakeClient({ data: [{ ...due(), amount_cents: "17777" }], error: null });
    await expect(claimDueTransfersRpc(bad.client, 50)).rejects.toThrow("unexpected row");
  });
});
