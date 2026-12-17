import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { propertyFormValues } from "@/lib/form-values";
import { loadMemberships, loadPropertyForEdit, type KbSummary } from "@/lib/host-content";
import { mixedUnitCodesWarning, otherUnitsWarning } from "@/lib/kb-warnings";
import { canCreateKb, canCreateUnit, canDelete, roleFor } from "@/lib/permissions";
import { kbPath, newKbPath, newUnitPath, propertyPath, unitPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";
import { deleteKbAction } from "@/app/dashboard/kb/actions";
import { PropertyForm } from "@/app/dashboard/property-form";
import { updatePropertyAction } from "@/app/dashboard/properties/actions";

// A unit entry naming another unit (ticked or not: a ticked one's codes count as its unit's own in
// the agent's output check), or a whole-property entry with unit codes the host has not marked
// secret.
function existingEntryWarning(entry: KbSummary, units: { id: string; name: string }[]) {
  if (entry.property_unit_id) {
    return otherUnitsWarning({ body: entry.body, appliesTo: entry.property_unit_id, units });
  }
  if (entry.secret) {
    return null;
  }
  return mixedUnitCodesWarning({ body: entry.body, appliesTo: "", units });
}

export default async function PropertyPage({
  params,
}: {
  params: Promise<{ propertyId: string }>;
}) {
  const { propertyId } = await params;
  if (!isUuid(propertyId)) {
    notFound();
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(propertyPath(propertyId))}`);
  }

  const loaded = await loadPropertyForEdit(supabase, propertyId);
  if (!loaded) {
    notFound();
  }
  const role = roleFor(await loadMemberships(supabase, user.id), loaded.property.tenant_id);
  if (!role) {
    notFound();
  }
  const { property, units, kb } = loaded;
  const unitNames = new Map(units.map((unit) => [unit.id, unit.name]));

  return (
    <main>
      <p>
        <Link href="/dashboard">Back to the dashboard</Link>
      </p>
      <h1>{property.name}</h1>
      <PropertyForm
        action={updatePropertyAction.bind(null, property.id)}
        initial={propertyFormValues(property)}
        initialUpdatedAt={property.updated_at}
        submitLabel="Save property"
      />

      <section>
        <h2>Units</h2>
        {units.length > 0 ? (
          <ul>
            {units.map((unit) => (
              <li key={unit.id}>
                <Link href={unitPath(unit.id)}>{unit.name}</Link> AI chat:{" "}
                {unit.chat_enabled ? "on" : "off"}
              </li>
            ))}
          </ul>
        ) : (
          <p>No units yet.</p>
        )}
        {canCreateUnit(role) ? <Link href={newUnitPath(property.id)}>Add unit</Link> : null}
      </section>

      <section>
        <h2>Knowledge base</h2>
        {kb.length > 0 ? (
          <ul>
            {kb.map((entry) => {
              const warning = existingEntryWarning(entry, units);
              return (
                <li key={entry.id}>
                  <Link href={kbPath(entry.id)}>{entry.title}</Link> (
                  {entry.property_unit_id
                    ? (unitNames.get(entry.property_unit_id) ?? "One unit")
                    : "Whole property"}
                  )
                  {canDelete(role) ? (
                    <>
                      {" "}
                      <form
                        action={deleteKbAction.bind(null, entry.id)}
                        style={{ display: "inline" }}
                      >
                        <button type="submit">Delete</button>
                      </form>
                    </>
                  ) : null}
                  {warning ? <p role="status">{warning}</p> : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p>No entries yet.</p>
        )}
        {canCreateKb(role) ? <Link href={newKbPath(property.id)}>Add entry</Link> : null}
      </section>
    </main>
  );
}
