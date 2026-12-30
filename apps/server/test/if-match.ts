import type { OpenMcpAppInstance } from "../src/server/app.js";
import { adminHeaders } from "./admin-auth.js";

function headerMap(init?: RequestInit): Record<string, string> {
  const raw = init?.headers;
  if (!raw) return {};
  if (raw instanceof Headers) return Object.fromEntries(raw.entries());
  if (Array.isArray(raw)) return Object.fromEntries(raw);
  return { ...(raw as Record<string, string>) };
}

async function currentVersion(instance: OpenMcpAppInstance, path: string): Promise<number | null> {
  path = path.split("?")[0] ?? path;
  const board = path.match(/^\/api\/board\/([^/]+)/);
  if (board && board[1] !== "bulk" && board[1] !== "export" && board[1] !== "import" && board[1] !== "sweep-overdue") {
    const note = await instance.notesStore.getNoteById(board[1]);
    return note?.version ?? null;
  }
  const member = path.match(/^\/api\/directory\/([^/]+)$/);
  if (member) {
    const found = await instance.notesStore.findMember(member[1]);
    return found?.version ?? null;
  }
  const group = path.match(/^\/api\/groups\/([^/]+)/);
  if (group) {
    const groups = await instance.notesStore.listGroups();
    return groups.find((item) => item.id === group[1] || item.slug === group[1])?.version ?? null;
  }
  const hook = path.match(/^\/api\/hooks\/([^/]+)$/);
  if (hook) {
    const hooks = await instance.notesStore.listHooks();
    return hooks.find((item) => item.id === hook[1])?.version ?? null;
  }
  const project = path.match(/^\/api\/projects\/([^/]+)/);
  if (project) {
    const projects = await instance.notesStore.listProjects(true);
    return projects.find((item) => item.id === project[1] || item.slug === project[1])?.version ?? null;
  }
  const label = path.match(/^\/api\/labels\/([^/]+)$/);
  if (label) {
    const labels = await instance.notesStore.listLabels();
    return labels.find((item) => item.name === decodeURIComponent(label[1]).toLowerCase())?.version ?? null;
  }
  return null;
}

export async function adminRequest(
  instance: OpenMcpAppInstance,
  path: string,
  init?: RequestInit & { skipVersion?: boolean },
) {
  const headers = { ...adminHeaders(), ...headerMap(init) };
  const method = (init?.method ?? "GET").toUpperCase();
  if (!init?.skipVersion && method !== "GET" && method !== "HEAD" && !headers["If-Match"] && !headers["if-match"]) {
    if (path === "/api/board/bulk" && init?.body) {
      const body = JSON.parse(String(init.body)) as { ids?: string[]; expected_versions?: Record<string, number> };
      if (!body.expected_versions && Array.isArray(body.ids)) {
        const expected_versions: Record<string, number> = {};
        for (const id of body.ids) {
          const note = await instance.notesStore.getNoteById(id);
          if (note) expected_versions[id] = note.version;
        }
        init = { ...init, body: JSON.stringify({ ...body, expected_versions }) };
      }
    } else {
      const version = await currentVersion(instance, path);
      if (version) headers["If-Match"] = `"${version}"`;
      if (path === "/api/directory" && init?.body) {
        const body = JSON.parse(String(init.body)) as { handle?: string; name?: string };
        const found = await instance.notesStore.findMember(String(body.handle || body.name || ""));
        if (found) headers["If-Match"] = `"${found.version}"`;
      }
      if (path === "/api/hooks" && init?.body) {
        const body = JSON.parse(String(init.body)) as { id?: string };
        if (body.id) {
          const hooks = await instance.notesStore.listHooks();
          const hook = hooks.find((item) => item.id === body.id);
          if (hook) headers["If-Match"] = `"${hook.version}"`;
        }
      }
    }
  }
  const res = await instance.app.request(`http://127.0.0.1:3000${path}`, { ...init, headers });
  return { res, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}
