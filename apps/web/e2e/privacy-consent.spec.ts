import { expect, test } from "@playwright/test";

test("a visitor accepts analytics on the privacy page and the choice is kept", async ({ page }) => {
  const choice = page.getByRole("region", { name: "Your choice" });
  const accept = choice.getByRole("button", { name: "Accept" });
  const banner = page.getByRole("region", { name: "Analytics consent" });

  await page.goto("/privacy");
  await expect(banner).toBeVisible();
  // A click before hydration does nothing, so click until the choice is saved. The consent banner
  // is fixed at the bottom of the window and can cover the page's own button, so the button is
  // scrolled to the middle of the window first.
  await expect(async () => {
    if (await accept.isEnabled()) {
      await accept.evaluate((button) => button.scrollIntoView({ block: "center" }));
      await accept.click({ timeout: 1_000 });
    }
    await expect(choice.getByText("Saved. You accepted analytics.")).toBeVisible({
      timeout: 3_000,
    });
  }).toPass();

  await page.reload();
  await expect(choice.getByText("You accepted analytics.", { exact: true })).toBeVisible();
  await expect(accept).toBeDisabled();
  await expect(banner).toBeHidden();
});
