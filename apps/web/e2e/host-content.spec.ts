import { expect, test } from "@playwright/test";
import { createUser, declineAnalytics, login } from "./support/accounts";
import { testNames } from "./support/namespace";

test("a new host adds a property, a unit and a knowledge base entry", async ({
  page,
  context,
}, testInfo) => {
  const names = testNames("content", testInfo.retry);
  await declineAnalytics(context);
  await createUser(names.hostEmail);

  await page.goto("/login");
  await login(page, names.hostEmail);

  await page.getByLabel("Business name", { exact: true }).fill(names.tenant);
  await page.getByRole("button", { name: "List your property" }).click();
  await expect(page.getByRole("heading", { name: names.tenant })).toBeVisible();

  // After a link to a form, wait for the form's own heading: the page before it may have a field with
  // the same label, and would take the text.
  await page.getByRole("link", { name: "Add property" }).click();
  await expect(page.getByRole("heading", { name: "Add a property" })).toBeVisible();
  await page.getByLabel("Name", { exact: true }).fill(names.property);
  await page.getByRole("button", { name: "Create property" }).click();
  await expect(page.getByRole("heading", { name: names.property, exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Add unit" }).click();
  await expect(
    page.getByRole("heading", { name: `Add a unit to ${names.property}` }),
  ).toBeVisible();
  await page.getByLabel("Name", { exact: true }).fill(names.unit);
  await page.getByLabel("Max guests", { exact: true }).fill("3");
  await page.getByLabel("Nightly price", { exact: true }).fill("120");
  await page.getByRole("button", { name: "Create unit" }).click();
  await expect(page.getByRole("heading", { name: names.unit, exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Back to the property" }).click();
  await expect(page.getByRole("link", { name: names.unit, exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Add entry" }).click();
  await expect(page.getByRole("heading", { name: "Add a knowledge base entry to" })).toBeVisible();
  await page.getByLabel("Title", { exact: true }).fill("Parking");
  await page.getByLabel("Text", { exact: true }).fill("Park for free on the street.");
  await page.getByRole("button", { name: "Create entry" }).click();
  await expect(page.getByRole("link", { name: "Parking", exact: true })).toBeVisible();

  // Also tidies up: the hourly job of an agent on this machine would pay to embed the entry.
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("No entries yet.")).toBeVisible();
});
