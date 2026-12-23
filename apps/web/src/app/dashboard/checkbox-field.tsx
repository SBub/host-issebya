import { Flex, Text } from "@radix-ui/themes";
import type { ReactNode } from "react";

// A checkbox with a bold label and a grey hint under it; the whole block is the label.
export function CheckboxField({
  checkbox,
  label,
  hint,
}: {
  checkbox: ReactNode;
  label: string;
  hint: string;
}) {
  return (
    <Text as="label" size="2">
      <Flex gap="2" align="start">
        {checkbox}
        <Flex direction="column" gap="1">
          <Text weight="medium">{label}</Text>
          <Text color="gray">{hint}</Text>
        </Flex>
      </Flex>
    </Text>
  );
}
