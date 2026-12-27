import { expect, test } from "@playwright/test";

test("e2e: browser live run fails closed without native authority", async ({
  page,
}) => {
  test.setTimeout(60_000);
  // Go to app
  await page.goto("/");

  // Wait for the app to load (title indicates basic load)
  await expect(page).toHaveTitle(/Workflow Buttons/i);

  // Wait for the app shell/nav to be ready (nav links indicate loaded)
  await expect(page.locator('a').filter({ hasText: 'Buttons' })).toBeVisible();

  // Navigate to Workflows editor
  await page.locator('a').filter({ hasText: 'Workflows' }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Workflow Editor" }),
  ).toBeVisible();

  // Create a new simple workflow
  await page.click('button:has-text("New")');
  const workflowName = `E2E Workflow ${Date.now()}`;
  const workflowNameInput = page.locator('input[aria-label="Workflow name"]');
  await expect(workflowNameInput).toBeVisible();
  await workflowNameInput.fill(workflowName);
  await expect(workflowNameInput).toHaveValue(workflowName);

  // Save it which will persist and create an associated button
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".workflow-editor-status")).toHaveText(
    /Workflow saved\./,
  );

  // Open Buttons page
  await page.locator('a').filter({ hasText: 'Buttons' }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "My Buttons" }),
  ).toBeVisible();

  // Execute via the Button Grid widget (stable button element)
  const buttonGrid = page
    .locator(".wb-card")
    .filter({ has: page.getByRole("heading", { name: "Button Grid" }) })
    .first();
  await expect(buttonGrid).toBeVisible();

  const runButton = buttonGrid.getByRole("button", { name: workflowName });
  await expect(runButton).toBeVisible();
  await runButton.click();

  const approvalDialog = page.getByRole("dialog", {
    name: "Approve this exact revision?",
  });
  await expect(approvalDialog).toBeVisible();
  await approvalDialog
    .getByRole("button", { name: "Approve and run" })
    .click();
  await expect(approvalDialog).toBeHidden();
  await expect(page.getByRole("alert")).toContainText(
    "Native execution was denied (PLATFORM_FAILURE).",
  );

  // Workflow Board loads its data on mount. Refresh the page to re-fetch and
  // assert the denied browser attempt is recorded as a failure, never success.
  await page.reload();

  const boardRow = page
    .locator(".wb-workflow-item")
    .filter({ hasText: workflowName })
    .first();
  await expect(boardRow).toBeVisible();

  const statusText = boardRow.locator(".wb-workflow-status");
  await expect(statusText).toHaveText(/Failed/i);
  await expect(page.getByText(/Failed/).first()).toBeVisible();
  await expect(statusText).not.toHaveText(/Completed/i);
});
