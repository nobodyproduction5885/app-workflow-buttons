import { expect, test } from "@playwright/test";
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

for (const width of [1280, 390]) {
  test(`draft, saved run, history and fresh retry at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 900 });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("/workflows");
    await expect(page.getByLabel("Workflow name")).toBeVisible();
    await page.getByLabel("Workflow name").fill("Synthetic core-loop workflow");
    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Workflow memory folder");
    await page.getByLabel("Variable type").selectOption("file_path");
    await page.getByLabel("Initial value").fill("C:\\synthetic\\workflow-memory");
    await expect(page.getByLabel("Initial value")).toHaveValue("C:\\synthetic\\workflow-memory");
    await page.getByRole("button", { name: "Validate", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Validation valid");
    await page.getByRole("button", { name: "Simulate", exact: true }).click();
    await expect(page.getByRole("region", { name: "Draft inspection" })).toContainText("existence are unverified");
    await expect(page.getByRole("button", { name: "Step through unavailable" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Run live", exact: true })).toBeDisabled();

    const evidence = process.env.WORKFLOW_BUTTONS_EVIDENCE_DIR;
    if (evidence) {
      await mkdir(evidence, { recursive: true });
      await page.screenshot({ path: path.join(evidence, `editor-${width}.png`), fullPage: true });
    }
    await page.getByLabel("Selected operation").selectOption("op1");
    await expect(page.getByRole("heading", { name: "Properties", exact: true })).toBeVisible();
    await page.getByLabel("Literal value").fill("7");
    await expect(page.getByLabel("Literal value")).toHaveValue("7");
    if (evidence) await page.screenshot({ path: path.join(evidence, `properties-${width}.png`), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole("link", { name: "History", exact: true }).click();
    await expect(page.getByText(/No runs yet/)).toBeVisible();
    await page.getByRole("link", { name: "Workflows", exact: true }).click();
    await expect(page.getByLabel("Workflow name")).toHaveValue("Sample Workflow");
    await page.getByLabel("Workflow name").fill("Synthetic core-loop workflow");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Workflow saved.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Run live", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Approve this exact revision?" });
    await expect(dialog).toBeVisible();
    if (evidence) await page.screenshot({ path: path.join(evidence, `approval-${width}.png`), fullPage: true });
    await dialog.getByRole("button", { name: "Approve and run" }).click();
    await expect(page.getByRole("alert")).toContainText("Native execution was denied (PLATFORM_FAILURE)");
    const firstLink = await page.getByRole("link", { name: "Inspect run" }).getAttribute("href");
    await page.getByRole("link", { name: "Inspect run" }).click();
    await expect(page.getByRole("heading", { name: "Execution detail" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Run detail" })).toContainText("failed");
    await page.getByRole("button", { name: "Retry with current approval" }).click();
    await expect(page.getByRole("alert")).toContainText("Native execution was denied (PLATFORM_FAILURE)");
    const nextLink = await page.getByRole("link", { name: "Inspect run" }).getAttribute("href");
    expect(nextLink).not.toBe(firstLink);
    await page.getByRole("link", { name: "Inspect run" }).click();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Execution detail" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Run detail" })).toContainText("failed");
    await expect(page.getByRole("button", { name: "Cancel this run" })).toBeDisabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    const secondPage = await context.newPage();
    await secondPage.goto("/");
    await expect(secondPage.getByText(/Close the other Workflow Buttons instance/)).toBeVisible();
    await secondPage.close();
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Execution detail" })).toBeVisible();
    if (evidence) {
      await page.screenshot({ path: path.join(evidence, `history-${width}.png`), fullPage: true });
      const bytes = await page.evaluate(() => localStorage.getItem("workflow-buttons:v1:sqlite"));
      expect(bytes).toBeTruthy();
      await writeFile(path.join(evidence, `browser-database-${width}.sqlite`), Buffer.from(bytes!, "base64"));
    }
    expect(errors).toEqual([]);
  });
}
