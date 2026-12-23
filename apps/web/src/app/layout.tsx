import "@radix-ui/themes/styles.css";
import "@/app/theme.css";
import { Container, Flex, Link, Separator, Theme } from "@radix-ui/themes";
import type { Metadata } from "next";
import NextLink from "next/link";
import type { ReactNode } from "react";
import { AccountMenu } from "@/app/account-menu";
import { AnalyticsRoot } from "@/app/analytics/analytics-root";

export const metadata: Metadata = {
  title: "host-issebya",
};

// The app shell: the Radix theme, a top bar (product name, account menu), the page container and
// analytics with its consent banner.
// Pages render their own <main>.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Theme accentColor="gray" grayColor="gray" radius="medium" scaling="100%">
          <header>
            <Container size="3" px="4" py="3">
              <Flex justify="between" align="center" gap="3" wrap="wrap">
                <Link asChild size="4" weight="bold" underline="none" highContrast>
                  <NextLink href="/">host-issebya</NextLink>
                </Link>
                <AccountMenu />
              </Flex>
            </Container>
          </header>
          <Separator size="4" />
          <Container size="3" px="4" py="5">
            {children}
          </Container>
          <AnalyticsRoot />
        </Theme>
      </body>
    </html>
  );
}
