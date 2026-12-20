import { Flex, Heading, Text } from "@radix-ui/themes";
import type { ReactNode } from "react";

// The page title (an h1) and an optional one-line description, shared by every restyled page.
export function PageHeader({ title, description }: { title: ReactNode; description?: ReactNode }) {
  return (
    <Flex direction="column" gap="1" mb="4">
      <Heading as="h1" size="6">
        {title}
      </Heading>
      {description ? (
        <Text as="p" color="gray" size="3">
          {description}
        </Text>
      ) : null}
    </Flex>
  );
}
