import Link from "next/link";
import { redirect } from "next/navigation";
import { loadMemberships } from "@/lib/host-content";
import { canCreateProperty } from "@/lib/permissions";
import { newPropertyPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { PropertyForm } from "@/app/dashboard/property-form";
import { createPropertyAction } from "@/app/dashboard/properties/actions";

export default async function NewPropertyPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(newPropertyPath)}`);
  }

  const memberships = await loadMemberships(supabase, user.id);
  const isOwner = memberships.some((membership) => canCreateProperty(membership.role));

  return (
    <main>
      <h1>Add a property</h1>
      {isOwner ? (
        <PropertyForm
          action={createPropertyAction}
          initial={{ name: "", address: "", timezone: "" }}
          submitLabel="Create property"
        />
      ) : (
        <p>Only owners can add a property.</p>
      )}
      <p>
        <Link href="/dashboard">Back to the dashboard</Link>
      </p>
    </main>
  );
}
