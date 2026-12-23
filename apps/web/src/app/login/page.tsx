import { Box, Card, Flex, Link } from "@radix-ui/themes";
import NextLink from "next/link";
import { redirect } from "next/navigation";
import { privacyPath } from "@/lib/routes";
import { safeNextPath } from "@/lib/safe-next";
import { createClient } from "@/lib/supabase/server";
import { LoginForm } from "@/app/login/login-form";
import { PageHeader } from "@/app/page-header";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next: rawNext } = await searchParams;
  const next = safeNextPath(typeof rawNext === "string" ? rawNext : null, "/dashboard");

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) {
    redirect(next);
  }

  return (
    <main>
      <Flex justify="center">
        <Box width="100%" maxWidth="420px">
          <Card size="3">
            <PageHeader title="Log in" />
            <LoginForm next={next} />
            <Box mt="4">
              <Link asChild size="1" color="gray">
                <NextLink href={privacyPath}>Privacy</NextLink>
              </Link>
            </Box>
          </Card>
        </Box>
      </Flex>
    </main>
  );
}
