"use client";

import { Button, Flex, Text } from "@radix-ui/themes";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { CONSENT_TEXT, type AnalyticsConsent } from "@/lib/analytics-consent";
import { setAnalyticsConsent } from "@/app/analytics/actions";

const SAVE_FAILED_TEXT = "Your choice was not saved. Please try again.";

const CHOICES: { choice: AnalyticsConsent; label: string }[] = [
  { choice: "granted", label: "Accept" },
  { choice: "denied", label: "Decline" },
];

// Radix greys out every disabled button; the current choice keeps the solid colours to stand out.
const CURRENT_STYLE = { background: "var(--accent-9)", color: "var(--accent-contrast)" };

// Accept and Decline, the same size and, until there is a choice, the same look: refusing is as
// easy as accepting. The current choice is marked and disabled; the other one stays available.
export function ConsentButtons({ consent }: { consent: AnalyticsConsent | null }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);
  const [saved, setSaved] = useState<AnalyticsConsent | null>(null);
  const current = saved ?? consent;

  function choose(choice: AnalyticsConsent) {
    startTransition(async () => {
      let ok = false;
      try {
        ok = (await setAnalyticsConsent(choice)).status === "saved";
      } catch {
        // Offline or a server error: the line below says so.
      }
      setFailed(!ok);
      if (ok) {
        setSaved(choice);
        router.refresh();
      }
    });
  }

  return (
    <Flex direction="column" gap="2">
      <Flex gap="2">
        {CHOICES.map(({ choice, label }) => (
          <Button
            key={choice}
            type="button"
            size="2"
            variant={current === choice ? "solid" : "soft"}
            style={current === choice ? CURRENT_STYLE : undefined}
            disabled={pending || current === choice}
            onClick={() => choose(choice)}
          >
            {label}
          </Button>
        ))}
      </Flex>
      {failed ? (
        <Text as="p" role="alert" size="2" color="red">
          {SAVE_FAILED_TEXT}
        </Text>
      ) : saved ? (
        <Text as="p" role="status" size="2">
          {`Saved. ${CONSENT_TEXT[saved]}`}
        </Text>
      ) : null}
    </Flex>
  );
}
