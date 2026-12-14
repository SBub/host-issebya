import Link from "next/link";
import { redirect } from "next/navigation";
import { loadMemberTenants } from "@/lib/profiles";
import { hostHomePath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { setChatEnabled } from "./actions";

type DashboardUnit = { id: string; name: string; tenant_id: string; chat_enabled: boolean };

export default async function DashboardPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login?next=/dashboard");
  }

  const tenants = await loadMemberTenants(supabase);
  if (tenants.length === 0) {
    redirect(hostHomePath(0));
  }

  // No tenant filter: RLS returns only the units of the caller's tenants.
  const { data: units, error } = await supabase
    .from("property_unit")
    .select("id, name, tenant_id, chat_enabled")
    .order("name");
  if (error) {
    throw new Error(`Could not load units: ${error.message}`);
  }

  return (
    <main>
      <h1>Dashboard</h1>
      {tenants.map((tenant) => {
        const tenantUnits = (units as DashboardUnit[]).filter(
          (unit) => unit.tenant_id === tenant.id,
        );
        return (
          <section key={tenant.id}>
            <h2>{tenant.name}</h2>
            <p>Plan: {tenant.plan}</p>
            {tenant.plan === "free" ? <p>AI chat needs a paid plan.</p> : null}
            {tenantUnits.length > 0 ? (
              <ul>
                {tenantUnits.map((unit) => (
                  <li key={unit.id}>
                    <Link href={`/stay/${unit.id}`}>{unit.name}</Link> AI chat:{" "}
                    {unit.chat_enabled ? "on" : "off"}{" "}
                    <form
                      action={setChatEnabled.bind(null, unit.id, !unit.chat_enabled)}
                      style={{ display: "inline" }}
                    >
                      <button type="submit">
                        {unit.chat_enabled ? "Turn chat off" : "Turn chat on"}
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            ) : (
              <p>No units yet.</p>
            )}
          </section>
        );
      })}
    </main>
  );
}
