import { Button, Callout, Card, Flex, Grid, Heading, Link, Text } from "@radix-ui/themes";
import NextLink from "next/link";
import { redirect } from "next/navigation";
import { loadMemberships } from "@/lib/host-content";
import { canCreateProperty, roleFor } from "@/lib/permissions";
import { loadMemberTenants } from "@/lib/profiles";
import { hostHomePath, newPropertyPath, propertyPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { setChatEnabled } from "@/app/dashboard/actions";
import { UsageCard } from "@/app/dashboard/usage-card";
import { PageHeader } from "@/app/page-header";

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
      <PageHeader title="Dashboard" />
      <Flex direction="column" gap="5">
        {tenants.map((tenant) => {
          const tenantUnits = (units as DashboardUnit[]).filter(
            (unit) => unit.tenant_id === tenant.id,
          );
          const tenantProperties = (properties as DashboardProperty[]).filter(
            (property) => property.tenant_id === tenant.id,
          );
          const role = roleFor(memberships, tenant.id);
          return (
            <Card key={tenant.id} size="3" asChild>
              <section>
                <Heading as="h2" size="5">
                  {tenant.name}
                </Heading>
                <Flex gap="3" wrap="wrap">
                  <Text as="p" color="gray" size="2">
                    Plan: {tenant.plan}
                  </Text>
                  {role ? (
                    <Text as="p" color="gray" size="2">
                      Your role: {role}
                    </Text>
                  ) : null}
                </Flex>
                <UsageCard supabase={supabase} tenantId={tenant.id} plan={tenant.plan} />
                <Heading as="h3" size="4" mt="4" mb="2">
                  Properties
                </Heading>
                {tenantProperties.length > 0 ? (
                  <Grid asChild columns={{ initial: "1", sm: "2" }} gap="3" p="0" m="0">
                    <ul>
                      {tenantProperties.map((property) => (
                        <li key={property.id}>
                          <Card size="1">
                            <Link asChild weight="medium">
                              <NextLink href={propertyPath(property.id)}>{property.name}</NextLink>
                            </Link>
                          </Card>
                        </li>
                      ))}
                    </ul>
                  </Grid>
                ) : (
                  <Text as="p" color="gray" size="2">
                    No properties yet.
                  </Text>
                )}
                {role && canCreateProperty(role) ? (
                  <Button asChild variant="soft" mt="3">
                    <NextLink href={newPropertyPath}>Add property</NextLink>
                  </Button>
                ) : null}
                <Heading as="h3" size="4" mt="4" mb="2">
                  Units
                </Heading>
                {tenant.plan === "free" ? (
                  <Callout.Root color="amber" size="1" mb="2">
                    <Callout.Text>AI chat needs a paid plan.</Callout.Text>
                  </Callout.Root>
                ) : null}
                {tenantUnits.length > 0 ? (
                  <Grid asChild columns={{ initial: "1", sm: "2" }} gap="3" p="0" m="0">
                    <ul>
                      {tenantUnits.map((unit) => (
                        <li key={unit.id}>
                          <Card size="1">
                            <Flex justify="between" align="center" gap="3" wrap="wrap">
                              <Flex direction="column" gap="1">
                                <Link asChild weight="medium">
                                  <NextLink href={`/stay/${unit.id}`}>{unit.name}</NextLink>
                                </Link>
                                <Text size="2" color="gray">
                                  AI chat: {unit.chat_enabled ? "on" : "off"}
                                </Text>
                              </Flex>
                              <form action={setChatEnabled.bind(null, unit.id, !unit.chat_enabled)}>
                                <Button
                                  type="submit"
                                  size="2"
                                  variant={unit.chat_enabled ? "soft" : "solid"}
                                >
                                  {unit.chat_enabled ? "Turn chat off" : "Turn chat on"}
                                </Button>
                              </form>
                            </Flex>
                          </Card>
                        </li>
                      ))}
                    </ul>
                  </Grid>
                ) : (
                  <Text as="p" color="gray" size="2">
                    No units yet.
                  </Text>
                )}
              </section>
            </Card>
          );
        })}
      </Flex>
    </main>
  );
}
