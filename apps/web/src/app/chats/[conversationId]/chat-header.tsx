import { Avatar, Flex, Link, Text } from "@radix-ui/themes";
import NextLink from "next/link";
import { chatListPath } from "@/lib/routes";

// The conversation pane's header: on a phone a back arrow to the list, then the unit (avatar,
// name, "›") linking to its stay page. A deleted unit has no link. No host name or detail.
export function ChatHeader({
  unitId,
  name,
  letter,
}: {
  unitId: string | null;
  name: string;
  letter: string;
}) {
  const unit = (
    <Flex gap="3" align="center" minWidth="0">
      <Avatar radius="full" size="2" fallback={letter} />
      <Text weight="medium" truncate>
        {name}
      </Text>
      {unitId ? (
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
          <NextLink href={chatListPath} aria-label="Back to chats">
            <span aria-hidden>←</span>
          </NextLink>
        </Link>
      </Flex>
      {unitId ? (
        <Link asChild underline="none" highContrast style={{ minWidth: 0 }}>
          <NextLink href={`/stay/${unitId}`}>{unit}</NextLink>
        </Link>
      ) : (
        unit
      )}
    </Flex>
  );
}
