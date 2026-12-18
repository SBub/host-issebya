import { handleIcalExport, loadIcalExport } from "@/lib/ical-export";
import { createClient } from "@/lib/supabase/server";

// The public iCal export of a unit (issue #160, D7). A calendar platform has no session, so the
// client is the anon role; public.ical_export checks the token. /ical is not a protected prefix.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await params;
  return handleIcalExport({
    param: token,
    load: async (value) => loadIcalExport(await createClient(), value),
    log: console,
  });
}
