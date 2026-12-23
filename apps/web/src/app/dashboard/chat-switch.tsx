"use client";

import { Flex, Switch, Text } from "@radix-ui/themes";
import { useOptimistic, useTransition } from "react";
import { chatSwitchLabel } from "@/lib/chat-switch-label";
import { setChatEnabled } from "@/app/dashboard/actions";

// The guest messages switch of one unit, on every plan; the label says who answers. It flips at once and saves through the server action;
// the page re-renders with the saved value when the action revalidates /dashboard.
export function ChatSwitch({
  unitId,
  unitName,
  enabled,
  plan,
}: {
  unitId: string;
  unitName: string;
  enabled: boolean;
  plan: string;
}) {
  const [optimistic, setOptimistic] = useOptimistic(enabled);
  const [pending, startTransition] = useTransition();
  const label = chatSwitchLabel(plan);
  return (
    <Text as="label" size="2">
      <Flex align="center" gap="2">
        <Switch
          checked={optimistic}
          disabled={pending}
          aria-label={`${label} for ${unitName}`}
          onCheckedChange={(next) =>
            startTransition(async () => {
              setOptimistic(next);
              await setChatEnabled(unitId, next);
            })
          }
        />
        {label}
      </Flex>
    </Text>
  );
}
