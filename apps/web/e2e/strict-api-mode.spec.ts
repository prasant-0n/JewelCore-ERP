import { test, expect } from "@playwright/test";

test.describe("Phase C: Strict API Mode & Remaining UI Cleanup", () => {
  test("strict mode blocks auto-login mock session and never writes mock-jwt tokens", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      (window as { __JEWELCORE_STRICT_API__?: boolean }).__JEWELCORE_STRICT_API__ =
        true;
    });

    await page.route("**/api/v1/**", (route) => route.abort("connectionrefused"));

    await page.goto("/");
    await expect(page).toHaveURL(/\/login/);

    await page.locator('input[id="email"]').fill("rachel.r@jewelcore.internal");
    await page.locator('input[id="password"]').fill("JewelCore@2026");
    await page.locator('button[type="submit"]').click();

    await expect(
      page.getByText(/Cannot connect to JewelCore authentication API/i),
    ).toBeVisible();

    const storedToken = await page.evaluate(() =>
      localStorage.getItem("jewelcore_token"),
    );
    const storedRefresh = await page.evaluate(() =>
      localStorage.getItem("jewelcore_refresh_token"),
    );
    expect(storedToken).toBeNull();
    expect(storedRefresh).toBeNull();
  });

  test("strict mode displays connectivity banner, suppresses mock ledger rows, and clears on health recovery", async ({
    page,
  }) => {
    let apiHealthy = false;

    await page.addInitScript(() => {
      (window as { __JEWELCORE_STRICT_API__?: boolean }).__JEWELCORE_STRICT_API__ =
        true;
      localStorage.setItem("jewelcore_token", "e2e-strict-session-token");
      localStorage.setItem(
        "jewelcore_user",
        JSON.stringify({
          id: "0192e300-0002-7000-8000-000000000001",
          organizationId: "0192e300-0001-7000-8000-000000000001",
          email: "rachel.r@jewelcore.internal",
          firstName: "Rachel",
          lastName: "R.",
          role: "Managing Director & Store Manager",
          initials: "RR",
        }),
      );
    });

    await page.route("**/api/v1/**", async (route) => {
      const url = route.request().url();
      if (apiHealthy && url.endsWith("/health")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ status: "ok" }),
        });
        return;
      }
      await route.abort("connectionrefused");
    });

    await page.goto("/accounting");

    const banner = page.getByTestId("strict-api-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("API CONNECTION REQUIRED");

    // Mock fallback voucher JV-2026-9041 must NOT appear when strict mode is enabled
    await expect(page.getByText("JV-2026-9041")).toHaveCount(0);

    // Recover health endpoint and verify banner clears on Retry Connection
    apiHealthy = true;
    await banner.getByRole("button", { name: /Retry Connection/i }).click();
    await expect(banner).toBeHidden();
  });

  test("QC and Pricing cards use TactileCard accent without floating Selected badge, and mobile search overlay is solid", async ({
    page,
  }) => {
    await page.goto("/qc");
    await expect(page.locator("h1").first()).toContainText(
      /Analytical QC & Metallurgical Assay Directory/i,
    );
    await expect(page.getByText("Selected", { exact: true })).toHaveCount(0);

    await page.goto("/pricing");
    await expect(page.locator("h1").first()).toContainText(
      /Bullion Fixing, Dynamic Making Charges & Margin Rules/i,
    );
    await expect(page.getByText("Selected", { exact: true })).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    const searchToggle = page
      .locator('header button[aria-label="Toggle command search bar"]')
      .first();
    await expect(searchToggle).toBeVisible();
    await searchToggle.click();
    const palette = page.getByRole("dialog").first();
    await expect(palette).toBeVisible();
    await expect(palette).not.toHaveClass(/backdrop-blur-md/);
  });
});
