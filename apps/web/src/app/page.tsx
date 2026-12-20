import { Box, Button, Card, Flex } from "@radix-ui/themes";
import NextLink from "next/link";
import { PageHeader } from "@/app/page-header";

export default function HomePage() {
  return (
    <main>
      <Flex justify="center">
        <Box width="100%" maxWidth="420px">
          <Card size="3">
            <PageHeader
              title="host-issebya"
              description="host-issebya: guest communication for hosts."
            />
            <Flex direction="column" gap="3">
              <Button asChild size="3">
                <NextLink href="/login">Log in</NextLink>
              </Button>
              <Button asChild size="3" variant="soft">
                <NextLink href="/dashboard">Dashboard</NextLink>
              </Button>
              <Button asChild size="3" variant="soft">
                <NextLink href="/host/start">List your property</NextLink>
              </Button>
            </Flex>
          </Card>
        </Box>
      </Flex>
    </main>
  );
}
