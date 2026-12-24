import { Avatar, Flex, Link, Text } from "@radix-ui/themes";
import NextLink from "next/link";
import type { ReactNode } from "react";

// The conversation pane's header, for the guest and the host: on a phone a back arrow to the list,
// then the unit (avatar, name, an optional caption). With an href the unit links there (the guest's
// stay page, with a "›"); without one it is plain text. The aside sits on the right.
export function ChatHeader({
  name,
  letter,
  href,
  back,
  caption,
  aside,
}: {
  name: string;
  letter: string;
  href: string | null;
  back: { href: string; label: string };
  caption?: string;
  aside?: ReactNode;
}) {
  const title = (
    <Text weight="medium" truncate>
      {name}
    </Text>
  );
  const unit = (
    <Flex gap="3" align="center" minWidth="0">
      <Avatar radius="full" size="2" fallback={letter} />
      {caption ? (
        <Flex direction="column" minWidth="0">
          {title}
          <Text size="1" color="gray" truncate>
            {caption}
          </Text>
        </Flex>
      ) : (
        title
      )}
      {href ? (
        <Text color="gray" aria-hidden>
          ›
        </Text>
      ) : null}
    </Flex>
  );
  return (
    <Flex gap="3" align="center" p="3" style={{ borderBottom: "1px solid var(--gray-a5)" }}>
      <Flex display={{ initial: "inline-flex", sm: "none" }}>
        <Link asChild underline="none" highContrast size="4">
          <NextLink href={back.href} aria-label={back.label}>
            <span aria-hidden>←</span>
          </NextLink>
        </Link>
      </Flex>
      {href ? (
        <Link asChild underline="none" highContrast style={{ minWidth: 0 }}>
          <NextLink href={href}>{unit}</NextLink>
        </Link>
      ) : (
        unit
      )}
      {aside ? (
        <Flex ml="auto" flexShrink="0">
          {aside}
        </Flex>
      ) : null}
    </Flex>
  );
}
