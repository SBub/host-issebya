import type { SupabaseClient } from "@supabase/supabase-js";
import type { EvalCandidateRow } from "@/online-evals/candidates";

const PAGE = 1000;

// The eval_candidate rows to export (service role), oldest first. Only tenants whose eval_consent
// is on now: a candidate stored while consent was on is never exported after it is revoked.
export async function readExportCandidates(
  client: SupabaseClient,
  options: { tenant?: string; since?: string },
): Promise<EvalCandidateRow[]> {
  const rows: EvalCandidateRow[] = [];
  for (let from = 0; ; from += PAGE) {
    let query = client
      .from("eval_candidate")
      .select(
        "id, tenant_id, unanswered_question_id, property_unit_id, question, guest_message, answer, created_at, tenant!inner(eval_consent)",
      )
      .eq("tenant.eval_consent", true)
      .order("created_at")
      .order("id")
      .range(from, from + PAGE - 1);
    if (options.tenant) {
      query = query.eq("tenant_id", options.tenant);
    }
    if (options.since) {
      query = query.gte("created_at", `${options.since}T00:00:00Z`);
    }
    const { data, error } = await query;
    if (error) {
      throw new Error(`reading eval_candidate failed: ${error.message}`);
    }
    for (const { tenant: _tenant, ...row } of (data ?? []) as (EvalCandidateRow & {
      tenant: unknown;
    })[]) {
      rows.push(row);
    }
    if ((data ?? []).length < PAGE) {
      break;
    }
  }
  return rows;
}
