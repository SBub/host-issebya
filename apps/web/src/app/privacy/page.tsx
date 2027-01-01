import { Box, Flex, Heading, Text } from "@radix-ui/themes";
import { CONSENT_TEXT } from "@/lib/analytics-consent";
import { loadAnalyticsState, type AnalyticsState } from "@/lib/analytics-consent-store";
import { posthogConfig } from "@/lib/env";
import { createClient } from "@/lib/supabase/server";
import { ConsentButtons } from "@/app/analytics/consent-buttons";
import { PageHeader } from "@/app/page-header";

function currentChoiceText({ consent, askable }: AnalyticsState): string {
  if (!askable) {
    return "We could not load your current choice.";
  }
  return consent ? CONSENT_TEXT[consent] : "You have not chosen yet.";
}

// The short privacy note behind the consent banner (issue #270). Open to everyone, so a logged-out
// visitor can change the choice too. Without a project key there is no choice to make.
export default async function PrivacyPage() {
  const state = posthogConfig() ? await loadAnalyticsState(await createClient()) : null;

  return (
    <main>
      <PageHeader title="Privacy" description="How we use analytics on this site." />
      <Flex direction="column" gap="4" maxWidth="640px">
        <Text as="p">
          We count how the site is used, for example how often a place is viewed, dates are chosen
          or a booking is paid. This helps us decide what to improve.
        </Text>
        <Text as="p">
          If you decline, or have not chosen, we only count these events. Analytics stores nothing
          on your device and does not connect the events to your account.
        </Text>
        <Text as="p">
          If you accept, analytics stores an id on your device, in a cookie and in the
          browser&apos;s storage. When you are logged in, the events are connected to your internal
          account id.
        </Text>
        <Text as="p">
          We never send your email, name, phone number or any price to analytics. PostHog processes
          the data for us in the EU.
        </Text>
        <Text as="p">
          When you chat with a host&apos;s assistant, your messages and the assistant&apos;s replies
          are sent to PostHog in the EU, so we can check the quality of the answers. This does not
          depend on your analytics choice.
        </Text>
        <Text as="p">
          We remember your choice in a cookie and, when you are logged in, on your account. You can
          change it on this page at any time.
        </Text>
        {state ? (
          <Box asChild>
            <section aria-labelledby="analytics-choice">
              <Heading as="h2" id="analytics-choice" size="4" mb="2">
                Your choice
              </Heading>
              <Text as="p" mb="3">
                {currentChoiceText(state)}
              </Text>
              <ConsentButtons consent={state.consent} />
            </section>
          </Box>
        ) : null}
      </Flex>
    </main>
  );
}
