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
  await page.locator(".app-frame").waitFor();
  const firstRun = page.getByRole("heading", { name: "First run" });
  if (await firstRun.isVisible().catch(() => false)) {
    const skip = page.getByRole("button", { name: "Skip" });
    if (await skip.isVisible().catch(() => false)) {
      await skip.click();
    } else {
      await page.getByRole("button", { name: "Continue" }).click();
      await skip.click();
    }
    await page.getByRole("heading", { name: "Work" }).first().waitFor();
  }
}

export async function adminJson(baseURL: string, path: string, init?: RequestInit) {
  const cookie = await loginAdmin(baseURL);
  const headers: Record<string, string> = { "content-type": "application/json", cookie, ...((init?.headers as Record<string, string> | undefined) ?? {}) };
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET" && !headers["If-Match"] && !headers["if-match"]) {
    const board = path.match(/^\/api\/board\/([^/]+)/);
    if (board && !["bulk", "export", "import", "sweep-overdue"].includes(board[1])) {
      const current = await fetch(`${baseURL}/api/board/${board[1]}`, { headers: { cookie, "X-Open-MCP-Space": "spc_default" } });
      if (current.ok) {
        const body = (await current.json()) as { note?: { version?: number } };
        if (body.note?.version) headers["If-Match"] = `"${body.note.version}"`;
      }
    }
    if (path === "/api/board/bulk" && init?.body) {
      const payload = JSON.parse(String(init.body)) as { ids?: string[]; expected_versions?: Record<string, number> };
      if (!payload.expected_versions && Array.isArray(payload.ids)) {
        const expected_versions: Record<string, number> = {};
        for (const id of payload.ids) {
          const current = await fetch(`${baseURL}/api/board/${id}`, { headers: { cookie, "X-Open-MCP-Space": "spc_default" } });
          if (current.ok) {
            const body = (await current.json()) as { note?: { version?: number } };
            if (body.note?.version) expected_versions[id] = body.note.version;
          }
        }
        init = { ...init, body: JSON.stringify({ ...payload, expected_versions }) };
      }
    }
    if (path === "/api/directory" && init?.body) {
      const payload = JSON.parse(String(init.body)) as { handle?: string; name?: string };
      const listed = await fetch(`${baseURL}/api/directory`, { headers: { cookie, "X-Open-MCP-Space": "spc_default" } });
      const body = (await listed.json()) as { members?: { handle: string; name: string; version?: number }[] };
      const found = body.members?.find((item) => item.handle === payload.handle || item.name === payload.name);
      if (found?.version) headers["If-Match"] = `"${found.version}"`;
    }
    const clean = path.split("?")[0] ?? path;
    const member = clean.match(/^\/api\/directory\/([^/]+)$/);
    if (member) {
      const listed = await fetch(`${baseURL}/api/directory`, { headers: { cookie, "X-Open-MCP-Space": "spc_default" } });
      const body = (await listed.json()) as { members?: { id: string; version?: number }[] };
      const version = body.members?.find((item) => item.id === member[1])?.version;
      if (version) headers["If-Match"] = `"${version}"`;
    }
    const group = clean.match(/^\/api\/groups\/([^/]+)/);
    if (group) {
      const listed = await fetch(`${baseURL}/api/groups`, { headers: { cookie, "X-Open-MCP-Space": "spc_default" } });
      const body = (await listed.json()) as { groups?: { id: string; version?: number }[] };
      const version = body.groups?.find((item) => item.id === group[1])?.version;
      if (version) headers["If-Match"] = `"${version}"`;
    }
    const hook = clean.match(/^\/api\/hooks\/([^/]+)$/);
    if (hook) {
      const listed = await fetch(`${baseURL}/api/hooks`, { headers: { cookie, "X-Open-MCP-Space": "spc_default" } });
      const body = (await listed.json()) as { hooks?: { id: string; version?: number }[] };
      const version = body.hooks?.find((item) => item.id === hook[1])?.version;
      if (version) headers["If-Match"] = `"${version}"`;
    }
    const label = clean.match(/^\/api\/labels\/([^/]+)$/);
    if (label) {
      const listed = await fetch(`${baseURL}/api/labels`, { headers: { cookie, "X-Open-MCP-Space": "spc_default" } });
      const body = (await listed.json()) as { labels?: { name: string; version?: number }[] };
      const version = body.labels?.find((item) => item.name === decodeURIComponent(label[1]).toLowerCase())?.version;
      if (version) headers["If-Match"] = `"${version}"`;
    }
    const project = path.match(/^\/api\/projects\/([^/]+)/);
    if (project) {
      const listed = await fetch(`${baseURL}/api/projects`, { headers: { cookie, "X-Open-MCP-Space": "spc_default" } });
      const body = (await listed.json()) as { projects?: { id: string; version?: number }[] };
      const version = body.projects?.find((item) => item.id === project[1])?.version;
      if (version) headers["If-Match"] = `"${version}"`;
    }
  }
  headers.origin = baseURL;
  const res = await fetch(`${baseURL}${path}`, {
    ...init,
    headers: {
      ...headers,
      "X-Open-MCP-Space": headers["X-Open-MCP-Space"] ?? headers["x-open-mcp-space"] ?? "spc_default",
    },
  });
  return { res, body: await res.json() };
}
