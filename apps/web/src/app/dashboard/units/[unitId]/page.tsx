import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { unitFormValues } from "@/lib/form-values";
import { UNIT_DELETE_CONFIRM_TEXT, loadMemberships, loadUnitForEdit } from "@/lib/host-content";
import { canDelete, roleFor } from "@/lib/permissions";
import { propertyPath, unitPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";
import { UnitForm } from "../../unit-form";
import { deleteUnitAction, updateUnitAction } from "../actions";

export default async function UnitPage({ params }: { params: Promise<{ unitId: string }> }) {
  const { unitId } = await params;
  if (!isUuid(unitId)) {
    notFound();
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(unitPath(unitId))}`);
  }

  const unit = await loadUnitForEdit(supabase, unitId);
  if (!unit) {
    notFound();
  }
  const role = roleFor(await loadMemberships(supabase, user.id), unit.tenant_id);
  if (!role) {
    notFound();
  }

  return (
    <main>
      <p>
        <Link href={propertyPath(unit.property_id)}>Back to the property</Link>
      </p>
      <h1>{unit.name}</h1>
      <p>
        <Link href={`/stay/${unit.id}`}>Public page</Link>
      </p>
      <UnitForm
        action={updateUnitAction.bind(null, unit.id)}
        initial={unitFormValues(unit)}
        initialUpdatedAt={unit.updated_at}
        submitLabel="Save unit"
        reloadHref={unitPath(unit.id)}
      />
      {canDelete(role) ? (
        <details>
          <summary>Delete unit</summary>
          <p>{UNIT_DELETE_CONFIRM_TEXT}</p>
          <p>Its knowledge base entries are deleted too.</p>
          <form action={deleteUnitAction.bind(null, unit.id)}>
            <button type="submit">Yes, delete this unit</button>
          </form>
        </details>
      ) : null}
    </main>
  );
}
