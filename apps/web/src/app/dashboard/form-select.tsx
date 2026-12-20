"use client";

import { Flex, Select, Text } from "@radix-ui/themes";
import { useState, type ReactNode } from "react";

// A Radix Select item cannot have the value "", so an option whose real value is "" (the whole
// property, an unchosen country) uses this internal item value instead. It is never submitted.
const EMPTY_ITEM = "__empty__";

type Option = { value: string; label: string };

// A labelled Radix Select for a dashboard form. The hidden input next to it is what the form
// submits, under the real name and value, before and after hydration (Radix's own hidden select
// has no options at server render). The trigger shows the chosen label, so the server HTML shows
// the value too. Select.Root has no name; `required` still blocks an unchosen submit.
export function FormSelect({
  label,
  name,
  options,
  value,
  defaultValue,
  onValueChange,
  required,
  placeholder,
}: {
  label: ReactNode;
  name: string;
  options: Option[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  required?: boolean;
  placeholder?: string;
}) {
  const [own, setOwn] = useState(defaultValue);
  const current = value ?? own ?? "";
  const hasEmpty = options.some((option) => option.value === "");
  const toItem = (real: string) => (real === "" && hasEmpty ? EMPTY_ITEM : real);
  const fromItem = (item: string) => (item === EMPTY_ITEM ? "" : item);
  const selected = options.find((option) => option.value === current);

  return (
    <>
      <Text as="label" size="2" weight="medium">
        <Flex direction="column" gap="1">
          {label}
          <Select.Root
            value={toItem(current)}
            onValueChange={(item) => {
              const next = fromItem(item);
              setOwn(next);
              onValueChange?.(next);
            }}
            required={required}
          >
            <Select.Trigger placeholder={placeholder}>{selected?.label}</Select.Trigger>
            <Select.Content>
              {options.map((option) => (
                <Select.Item key={option.value} value={toItem(option.value)}>
                  {option.label}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </Flex>
      </Text>
      <input type="hidden" name={name} value={current} />
    </>
  );
}
