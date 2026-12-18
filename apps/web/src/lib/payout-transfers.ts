import type { SupabaseClient } from "@supabase/supabase-js";
import type { LoadResult } from "@/lib/booking-lists";

// The owner's recent transfers on /dashboard/payouts (issue #165). Nothing here imports next/*;
// the page turns a failed load into failOnDbError.

export type RecentTransferRow = {
  booking_id: string;
  unit_name: string;
  start_date: string;
  end_date: string;
  transfer_amount_cents: number;
  currency: string;
  transferred_at: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const STRINGS = ["id", "start_date", "end_date", "currency", "transferred_at"] as const;

// The rows of the transferred bookings with the embedded unit; malformed rows are dropped.
export function parseRecentTransfers(data: unknown): RecentTransferRow[] {
  if (!Array.isArray(data)) {
    return [];
  }
  const rows: RecentTransferRow[] = [];
  for (const row of data) {
    if (
      !isRecord(row) ||
      !STRINGS.every((key) => typeof row[key] === "string") ||
      typeof row.transfer_amount_cents !== "number"
    ) {
      continue;
    }
    const unit = row.property_unit;
    if (!isRecord(unit) || typeof unit.name !== "string") {
      continue;
    }
    rows.push({
      booking_id: row.id as string,
      unit_name: unit.name,
      start_date: row.start_date as string,
      end_date: row.end_date as string,
      transfer_amount_cents: row.transfer_amount_cents,
      currency: row.currency as string,
      transferred_at: row.transferred_at as string,
    });
  }
  return rows;
}

export async function loadRecentTransfers(
  supabase: SupabaseClient,
  tenantId: string,
): Promise<LoadResult<RecentTransferRow>> {
  const result = await supabase
    .from("booking")
    .select(
      "id, start_date, end_date, transfer_amount_cents, currency, transferred_at, property_unit!booking_unit_fkey(name)",
    )
    // RLS returns every tenant the user is a member of; this page shows the owner's one tenant.
    .eq("tenant_id", tenantId)
    .eq("transfer_status", "transferred")
    .order("transferred_at", { ascending: false })
    .limit(20);
  if (result.error) {
    return { failed: { status: result.status, error: result.error } };
  }
  return { rows: parseRecentTransfers(result.data) };
}
