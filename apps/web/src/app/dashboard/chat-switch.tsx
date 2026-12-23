"use client";

import { Flex, Switch, Text } from "@radix-ui/themes";
import { useOptimistic, useTransition } from "react";
import { setChatEnabled } from "@/app/dashboard/actions";

// The AI chat on/off switch of one unit. It flips at once and saves through the server action;
// the page re-renders with the saved value when the action revalidates /dashboard.
export function ChatSwitch({
  unitId,
  unitName,
  enabled,
  disabled = false,
}: {
  unitId: string;
  unitName: string;
  enabled: boolean;
  disabled?: boolean;
}) {
  const [optimistic, setOptimistic] = useOptimistic(enabled);
  const [pending, startTransition] = useTransition();
  return (
    <Text as="label" size="2">
      <Flex align="center" gap="2">
        <Switch
          checked={optimistic}
          disabled={disabled || pending}
          aria-label={`AI chat for ${unitName}`}
          onCheckedChange={(next) =>
            startTransition(async () => {
              setOptimistic(next);
              await setChatEnabled(unitId, next);
            })
          }
        />
        AI chat {optimistic ? "on" : "off"}
      </Flex>
    </Text>
  );
}
