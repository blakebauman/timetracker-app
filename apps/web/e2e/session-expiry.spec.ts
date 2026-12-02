import { test, expect, type Page } from "@playwright/test";
import { signUp } from "./auth";

// A session that dies under an open tab (expired, revoked elsewhere) used to
// leave the app on screen with a "Failed to …" toast per request in flight.
// The first 401 now sends the tab to sign-in, and signing in returns to the
// page it was on.

async function signIn(page: Page, email: string) {
  const origin = new URL(page.url()).origin;
  const res = await page.request.post("/api/auth/sign-in/email", {
    data: { email, password: "TestPassword123!" },
    headers: { origin },
  });
  expect(res.ok()).toBe(true);
}

test("an expired session redirects to sign-in and returns to the page", async ({ page, context }) => {
  const { email } = await signUp(page);
  await page.goto("/projects");
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();

  // The session is gone server-side as far as this tab can tell.
  await context.clearCookies();

  // An in-app navigation fires API calls, which now answer 401.
  await page.getByRole("link", { name: "Reports" }).first().click();
  await page.waitForURL(/\/login\?expired=1&next=%2Freports/);
  await expect(page.getByRole("status").filter({ hasText: "Your session expired" })).toBeVisible();
  await expect(page.getByText(/^Failed to/)).toHaveCount(0);

  await signIn(page, email);
  await page.reload();
  await page.waitForURL("/reports");
});

test("a signed-out deep link survives sign-in; an off-site next does not", async ({ page }) => {
  const { email } = await signUp(page);
  await page.context().clearCookies();

  await page.goto("/tasks?view=board");
  await page.waitForURL(/\/login\?next=%2Ftasks%3Fview%3Dboard$/);
  // A deep link isn't an expiry — no notice.
  await expect(page.getByText("Your session expired")).toHaveCount(0);

  await page.goto("/login?next=//evil.example/x");
  await signIn(page, email);
  await page.reload();
  await page.waitForURL((url) => url.pathname === "/" && url.host === new URL(page.url()).host);
});
