import { expect, test } from "@playwright/test";
import { createHostWithUnit, declineAnalytics, login } from "./support/accounts";
import { testNames } from "./support/namespace";
import { markConnectedAccount, skipWithoutStripe } from "./support/stripe";

test.beforeEach(skipWithoutStripe);

test(
  "a new host is sent to Stripe to set up payouts",
  { tag: "@stripe" },
  async ({ page, context }, testInfo) => {
    test.setTimeout(180_000);
    const since = new Date();
    const names = testNames("payouts", testInfo.retry);
    await declineAnalytics(context);
    const { tenantId } = await createHostWithUnit(names);

    await page.goto("/dashboard/payouts");
    await login(page, names.hostEmail);
    await expect(page.getByRole("heading", { name: "Payouts", exact: true })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Not set up" })).toBeVisible();

    // A click before hydration does nothing, so open the list until the choice shows.
    const country = page.getByRole("combobox", { name: /Country of your bank account/ });
    const germany = page.getByRole("option", { name: "Germany", exact: true });
    await expect(async () => {
      if (!(await germany.isVisible())) {
        await country.click({ timeout: 1_000 });
      }
      await germany.click({ timeout: 2_000 });
      await expect(country).toContainText("Germany", { timeout: 1_000 });
    }).toPass();

    // Once, never in a retry loop: a refusal by Stripe must fail the test (issue #295).
    await page.getByRole("button", { name: "Set up payouts" }).click();
    await Promise.race([
      page.waitForURL((url) => url.protocol === "https:" && url.hostname === "connect.stripe.com", {
        waitUntil: "commit",
        timeout: 60_000,
      }),
      page
        .getByText("Could not finish, try again")
        .waitFor()
        .then(() => {
          throw new Error("the app could not start the onboarding: see the web project's log");
        }),
    ]);

    // Stripe's own form is out of scope.
    await markConnectedAccount({ tenantId, name: names.tenant, since });
  },
);
