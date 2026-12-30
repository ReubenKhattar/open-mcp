export const E2E_ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || "e2e-admin-password-not-a-secret";

export async function loginAdmin(baseURL: string): Promise<string> {
  const res = await fetch(`${baseURL}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: baseURL },
    body: JSON.stringify({ password: E2E_ADMIN_PASSWORD }),
  });
  if (!res.ok) throw new Error(`Admin login failed: ${res.status}`);
  const cookie = res.headers.get("set-cookie") ?? "";
  return cookie.split(";")[0] ?? "";
}

export async function signInUi(page: import("@playwright/test").Page, baseURL: string) {
  await page.goto(baseURL);
  await page.getByLabel("Admin Password").fill(E2E_ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.getByRole("button", { name: "Sign Out", exact: true }).waitFor();
}

export async function adminJson(baseURL: string, path: string, init?: RequestInit) {
  const cookie = await loginAdmin(baseURL);
  const res = await fetch(`${baseURL}${path}`, {
    ...init,
    headers: { "content-type": "application/json", cookie, origin: baseURL, ...(init?.headers ?? {}) },
  });
  return { res, body: await res.json() };
}
