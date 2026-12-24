import { handleIcalExport, isOwnIcalSync, loadIcalExport } from "@/lib/ical-export";
import { createClient } from "@/lib/supabase/server";

// The public iCal export of a unit (issue #160, D7). A calendar platform has no session, so the
// client is the anon role; public.ical_export checks the token. /ical is not a protected prefix.
// A fetch by our own sync agent is not stamped as export evidence (issue #213).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await params;
  const recordFetch = !isOwnIcalSync(request.headers.get("user-agent"));
  return handleIcalExport({
    param: token,
    load: async (value) => loadIcalExport(await createClient(), value, recordFetch),
    log: console,
  });
}
