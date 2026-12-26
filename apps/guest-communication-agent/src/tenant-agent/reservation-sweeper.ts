import { inngest } from "@/lib/inngest";
import { anyDue, ReplayMiddleware, runWhenDue, scheduledTriggers } from "@/lib/scheduled";
import { createAdminClient } from "@/lib/supabase";

// Charge ledger repair (docs/design/multi-tenant.md D8): a guest-reply run that was cancelled,
// vanished without onFailure, or whose release_reply failed leaves its usage_event reserved and
// tenant_quota.used one too high. Every hour sweep_stale_reservations settles each reservation
// untouched for 2 hours (longer than any healthy run with its retries): charged when the message
// has a reply, else released. Service role for counts only, as in sweeper.ts.

export interface ReservationSweepResult {
  released: number;
  charged: number;
}

export async function sweepStaleReservations({
  sweep,
}: {
  sweep: () => Promise<ReservationSweepResult>;
}): Promise<ReservationSweepResult> {
  const { released, charged } = await sweep();
  return { released, charged };
}

async function sweepStaleReservationsRpc(): Promise<ReservationSweepResult> {
  const { data, error } = await createAdminClient().rpc("sweep_stale_reservations");
  if (error) {
    throw new Error(`[tenant-agent] sweep_stale_reservations failed: ${error.message}`);
  }
  const row = (data as ReservationSweepResult[] | null)?.[0];
  return { released: row?.released ?? 0, charged: row?.charged ?? 0 };
}

export const reservationSweeperFunction = inngest.createFunction(
  {
    id: "reservation-sweeper",
    triggers: scheduledTriggers("reservation-sweeper", "15 * * * *"),
    middleware: [ReplayMiddleware],
  },
  async ({ step, isReplay }) =>
    runWhenDue({
      isReplay,
      isDue: () => anyDue("stale_reservations_due"),
      idle: { released: 0, charged: 0 },
      work: () =>
        sweepStaleReservations({
          sweep: () => step.run("sweep-reservations", sweepStaleReservationsRpc),
        }),
    }),
);
