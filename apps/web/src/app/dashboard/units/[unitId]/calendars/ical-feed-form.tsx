"use client";

import { Box, Button, Flex, Text, TextField } from "@radix-ui/themes";
import { useActionState } from "react";
import { INITIAL_FORM_STATE, type FormState } from "@/lib/form-state";
import { ICAL_SOURCES, ICAL_SOURCE_LABELS } from "@/lib/ical-sources";
import { FormMessage } from "@/app/dashboard/form-message";
import { FormSelect } from "@/app/dashboard/form-select";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

export function IcalFeedForm({ action }: { action: Action }) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  const values = state.status === "saved" ? {} : (state.values ?? {});

  return (
    <form key={state.round} action={formAction}>
      <Flex direction="column" gap="3" maxWidth="640px">
        <FormSelect
          label="From"
          name="source"
          defaultValue={values.source ?? "airbnb"}
          options={ICAL_SOURCES.map((source) => ({
            value: source,
            label: ICAL_SOURCE_LABELS[source],
          }))}
        />
        <Text as="label" size="2" weight="medium">
          <Flex direction="column" gap="1">
            Calendar link (iCal)
            <TextField.Root
              name="url"
              type="url"
              required
              maxLength={2000}
              placeholder="https://"
              defaultValue={values.url ?? ""}
            />
          </Flex>
        </Text>
        <Box>
          <Button type="submit" disabled={pending}>
            Link calendar
          </Button>
        </Box>
        <FormMessage state={state} />
      </Flex>
    </form>
  );
}
