import { Box, Card, Flex, Link, Text } from "@radix-ui/themes";
import NextLink from "next/link";
import { privacyPath } from "@/lib/routes";
import { ConsentButtons } from "@/app/analytics/consent-buttons";

// Asks for the analytics choice without blocking the page. Above the stay page's "Chat with us"
// button (z-index 10) and below its open panel (20); on a phone it sits higher, so the button stays
// in reach. A spacer in the page flow, as tall as the banner and its offset, lets the end of any
// page scroll above the banner instead of staying under it.
export function ConsentBanner() {
  return (
    <>
      <Box aria-hidden height={{ initial: "240px", sm: "168px" }} />
      <Box
        role="region"
        aria-label="Analytics consent"
        position="fixed"
        left="16px"
        right={{ initial: "16px", sm: "auto" }}
        bottom={{ initial: "88px", sm: "16px" }}
        maxWidth={{ sm: "440px" }}
        style={{
          zIndex: 15,
          background: "var(--color-panel-solid)",
          borderRadius: "var(--radius-4)",
          boxShadow: "var(--shadow-4)",
        }}
      >
        <Card size="2">
          <Flex direction="column" gap="3">
            <Text as="p" size="2">
              We use analytics to improve the site.{" "}
              <Link asChild>
                <NextLink href={privacyPath}>Privacy</NextLink>
              </Link>
            </Text>
            <ConsentButtons consent={null} />
          </Flex>
        </Card>
      </Box>
    </>
  );
}
