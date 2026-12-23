"use client";

import { Box, Button, Flex, Grid, Text, TextField } from "@radix-ui/themes";
import { useActionState } from "react";
import { INITIAL_FORM_STATE, formView, type FormState } from "@/lib/form-state";
import type { RawValues } from "@/lib/form-values";
import { FormMessage } from "@/app/dashboard/form-message";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

const EMPTY: RawValues = { name: "", start_date: "", end_date: "", nightly_price: "" };

// Adds a seasonal price (no initialUpdatedAt) or edits one (with the loaded version). An add form
// clears after a save: a saved state carries no values, and the key changes on every response.
export function PricePeriodForm({
  action,
  initial = EMPTY,
  initialUpdatedAt,
  submitLabel,
}: {
  action: Action;
  initial?: RawValues;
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
        <Flex direction="column" gap="1">
          <Text as="label" size="2" weight="medium">
            <Flex direction="column" gap="1">
              Name
              <TextField.Root
                name="name"
                required
                maxLength={100}
                defaultValue={view.values.name}
              />
            </Flex>
          </Text>
          <Text size="1" color="gray">
            Guests may see this name.
          </Text>
        </Flex>
        <Grid columns={{ initial: "1", sm: "2" }} gap="3">
          <Text as="label" size="2" weight="medium">
            <Flex direction="column" gap="1">
              Start date
              <TextField.Root
                name="start_date"
                type="date"
                required
                defaultValue={view.values.start_date}
              />
            </Flex>
          </Text>
          <Text as="label" size="2" weight="medium">
            <Flex direction="column" gap="1">
              End date
              <TextField.Root
                name="end_date"
                type="date"
                required
                defaultValue={view.values.end_date}
              />
            </Flex>
          </Text>
        </Grid>
        <Text size="1" color="gray" mt="-2">
          The end date is not included: that night is back at the unit&apos;s normal price.
        </Text>
        <Text as="label" size="2" weight="medium">
          <Flex direction="column" gap="1">
            Nightly price
            <TextField.Root
              name="nightly_price"
              required
              inputMode="decimal"
              defaultValue={view.values.nightly_price}
            />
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
