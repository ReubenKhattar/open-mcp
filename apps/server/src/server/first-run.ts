import type { DbClient } from "@open-mcp/core";

export interface FirstRunState {
  status: "in_progress" | "done" | "skipped";
  step: string;
  memberId: string | null;
  keyId: string | null;
  updatedAt: string;
  installKind: "fresh" | "upgrade";
  install_kind: "fresh" | "upgrade";
}

async function readSetting(db: DbClient, key: string): Promise<string | null> {
  const res = await db.query<{ value: string }>("select value from board_settings where key = $1", [key]);
  return res.rows[0]?.value ?? null;
}

async function writeSetting(db: DbClient, key: string, value: string): Promise<void> {
  await db.query(
    `insert into board_settings (key, value, updated_at) values ($1, $2, now())
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [key, value],
  );
}

function parseFirstRun(raw: string | null, installKind: "fresh" | "upgrade"): FirstRunState {
  const fallbackStatus = installKind === "fresh" ? "in_progress" : "done";
  let parsed: Partial<FirstRunState> = {};
  if (raw) {
    try {
      parsed = JSON.parse(raw) as Partial<FirstRunState>;
    } catch {
      parsed = {};
    }
  }
  const status = parsed.status === "in_progress" || parsed.status === "done" || parsed.status === "skipped"
    ? parsed.status
    : fallbackStatus;
  return {
    status,
    step: typeof parsed.step === "string" && parsed.step ? parsed.step : status === "in_progress" ? "password" : "done",
    memberId: typeof parsed.memberId === "string" ? parsed.memberId : null,
    keyId: typeof parsed.keyId === "string" ? parsed.keyId : null,
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    installKind,
    install_kind: installKind,
  };
}

export async function ensureFirstRunState(
  db: DbClient,
  options: { hadBoardData: boolean; passwordConfigured: boolean },
): Promise<FirstRunState> {
  const storedKind = await readSetting(db, "install_kind");
  let installKind: "fresh" | "upgrade";
  if (storedKind === "fresh" || storedKind === "upgrade") {
    installKind = storedKind;
  } else if (!options.hadBoardData) {
    installKind = "fresh";
    await writeSetting(db, "install_kind", installKind);
  } else {
    // A password-protected server that already has Board rows is an upgrade.
    // An empty insecure install is fresh and must open the wizard.
    installKind = options.hadBoardData || options.passwordConfigured ? "upgrade" : "fresh";
    await writeSetting(db, "install_kind", installKind);
  }

  const storedRun = await readSetting(db, "first_run");
  if (!storedRun) {
    const initial = parseFirstRun(null, installKind);
    if (installKind === "upgrade") initial.status = "done";
    await writeSetting(db, "first_run", JSON.stringify({
      status: initial.status,
      step: initial.step,
      memberId: initial.memberId,
      keyId: initial.keyId,
      updatedAt: initial.updatedAt,
    }));
    return initial;
  }
  return parseFirstRun(storedRun, installKind);
}

export async function resetFirstRunState(db: DbClient): Promise<FirstRunState> {
  const current = await readFirstRunState(db);
  const next = {
    status: "in_progress" as const,
    step: "password",
    memberId: null,
    keyId: null,
    updatedAt: new Date().toISOString(),
  };
  await writeSetting(db, "first_run", JSON.stringify(next));
  return { ...next, installKind: current.installKind, install_kind: current.installKind };
}

export function resetFirstRunRequested(env: NodeJS.ProcessEnv = process.env): boolean {
  return ["1", "true", "yes", "on"].includes(String(env.OPEN_MCP_RESET_FIRST_RUN ?? "").trim().toLowerCase());
}

export async function readFirstRunState(db: DbClient): Promise<FirstRunState> {
  const storedKind = await readSetting(db, "install_kind");
  const installKind = storedKind === "fresh" ? "fresh" : "upgrade";
  return parseFirstRun(await readSetting(db, "first_run"), installKind);
}

export async function updateFirstRunState(
  db: DbClient,
  patch: Partial<Pick<FirstRunState, "status" | "step" | "memberId" | "keyId">>,
): Promise<FirstRunState> {
  const current = await readFirstRunState(db);
  const finished = current.status === "skipped" || current.status === "done";
  const restarting = patch.status === "in_progress" && patch.step === "restart";
  const resuming = patch.status === "in_progress" && patch.step === "resume";
  if (finished && !restarting && !resuming) {
    return current;
  }
  const resumedStep = current.step && current.step !== "done" && current.step !== "restart" && current.step !== "resume"
    ? current.step
    : "password";
  const next = {
    status: patch.status ?? current.status,
    step: restarting ? "password" : resuming ? resumedStep : (patch.step ?? current.step),
    memberId: restarting ? null : (patch.memberId === undefined ? current.memberId : patch.memberId),
    keyId: restarting ? null : (patch.keyId === undefined ? current.keyId : patch.keyId),
    updatedAt: new Date().toISOString(),
  };
  await writeSetting(db, "first_run", JSON.stringify(next));
  return { ...next, installKind: current.installKind, install_kind: current.installKind };
}
