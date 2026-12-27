import { expect, test } from "@playwright/test";

test("smoke: loads the app shell", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/Workflow Buttons/i);
});
