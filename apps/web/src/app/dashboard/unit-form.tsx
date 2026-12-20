"use client";

import { Box, Button, Checkbox, Flex, Grid, Text, TextArea, TextField } from "@radix-ui/themes";
import { useActionState } from "react";
import { INITIAL_FORM_STATE, formView, type FormState } from "@/lib/form-state";
import type { RawValues } from "@/lib/form-values";
import { CURRENCIES, UNIT_TYPES, UNIT_TYPE_LABELS } from "@/lib/unit-display";
import { FormMessage } from "@/app/dashboard/form-message";
import { FormSelect } from "@/app/dashboard/form-select";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

export function UnitForm({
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
  const view = formView(state, initial, initialUpdatedAt);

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
        <Grid columns={{ initial: "1", sm: "2" }} gap="3">
          <Text as="label" size="2" weight="medium">
            <Flex direction="column" gap="1">
              Nightly price
              <TextField.Root
                name="nightly_price"
                type="number"
                min={0}
                max={100000}
                step="0.01"
                required
                defaultValue={view.values.nightly_price}
              />
            </Flex>
          </Text>
          <FormSelect
            label="Currency"
            name="currency"
            defaultValue={view.values.currency}
            options={CURRENCIES.map((currency) => ({ value: currency, label: currency }))}
          />
        </Grid>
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
            AI chat on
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
