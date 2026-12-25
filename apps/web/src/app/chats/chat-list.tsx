import { Avatar, Badge, Box, Flex, Heading, Link, Text } from "@radix-ui/themes";
import NextLink from "next/link";
import { listDate, type ChatRow } from "@/lib/guest-chats";

// The left pane of the guest's /chats and the host's /dashboard/inbox: a title and one row per
// conversation (avatar letter, unit name, last message date, one-line preview, and a caption and a
// badge when the row has them). The open conversation is highlighted. Keep it a server component:
// the hrefFor function cannot cross into a client component.
export function ChatList({
  rows,
  activeId,
  title,
  emptyText,
  hrefFor,
}: {
  rows: ChatRow[];
  activeId?: string;
  title: string;
  emptyText: string;
  hrefFor: (id: string) => string;
}) {
  return (
    <Flex direction="column" height="100%" minHeight="0">
      <Box p="3" style={{ borderBottom: "1px solid var(--gray-a5)" }}>
        <Heading as="h1" size="5">
          {title}
        </Heading>
      </Box>
      {/* A plain scroll box: Radix ScrollArea lets wide content stretch past the pane. */}
      <Box flexGrow="1" minHeight="0" style={{ overflowY: "auto", overflowX: "hidden" }}>
        {rows.length > 0 ? (
          <Flex asChild direction="column" p="0" m="0">
            <ul>
              {rows.map((row) => {
                const active = row.id === activeId;
                return (
                  <li key={row.id}>
                    <Link asChild underline="none" highContrast>
                      <NextLink
                        href={hrefFor(row.id)}
                        aria-current={active ? "page" : undefined}
                        style={{
                          display: "block",
                          background: active ? "var(--accent-a3)" : undefined,
                        }}
                      >
                        <Flex gap="3" align="center" p="3">
                          <Avatar radius="full" size="3" fallback={row.letter} />
                          <Flex direction="column" minWidth="0" flexGrow="1">
                            <Flex justify="between" align="baseline" gap="2">
                              <Text weight="medium" truncate>
                                {row.name}
                              </Text>
                              <Text size="1" color="gray" wrap="nowrap">
                                {listDate(row.lastAt)}
                              </Text>
                            </Flex>
                            {row.caption ? (
                              <Text size="1" color="gray" truncate>
                                {row.caption}
                              </Text>
                            ) : null}
                            <Text size="2" color="gray" truncate>
                              {row.preview}
                            </Text>
                            {row.badge ? (
                              <Box mt="1">
                                <Badge color="amber" size="1">
                                  {row.badge}
                                </Badge>
                              </Box>
                            ) : null}
                          </Flex>
                        </Flex>
                      </NextLink>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </Flex>
        ) : (
          <Box p="3">
            <Text as="p" color="gray">
              {emptyText}
            </Text>
          </Box>
        )}
      </Box>
    </Flex>
  );
}
