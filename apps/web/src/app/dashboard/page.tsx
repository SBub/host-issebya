import Link from "next/link";
import { redirect } from "next/navigation";
import { loadMemberships } from "@/lib/host-content";
import { canCreateProperty, roleFor } from "@/lib/permissions";
import { loadMemberTenants } from "@/lib/profiles";
import { hostHomePath, newPropertyPath, propertyPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { setChatEnabled } from "@/app/dashboard/actions";
import { UsageCard } from "@/app/dashboard/usage-card";

type DashboardUnit = { id: string; name: string; tenant_id: string; chat_enabled: boolean };
type DashboardProperty = { id: string; name: string; tenant_id: string };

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
  const {
    data: units,
    error,
    status,
  } = await supabase
    .from("property_unit")
    .select("id, name, tenant_id, chat_enabled")
    .order("name");
  if (error) {
    return failOnDbError({ status, error }, "Could not load units");
  }

  // No tenant filter: RLS returns only the properties of the caller's tenants.
  const {
    data: properties,
    error: propertyError,
    status: propertyStatus,
  } = await supabase.from("property").select("id, name, tenant_id").order("name");
  if (propertyError) {
    return failOnDbError(
      { status: propertyStatus, error: propertyError },
      "Could not load properties",
    );
  }
  const memberships = await loadMemberships(supabase, user.id);

  return (
    <main>
      <h1>Dashboard</h1>
      {tenants.map((tenant) => {
        const tenantUnits = (units as DashboardUnit[]).filter(
          (unit) => unit.tenant_id === tenant.id,
        );
        const tenantProperties = (properties as DashboardProperty[]).filter(
          (property) => property.tenant_id === tenant.id,
        );
        const role = roleFor(memberships, tenant.id);
        return (
          <section key={tenant.id}>
            <h2>{tenant.name}</h2>
            <p>Plan: {tenant.plan}</p>
            {role ? <p>Your role: {role}</p> : null}
            <UsageCard supabase={supabase} tenantId={tenant.id} plan={tenant.plan} />
            <h3>Properties</h3>
            {tenantProperties.length > 0 ? (
              <ul>
                {tenantProperties.map((property) => (
                  <li key={property.id}>
                    <Link href={propertyPath(property.id)}>{property.name}</Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p>No properties yet.</p>
            )}
            {role && canCreateProperty(role) ? (
              <p>
                <Link href={newPropertyPath}>Add property</Link>
              </p>
            ) : null}
            <h3>Units</h3>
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
