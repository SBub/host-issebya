"use client";

import { Box, Button, Flex, Text, TextField } from "@radix-ui/themes";
import { useActionState, useState, useSyncExternalStore } from "react";
import { INITIAL_FORM_STATE, formView, type FormState } from "@/lib/form-state";
import type { RawValues } from "@/lib/form-values";
import { timeZoneOptions } from "@/lib/timezones";
import { FormMessage } from "@/app/dashboard/form-message";
import { FormSelect } from "@/app/dashboard/form-select";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

function subscribeNever(): () => void {
  return () => {};
}

function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function serverTimeZone(): null {
  return null;
}

export function PropertyForm({
  action,
  initial,
  initialUpdatedAt,
  submitLabel,
}: {
  action: Action;
  initial: RawValues;
  initialUpdatedAt?: string;
  submitLabel: string;
}) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  // On create the zone defaults to the browser's; the server snapshot is null, so there is no
  // hydration mismatch and no effect.
  const browserZone = useSyncExternalStore(subscribeNever, browserTimeZone, serverTimeZone);
  const view = formView(state, initial, initialUpdatedAt);
  // A pick belongs to the form round it was made in; a new round or a reload resets it.
  const [picked, setPicked] = useState<{ key: string; zone: string } | null>(null);
  const timezone =
    (picked?.key === view.key ? picked.zone : null) ??
    (view.values.timezone || browserZone || "UTC");

  return (
    <form key={view.key} action={formAction}>
      {view.updatedAt !== undefined ? (
        <input type="hidden" name="loaded_updated_at" value={view.updatedAt} />
      ) : null}
      <Flex direction="column" gap="3" maxWidth="640px">
        <Text as="label" size="2" weight="medium">
          <Flex direction="column" gap="1">
            Name
            <TextField.Root name="name" required maxLength={200} defaultValue={view.values.name} />
          </Flex>
        </Text>
        <Text as="label" size="2" weight="medium">
          <Flex direction="column" gap="1">
            Address
            <TextField.Root name="address" maxLength={500} defaultValue={view.values.address} />
          </Flex>
        </Text>
        <FormSelect
          label="Time zone"
          name="timezone"
          value={timezone}
          onValueChange={(zone) => setPicked({ key: view.key, zone })}
          options={timeZoneOptions(timezone).map((zone) => ({ value: zone, label: zone }))}
        />
        <Box>
          <Button type="submit" disabled={pending}>
            {submitLabel}
          </Button>
        </Box>
        <FormMessage state={view.shown} />
      </Flex>
    </form>
  );
}
