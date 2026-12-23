import {
  Avatar,
  Box,
  Button,
  Card,
  Flex,
  Grid,
  Heading,
  IconButton,
  Link,
  Separator,
  Text,
} from "@radix-ui/themes";
import { ArrowRight, ExternalLink, Plus } from "lucide-react";
import NextLink from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { todayIn } from "@/lib/busy-calendar";
import { bookingsEnabled } from "@/lib/env";
import { avatarLetter } from "@/lib/guest-chats";
import { loadMemberships } from "@/lib/host-content";
import { canCreateProperty, roleFor } from "@/lib/permissions";
import { loadMemberTenants } from "@/lib/profiles";
import {
  bookingsPath,
  hostHomePath,
  inboxPath,
  kbListPath,
  planPath,
  newPropertyPath,
  newUnitPath,
  propertyPath,
  unitPath,
} from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { formatPrice, guestsText, unitTypeLabel } from "@/lib/unit-display";
import { ChatSwitch } from "@/app/dashboard/chat-switch";
import { loadUsage, UsageBar } from "@/app/dashboard/usage-card";
import { PageHeader } from "@/app/page-header";

type DashboardUnit = {
  id: string;
  name: string;
  tenant_id: string;
  property_id: string;
  type: string;
  max_guests: number;
  nightly_price_cents: number;
  currency: string;
  chat_enabled: boolean;
};
type DashboardProperty = { id: string; name: string; tenant_id: string };

const PLAN_NAMES: Record<string, string> = { free: "Free plan", pro: "Pro plan" };

// One number with its label and a link to where the host acts on it.
function Stat({
  label,
  value,
  link,
  children,
}: {
  label: string;
  value: ReactNode;
  link?: { label: string; href: string };
  children?: ReactNode;
}) {
  return (
    <Card size="2">
      <Flex direction="column" gap="2" height="100%">
        <Text size="2" color="gray">
          {label}
        </Text>
        <Text size="7" weight="bold">
          {value}
        </Text>
        {children}
        {link ? (
          <Box mt="auto" pt="1">
            <Link asChild size="2" weight="medium">
              <NextLink href={link.href}>
                <Flex align="center" gap="1" display="inline-flex">
                  {link.label} <ArrowRight size={14} aria-hidden="true" />
                </Flex>
              </NextLink>
            </Link>
          </Box>
        ) : null}
      </Flex>
    </Card>
  );
}

// The host's home: for each tenant, three numbers at the top (AI replies this month, open
// questions, upcoming stays) and the listings, one card per property with a row per unit.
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
    .select(
      "id, name, tenant_id, property_id, type, max_guests, nightly_price_cents, currency, chat_enabled",
    )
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
  const showBookings = bookingsEnabled();
  const today = todayIn("UTC", new Date());
  const single = tenants.length === 1;

  const sections = await Promise.all(
    tenants.map(async (tenant) => {
      const tenantUnits = (units as DashboardUnit[]).filter((unit) => unit.tenant_id === tenant.id);
      const tenantProperties = (properties as DashboardProperty[]).filter(
        (property) => property.tenant_id === tenant.id,
      );
      const role = roleFor(memberships, tenant.id);
      const usage = await loadUsage(supabase, tenant.id, tenant.plan);

      // Counts only: RLS limits both reads to the caller's tenants, the filter picks this one.
      const { count: openCount } = await supabase
        .from("unanswered_question")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenant.id)
        .eq("status", "open");
      const { count: upcomingCount } = showBookings
        ? await supabase
            .from("booking")
            .select("id", { count: "exact", head: true })
            .eq("tenant_id", tenant.id)
            .eq("status", "confirmed")
            .gte("end_date", today)
        : { count: null };

      const chatOn = tenantUnits.filter((unit) => unit.chat_enabled).length;
      const subtitle = [PLAN_NAMES[tenant.plan] ?? tenant.plan, role ? `You are the ${role}` : null]
        .filter(Boolean)
        .join(" · ");

      return (
        <Flex asChild direction="column" gap="5" key={tenant.id}>
          <section aria-label={tenant.name}>
            <Flex justify="between" align="end" gap="3" wrap="wrap">
              <Flex direction="column" gap="1">
                <Heading as={single ? "h1" : "h2"} size="7">
                  {tenant.name}
                </Heading>
                <Text color="gray" size="2">
                  {subtitle}
                </Text>
              </Flex>
              {role && canCreateProperty(role) ? (
                <Button asChild>
                  <NextLink href={newPropertyPath}>
                    <Plus size={16} aria-hidden="true" /> Add property
                  </NextLink>
                </Button>
              ) : null}
            </Flex>

            <Grid columns={{ initial: "1", sm: "3" }} gap="4">
              {tenant.plan === "free" ? (
                <Stat
                  label="AI assistant"
                  value="Off"
                  link={{ label: "Upgrade to Pro", href: planPath }}
                />
              ) : (
                <Stat
                  label="AI replies this month"
                  value={`${usage.state.used} of ${usage.state.included}`}
                >
                  <UsageBar state={usage.state} />
                  {usage.message ? (
                    <Text size="2" color="amber">
                      {usage.message}
                    </Text>
                  ) : null}
                </Stat>
              )}
              <Stat
                label="Questions waiting for you"
                value={openCount ?? 0}
                link={{ label: "Open inbox", href: inboxPath }}
              />
              {showBookings ? (
                <Stat
                  label="Upcoming stays"
                  value={upcomingCount ?? 0}
                  link={{ label: "See bookings", href: bookingsPath }}
                />
              ) : (
                <Stat
                  label="Units with guest messages on"
                  value={`${chatOn} of ${tenantUnits.length}`}
                />
              )}
            </Grid>

            <Flex direction="column" gap="3">
              <Flex justify="between" align="baseline" gap="3" wrap="wrap">
                <Heading as={single ? "h2" : "h3"} size="5">
                  Your listings
                </Heading>
                <Link asChild size="2">
                  <NextLink href={kbListPath}>Knowledge base</NextLink>
                </Link>
              </Flex>
              {tenantProperties.length === 0 ? (
                <Text as="p" color="gray" size="2">
                  No properties yet.
                </Text>
              ) : null}
              {tenantProperties.map((property) => {
                const propertyUnits = tenantUnits.filter(
                  (unit) => unit.property_id === property.id,
                );
                return (
                  <Card size="2" key={property.id}>
                    <Flex justify="between" align="center" gap="3" mb="3">
                      <Heading as={single ? "h3" : "h4"} size="4">
                        {property.name}
                      </Heading>
                      <Button asChild variant="soft" size="1">
                        <NextLink href={propertyPath(property.id)}>Manage property</NextLink>
                      </Button>
                    </Flex>
                    {propertyUnits.length === 0 ? (
                      <Flex align="center" gap="3">
                        <Text size="2" color="gray">
                          No units yet.
                        </Text>
                        <Link asChild size="2">
                          <NextLink href={newUnitPath(property.id)}>Add a unit</NextLink>
                        </Link>
                      </Flex>
                    ) : (
                      <Box asChild p="0" m="0" style={{ listStyle: "none" }}>
                        <ul>
                          {propertyUnits.map((unit, index) => (
                            <li key={unit.id}>
                              {index > 0 ? <Separator size="4" my="3" /> : null}
                              <Flex justify="between" align="center" gap="3" wrap="wrap">
                                <Flex align="center" gap="3" style={{ minWidth: 0 }}>
                                  <Avatar
                                    size="3"
                                    radius="medium"
                                    fallback={avatarLetter(unit.name)}
                                  />
                                  <Flex direction="column" style={{ minWidth: 0 }}>
                                    <Link asChild weight="medium" highContrast>
                                      <NextLink href={unitPath(unit.id)}>{unit.name}</NextLink>
                                    </Link>
                                    <Text size="2" color="gray">
                                      {unitTypeLabel(unit.type)} · {guestsText(unit.max_guests)} ·{" "}
                                      {formatPrice(unit.nightly_price_cents, unit.currency)} per
                                      night
                                    </Text>
                                  </Flex>
                                </Flex>
                                <Flex align="center" gap="4">
                                  <ChatSwitch
                                    unitId={unit.id}
                                    unitName={unit.name}
                                    enabled={unit.chat_enabled}
                                    plan={tenant.plan}
                                  />
                                  <IconButton asChild variant="ghost" color="gray">
                                    <NextLink
                                      href={`/stay/${unit.id}`}
                                      aria-label={`View the listing of ${unit.name}`}
                                    >
                                      <ExternalLink size={16} />
                                    </NextLink>
                                  </IconButton>
                                </Flex>
                              </Flex>
                            </li>
                          ))}
                        </ul>
                      </Box>
                    )}
                  </Card>
                );
              })}
            </Flex>
          </section>
        </Flex>
      );
    }),
  );

  return (
    <main>
      {single ? null : <PageHeader title="Dashboard" />}
      <Flex direction="column" gap="8">
        {sections}
      </Flex>
    </main>
  );
}
