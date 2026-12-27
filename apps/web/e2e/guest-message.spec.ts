import { expect, test } from "@playwright/test";
import { createHostWithUnit, createUser, declineAnalytics, login } from "./support/accounts";
import { testNames } from "./support/namespace";

const QUESTION = "Is there a lift in the building?";
const ANSWER = "Yes, it goes up to your floor.";

test("a guest writes to a Free plan host and sees the answer live", async ({
  browser,
}, testInfo) => {
  const names = testNames("message", testInfo.retry);
  const { unitId } = await createHostWithUnit(names);
  await createUser(names.guestEmail);

  // Two people: each has a browser context of their own.
  const guestContext = await browser.newContext();
  const hostContext = await browser.newContext();
  await declineAnalytics(guestContext);
  await declineAnalytics(hostContext);
  const guest = await guestContext.newPage();
  const host = await hostContext.newPage();

  const chat = guest.getByRole("dialog", { name: `Chat about ${names.unit}` });
  const openChat = guest.getByRole("button", { name: "Chat with us" });

  await test.step("the guest logs in from the unit page and sends a message", async () => {
    await guest.goto(`/stay/${unitId}`);
    // A click before hydration does nothing, so click until the login page shows. A slow click can
    // time out and still open that page, which has no such button.
    await expect(async () => {
      if (await openChat.isVisible()) {
        await openChat.click({ timeout: 1_000 });
      }
      await expect(guest).toHaveURL(/\/login\?/, { timeout: 3_000 });
    }).toPass();
    await login(guest, names.guestEmail);
    await expect(guest).toHaveURL(`/stay/${unitId}`);

    await expect(async () => {
      if (!(await chat.isVisible())) {
        await openChat.click({ timeout: 1_000 });
      }
      await expect(chat).toBeVisible({ timeout: 3_000 });
    }).toPass();
    await chat.getByLabel("Message", { exact: true }).fill(QUESTION);
    await chat.getByRole("button", { name: "Send", exact: true }).click();
    await expect(chat.getByText("Your message was sent to the host.")).toBeVisible();
  });

  const badge = host.getByLabel("1 conversation waiting");

  await test.step("the host finds the message in the inbox", async () => {
    await host.goto("/dashboard/inbox");
    await login(host, names.hostEmail);
    await expect(
      host.getByRole("link").filter({ hasText: names.unit }).getByText("Needs your answer"),
    ).toBeVisible();
    // Scoped to the list row: once the thread pane opens, its message bubble has the same text.
    await expect(
      host.getByRole("link").filter({ hasText: names.unit }).getByText(`Guest: ${QUESTION}`),
    ).toBeVisible();
    await expect(badge).toBeVisible();
  });

  await test.step("the host answers", async () => {
    // Unticked: no knowledge base entry and no event for the agent.
    const teach = host.getByRole("checkbox", { name: "Teach the assistant this answer" });
    await expect(async () => {
      await teach.uncheck({ timeout: 1_000 });
      await expect(host.getByLabel("Answer to save")).toBeHidden({ timeout: 1_000 });
    }).toPass();
    await host.getByLabel("Your reply to the guest").fill(ANSWER);
    await host.getByRole("button", { name: "Send answer" }).click();
    await expect(badge).toBeHidden();
  });

  await test.step("the guest sees the answer without a reload", async () => {
    await expect(chat.getByRole("listitem").filter({ hasText: ANSWER })).toContainText("Host");
  });

  await guestContext.close();
  await hostContext.close();
});
