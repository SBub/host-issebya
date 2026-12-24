"use client";

import { Box, Button, Checkbox, Flex, Grid, Text, TextArea, TextField } from "@radix-ui/themes";
import { useActionState } from "react";
import { chatSwitchLabel } from "@/lib/chat-switch-label";
import { INITIAL_FORM_STATE, formView, type FormState } from "@/lib/form-state";
import type { RawValues } from "@/lib/form-values";
import { UNIT_TYPES, UNIT_TYPE_LABELS } from "@/lib/unit-display";
import { FormMessage } from "@/app/dashboard/form-message";
import { FormSelect } from "@/app/dashboard/form-select";
import { UnitPriceFields } from "@/app/dashboard/unit-price-fields";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

export function UnitForm({
  action,
  initial,
  initialUpdatedAt,
  submitLabel,
  feeBps,
  plan,
}: {
  action: Action;
  initial: RawValues;
  initialUpdatedAt?: string;
  submitLabel: string;
  // The platform fee in basis points, from loadPlatformFeeBps.
  feeBps: number;
  // The tenant's plan: it decides who answers guest messages.
  plan: string;
}) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  const view = formView(state, initial, initialUpdatedAt);

  return (
    <form key={view.key} action={formAction}>
      {view.updatedAt !== undefined ? (
        <input type="hidden" name="loaded_updated_at" value={view.updatedAt} />
      ) : null}
      <Flex direction="column" gap="3">
        <Text as="label" size="2" weight="medium">
          <Flex direction="column" gap="1">
            Name
            <TextField.Root name="name" required maxLength={200} defaultValue={view.values.name} />
          </Flex>
        </Text>
        <FormSelect
          label="Type"
          name="type"
          defaultValue={view.values.type}
          options={UNIT_TYPES.map((type) => ({ value: type, label: UNIT_TYPE_LABELS[type] }))}
        />
        <Text as="label" size="2" weight="medium">
          <Flex direction="column" gap="1">
            Description
            <TextArea
              name="description"
              maxLength={5000}
              resize="vertical"
              defaultValue={view.values.description}
            />
          </Flex>
        </Text>
        <Text as="label" size="2" weight="medium">
          <Flex direction="column" gap="1">
            Max guests
            <TextField.Root
              name="max_guests"
              type="number"
              min={1}
              max={100}
              step={1}
              required
              defaultValue={view.values.max_guests}
            />
          </Flex>
        </Text>
        <UnitPriceFields
          defaultPrice={view.values.nightly_price}
          defaultCurrency={view.values.currency}
          feeBps={feeBps}
        />
        <Grid columns={{ initial: "1", sm: "2" }} gap="3">
          <Text as="label" size="2" weight="medium">
            <Flex direction="column" gap="1">
              Check-in
              <TextField.Root
                name="check_in_time"
                type="time"
                defaultValue={view.values.check_in_time}
              />
            </Flex>
          </Text>
          <Text as="label" size="2" weight="medium">
            <Flex direction="column" gap="1">
              Check-out
              <TextField.Root
                name="check_out_time"
                type="time"
                defaultValue={view.values.check_out_time}
              />
            </Flex>
          </Text>
        </Grid>
        <Text as="label" size="2" weight="medium">
          <Flex direction="column" gap="1">
            Amenities (one per line)
            <TextArea name="amenities" resize="vertical" defaultValue={view.values.amenities} />
          </Flex>
        </Text>
        <Text as="label" size="2" weight="medium">
          <Flex direction="column" gap="1">
            House rules
            <TextArea
              name="house_rules"
              maxLength={5000}
              resize="vertical"
              defaultValue={view.values.house_rules}
            />
          </Flex>
        </Text>
        <Text as="label" size="2">
          <Flex gap="2" align="center">
            <Checkbox name="chat_enabled" defaultChecked={view.values.chat_enabled === "on"} />
            {chatSwitchLabel(plan)}
          </Flex>
        </Text>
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
