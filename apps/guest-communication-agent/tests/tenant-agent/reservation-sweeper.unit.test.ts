import { describe, expect, it, vi } from "vitest";
import { sweepStaleReservations } from "@/tenant-agent/reservation-sweeper";

vi.mock("@/lib/supabase.js", () => ({ createAdminClient: vi.fn() }));

describe("sweepStaleReservations", () => {
  it("returns the released and charged counts of the sweep", async () => {
    const sweep = vi.fn(async () => ({ released: 2, charged: 1 }));
    await expect(sweepStaleReservations({ sweep })).resolves.toEqual({ released: 2, charged: 1 });
    expect(sweep).toHaveBeenCalledTimes(1);
  });

  it("rethrows a failed sweep so the step retries", async () => {
    const sweep = vi.fn(async () => {
      throw new Error("sweep_stale_reservations failed: boom");
    });
    await expect(sweepStaleReservations({ sweep })).rejects.toThrow("boom");
  });
});
