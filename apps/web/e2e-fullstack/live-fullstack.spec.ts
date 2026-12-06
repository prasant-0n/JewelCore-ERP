import { test, expect, type Page } from "@playwright/test";

const apiPort = process.env.E2E_API_PORT || "4000";
const apiBaseUrl = `http://127.0.0.1:${apiPort}/api/v1`;

async function enableStrictLiveApi(page: Page) {
  await page.addInitScript((resolvedApiUrl: string) => {
    const win = window as {
      __JEWELCORE_STRICT_API__?: boolean;
      __JEWELCORE_API_URL__?: string;
    };
    win.__JEWELCORE_STRICT_API__ = true;
    win.__JEWELCORE_API_URL__ = resolvedApiUrl;
  }, apiBaseUrl);
}

async function loginThroughLiveApi(page: Page) {
  await page.goto("/login");
  await page.locator('input[id="email"]').fill("rachel.r@jewelcore.internal");
  await page.locator('input[id="password"]').fill("JewelCore@2026");
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(/\/$/);
}

test.describe("Phase D: Live Full-Stack Strict API & PostgreSQL Persistence", () => {
  test("authenticates against real Express + Argon2id backend and rejects mock JWTs", async ({
    page,
  }) => {
    await enableStrictLiveApi(page);

    // Unauthenticated visitor must be routed to /login (no webdriver bypass in strict mode)
    await page.goto("/");
    await expect(page).toHaveURL(/\/login/);

    // Invalid credential fails cleanly with real 401 from backend
    await page.locator('input[id="email"]').fill("rachel.r@jewelcore.internal");
    await page.locator('input[id="password"]').fill("JewelCore@WrongPass999");
    await page.locator('button[type="submit"]').click();
    await expect(page.getByText(/Invalid email or password/i)).toBeVisible();

    // Valid credential logs in via live PostgreSQL + JWT
    await loginThroughLiveApi(page);
    await expect(page.locator("h1").first()).toContainText(
      /Executive Control Tower/i,
    );
    await expect(page.getByTestId("strict-api-banner")).toHaveCount(0);

    const token = await page.evaluate(() =>
      localStorage.getItem("jewelcore_token"),
    );
    expect(token).toBeTruthy();
    expect(token?.startsWith("mock-jwt-")).toBe(false);
  });

  test("persists a balanced journal voucher in PostgreSQL across full page reload", async ({
    page,
  }) => {
    await enableStrictLiveApi(page);
    await loginThroughLiveApi(page);

    const uniqueNarration = `Live E2E Voucher Reconciliation ${Date.now()}`;

    await page.goto("/accounting");
    await expect(page.locator("h1").first()).toContainText(/Financial Governance|General Ledger|Accounting/i);
    await expect(page.getByTestId("strict-api-banner")).toHaveCount(0);

    // Open New Journal Voucher modal and submit real POST /accounting/journals
    await page.getByRole("button", { name: /New Journal Voucher/i }).click();
    await page
      .locator("input[placeholder='Enter detailed transaction explanation...']")
      .fill(uniqueNarration);
    await page.locator("input[placeholder='150000']").fill("25000");
    await page.getByRole("button", { name: "Post Voucher" }).click();

    await expect(page.getByText("Journal Voucher Posted")).toBeVisible();
    await expect(page.getByText(uniqueNarration).first()).toBeVisible();

    // Full reload proves persistence in real PostgreSQL (no mock in-memory fallback)
    await page.reload();
    await expect(page.getByTestId("strict-api-banner")).toHaveCount(0);
    await expect(page.getByText(uniqueNarration).first()).toBeVisible();
  });

  test("hydrates seeded PostgreSQL registries cleanly in strict mode on /schemes, /manufacturing, and /storage", async ({
    page,
  }) => {
    await enableStrictLiveApi(page);
    await loginThroughLiveApi(page);

    await page.goto("/schemes");
    await expect(page.getByTestId("strict-api-banner")).toHaveCount(0);
    await expect(page.locator("h1").first()).toBeVisible();

    await page.goto("/manufacturing");
    await expect(page.getByTestId("strict-api-banner")).toHaveCount(0);
    await expect(page.locator("h1").first()).toBeVisible();

    await page.goto("/storage");
    await expect(page.getByTestId("strict-api-banner")).toHaveCount(0);
    await expect(page.getByText(/VLT-01/i).first()).toBeVisible();
  });
});
