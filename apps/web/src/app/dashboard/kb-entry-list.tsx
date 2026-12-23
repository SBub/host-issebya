import { Badge, Button, Callout, Card, Flex, Link, Text } from "@radix-ui/themes";
import NextLink from "next/link";
import { lastConfirmedText, reviewCountText } from "@/lib/kb-review";
import { kbPath } from "@/lib/routes";
import { confirmKbAction, deleteKbAction } from "@/app/dashboard/kb/actions";

type KbListItem = {
  id: string;
  title: string;
  // Where the entry applies, e.g. a unit name or "Whole property".
  place: string;
  confirmedAt: string;
  reviewDue: boolean;
  warning?: string | null;
};

// The knowledge base entries of one property or of all of them, in the order given (the loaders put
// those due for review first), with their number due at the top.
export function KbEntryList({ entries, canDelete }: { entries: KbListItem[]; canDelete: boolean }) {
  if (entries.length === 0) {
    return (
      <Text as="p" color="gray" size="2">
        No entries yet.
      </Text>
    );
  }
  const countText = reviewCountText(entries.filter((entry) => entry.reviewDue).length);
  return (
    <>
      {countText ? (
        <Text as="p" size="2" weight="medium" mb="3">
          {countText}
        </Text>
      ) : null}
      <Flex asChild direction="column" gap="3" p="0" m="0" style={{ listStyle: "none" }}>
        <ul>
          {entries.map((entry) => (
            <li key={entry.id}>
              <Card size="1">
                <Flex justify="between" align="center" gap="3" wrap="wrap">
                  <Flex direction="column" gap="1">
                    <Flex gap="2" align="baseline" wrap="wrap">
                      <Link asChild weight="medium">
                        <NextLink href={kbPath(entry.id)}>{entry.title}</NextLink>
                      </Link>
                      <Text size="2" color="gray">
                        ({entry.place})
                      </Text>
                      {entry.reviewDue ? <Badge color="amber">To review</Badge> : null}
                    </Flex>
                    {entry.reviewDue ? (
                      <Text size="2" color="gray">
                        {lastConfirmedText(entry.confirmedAt)}
                      </Text>
                    ) : null}
                  </Flex>
                  <Flex align="center" gap="2" wrap="wrap">
                    {entry.reviewDue ? (
                      <form action={confirmKbAction.bind(null, entry.id)}>
                        <Button type="submit" size="1" aria-label={`Still true: ${entry.title}`}>
                          Still true
                        </Button>
                      </form>
                    ) : null}
                    <Button asChild size="1" variant="soft">
                      <NextLink href={kbPath(entry.id)} aria-label={`Edit: ${entry.title}`}>
                        Edit
                      </NextLink>
                    </Button>
                    {canDelete ? (
                      <form action={deleteKbAction.bind(null, entry.id)}>
                        <Button type="submit" size="1" color="red" variant="soft">
                          Delete
                        </Button>
                      </form>
                    ) : null}
                  </Flex>
                </Flex>
                {entry.warning ? (
                  <Callout.Root color="amber" role="status" size="1" mt="2">
                    <Callout.Text>{entry.warning}</Callout.Text>
                  </Callout.Root>
                ) : null}
              </Card>
            </li>
          ))}
        </ul>
      </Flex>
    </>
  );
}
