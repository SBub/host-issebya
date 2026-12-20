import { Box, Callout, Card, Link } from "@radix-ui/themes";
import NextLink from "next/link";
import { redirect } from "next/navigation";
import { loadMemberships } from "@/lib/host-content";
import { canCreateProperty } from "@/lib/permissions";
import { newPropertyPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { PropertyForm } from "@/app/dashboard/property-form";
import { createPropertyAction } from "@/app/dashboard/properties/actions";
import { PageHeader } from "@/app/page-header";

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
      <PageHeader title="Add a property" />
      {isOwner ? (
        <Card size="3" mb="5">
          <PropertyForm
            action={createPropertyAction}
            initial={{ name: "", address: "", timezone: "" }}
            submitLabel="Create property"
          />
        </Card>
      ) : (
        <Callout.Root color="gray" mb="3">
          <Callout.Text>Only owners can add a property.</Callout.Text>
        </Callout.Root>
      )}
      <Box>
        <Link asChild size="2">
          <NextLink href="/dashboard">Back to the dashboard</NextLink>
        </Link>
      </Box>
    </main>
  );
}
