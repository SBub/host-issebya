"use client";

import { Button, Flex, Text } from "@radix-ui/themes";
import { useState, useTransition } from "react";
import type { AnalyticsConsent } from "@/lib/analytics-consent";
import { setAnalyticsConsent } from "@/app/analytics/actions";

const SAVE_FAILED_TEXT = "Your choice was not saved. Please try again.";

// Accept and Decline, the same size and variant: refusing is as easy as accepting.
export function ConsentButtons() {
  const [pending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);

  function choose(choice: AnalyticsConsent) {
    startTransition(async () => {
      let saved = false;
      try {
        saved = (await setAnalyticsConsent(choice)).status === "saved";
      } catch {
        // Offline or a server error: the line below says so.
      }
      setFailed(!saved);
    });
  }

  return (
    <Flex direction="column" gap="2">
      <Flex gap="2">
        <Button
          type="button"
          size="2"
          variant="soft"
          disabled={pending}
          onClick={() => choose("granted")}
        >
          Accept
        </Button>
        <Button
          type="button"
          size="2"
          variant="soft"
          disabled={pending}
          onClick={() => choose("denied")}
        >
          Decline
        </Button>
      </Flex>
      {failed ? (
        <Text as="p" role="alert" size="2" color="red">
          {SAVE_FAILED_TEXT}
        </Text>
      ) : null}
    </Flex>
  );
}
