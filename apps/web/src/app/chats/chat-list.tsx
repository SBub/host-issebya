import { Avatar, Box, Flex, Heading, Link, ScrollArea, Text } from "@radix-ui/themes";
import NextLink from "next/link";
import { listDate, type ChatListRow } from "@/lib/guest-chats";
import { chatPath } from "@/lib/routes";

// The left pane of the guest's inbox: the "My chats" title and one row per conversation (avatar
// letter, unit name, last message date, one-line preview). The open conversation is highlighted.
export function ChatList({ rows, activeId }: { rows: ChatListRow[]; activeId?: string }) {
  return (
    <Flex direction="column" height="100%" minHeight="0">
      <Box p="3" style={{ borderBottom: "1px solid var(--gray-a5)" }}>
        <Heading as="h1" size="5">
          My chats
        </Heading>
      </Box>
      <Box flexGrow="1" minHeight="0">
        <ScrollArea type="auto" scrollbars="vertical">
          {rows.length > 0 ? (
            <Flex asChild direction="column" p="0" m="0">
              <ul>
                {rows.map((row) => {
                  const active = row.id === activeId;
                  return (
                    <li key={row.id}>
                      <Link asChild underline="none" highContrast>
                        <NextLink
                          href={chatPath(row.id)}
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
                              <Text size="2" color="gray" truncate>
                                {row.preview}
                              </Text>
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
                No chats yet.
              </Text>
            </Box>
          )}
        </ScrollArea>
      </Box>
    </Flex>
  );
}
