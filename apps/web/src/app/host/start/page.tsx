import { Box, Card, Flex, Link, Text } from "@radix-ui/themes";
import NextLink from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { ownsTenant } from "@/lib/profiles";
import { createClient } from "@/lib/supabase/server";
import { ListPropertyForm } from "@/app/host/start/list-property-form";
import { PageHeader } from "@/app/page-header";

function StartCard({ children }: { children: ReactNode }) {
  return (
    <main>
      <Flex justify="center">
        <Box width="100%" maxWidth="420px">
          <Card size="3">
            <PageHeader title="List your property" />
            {children}
          </Card>
        </Box>
      </Flex>
    </main>
  );
}

export default async function HostStartPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login?next=/host/start");
  }

  if (await ownsTenant(supabase, user.id)) {
    return (
      <StartCard>
        <Text as="p">
          You already have a host profile.{" "}
          <Link asChild>
            <NextLink href="/dashboard">Go to your dashboard</NextLink>
          </Link>
        </Text>
      </StartCard>
    );
  }

  return (
    <StartCard>
      <ListPropertyForm />
    </StartCard>
  );
}
