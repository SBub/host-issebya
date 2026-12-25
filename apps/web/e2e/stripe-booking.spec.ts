import { expect, test } from "@playwright/test";
import {
  allowBookings,
  createHostWithUnit,
  createUser,
  declineAnalytics,
  login,
} from "./support/accounts";
import { testNames } from "./support/namespace";
import { isCheckout, payOnCheckout, skipWithoutStripe } from "./support/stripe";

const DAY_MS = 24 * 60 * 60 * 1000;
const NIGHTS = 2;
// Bookings open 90 days ahead. This far away the cleanup normally deletes the stay before the payout
// job looks at it.
const DAYS_AHEAD = 60;
// Two nights at the unit's 100 EUR.
const TOTAL = "€200.00";

function dayFromToday(days: number): string {
  return new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);
}

test.beforeEach(skipWithoutStripe);

test(
  "a guest pays for a stay and the host sees the booking",
  { tag: "@stripe" },
  async ({ browser, baseURL }, testInfo) => {
    test.setTimeout(240_000);
    const names = testNames("booking", testInfo.retry);
    const { tenantId, unitId } = await createHostWithUnit(names);
    await allowBookings(tenantId);
    await createUser(names.guestEmail);

    // Two people: each has a browser context of their own.
    const guestContext = await browser.newContext();
    const hostContext = await browser.newContext();
    await declineAnalytics(guestContext);
    await declineAnalytics(hostContext);
    const guest = await guestContext.newPage();
    const host = await hostContext.newPage();

    await test.step("the guest opens the booking and goes to Checkout", async () => {
      const from = dayFromToday(DAYS_AHEAD);
      const to = dayFromToday(DAYS_AHEAD + NIGHTS);
      await guest.goto(`/book/${unitId}?from=${from}&to=${to}&guests=2`);
      await login(guest, names.guestEmail);
      await expect(guest.getByRole("heading", { name: "Confirm and pay" })).toBeVisible();

      // A click before hydration may do nothing. A second press finds the same hold, and while the
      // first one works the button has another name.
      const pay = guest.getByRole("button", { name: `Pay ${TOTAL}` });
      await expect(async () => {
        if (!isCheckout(new URL(guest.url())) && (await pay.isVisible())) {
          await pay.click({ timeout: 1_000 });
        }
        await guest.waitForURL(isCheckout, { waitUntil: "commit", timeout: 15_000 });
      }).toPass({ timeout: 90_000 });
    });

    await test.step("the guest pays with the test card", async () => {
      await payOnCheckout(guest);
      await guest.waitForURL(
        (url) => url.origin === baseURL && url.pathname.startsWith("/trips/"),
        { waitUntil: "commit", timeout: 60_000 },
      );
    });

    await test.step("Stripe's webhook confirms the booking", async () => {
      // No reload: the page asks again by itself.
      await expect(
        guest.getByRole("status").filter({ hasText: "Your booking is confirmed" }),
      ).toBeVisible({ timeout: 60_000 });
    });

    await test.step("the host sees the booking", async () => {
      await host.goto("/dashboard/bookings");
      await login(host, names.hostEmail);
      const row = host.getByRole("row").filter({ hasText: names.unit });
      await expect(row).toHaveCount(1);
      await expect(row).toContainText(TOTAL);
    });

    await guestContext.close();
    await hostContext.close();
  },
);
