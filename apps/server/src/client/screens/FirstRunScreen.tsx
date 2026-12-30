import { useEffect, useMemo, useRef, useState } from "react";
import { apiFetch, versionHeaders, type ApiKeyRecord, type AppConfig, type DirectoryMember } from "../api";
import { copyText } from "../lib/clipboard";
import { clientSnippet, defaultEndpointChoice, endpointForChoice, type ClientTab } from "../lib/snippets";
import type { SpaceRecord } from "../lib/space";
import { strings } from "../strings";

const STEPS = ["password", "spaces", "path", "bot", "key", "client"] as const;
type Step = (typeof STEPS)[number];

interface FirstRunState {
  status?: string;
  step?: string;
  memberId?: string | null;
  keyId?: string | null;
}

function asStep(value: string | undefined, passwordRequired: boolean): Step {
  if (value && (STEPS as readonly string[]).includes(value)) {
    if (value === "password" && !passwordRequired) return "spaces";
    return value as Step;
  }
  return passwordRequired ? "password" : "spaces";
}

export function FirstRunScreen({
  passwordRequired,
  config,
  onSkip,
  onDone,
  onPasswordSaved,
}: {
  passwordRequired: boolean;
  config: AppConfig;
  onSkip: () => void;
  onDone: () => void;
  onPasswordSaved?: () => Promise<void> | void;
}) {
  const [ready, setReady] = useState(false);
  const [step, setStep] = useState<Step>(passwordRequired ? "password" : "spaces");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [hookSaved, setHookSaved] = useState(false);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [ownerName, setOwnerName] = useState("");
  const [ownerHandle, setOwnerHandle] = useState("");
  const [ownerId, setOwnerId] = useState("");
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [spaces, setSpaces] = useState<SpaceRecord[]>([]);
  const [spaceName, setSpaceName] = useState("Default");
  const edited = useRef({ owner: false, timezone: false, space: false });
  const [spaceId, setSpaceId] = useState("spc_default");
  const [newSpaceName, setNewSpaceName] = useState("");
  const [botName, setBotName] = useState("");
  const [botHandle, setBotHandle] = useState("");
  const [botRole, setBotRole] = useState("");
  const [botWebhook, setBotWebhook] = useState("");
  const [memberId, setMemberId] = useState<string | null>(null);
  const [keyLabel, setKeyLabel] = useState("");
  const [keyId, setKeyId] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const [existingKeys, setExistingKeys] = useState<ApiKeyRecord[]>([]);
  const [copied, setCopied] = useState("");
  const [choice, setChoice] = useState<"same" | "container" | "other" | "custom">(defaultEndpointChoice);
  const [customEndpoint, setCustomEndpoint] = useState(config.mcpUrl.replace(/\/mcp$/, ""));
  const [clientTab, setClientTab] = useState<ClientTab>("cursor");
  const [testResult, setTestResult] = useState("");
  const [testOk, setTestOk] = useState<boolean | null>(null);

  const endpoint = endpointForChoice(choice, customEndpoint, config.publicUrl);
  const snippet = useMemo(
    () => clientSnippet(clientTab, config.serverName, endpoint || config.publicUrl, secret),
    [clientTab, config.serverName, config.publicUrl, endpoint, secret],
  );

  async function persist(next: Partial<FirstRunState> & { step: string }) {
    await apiFetch("/api/first-run", {
      method: "PATCH",
      body: JSON.stringify({ status: "in_progress", ...next }),
    });
  }

  async function load() {
    const [run, directory, spaceList, settings, keys] = await Promise.all([
      apiFetch<FirstRunState>("/api/first-run"),
      apiFetch<{ members: DirectoryMember[] }>("/api/directory"),
      apiFetch<{ spaces: SpaceRecord[] }>("/api/spaces"),
      apiFetch<{ settings: { timezone?: string } }>("/api/settings"),
      apiFetch<{ keys: ApiKeyRecord[] }>("/api/keys"),
    ]);
    const owner = directory.members.find((member) => member.kind === "user") ?? directory.members[0];
    if (owner) {
      setOwnerId(owner.id);
      if (!edited.current.owner) {
        setOwnerName(owner.name);
        setOwnerHandle(owner.handle);
      }
    }
    const listed = spaceList.spaces ?? [];
    setSpaces(listed);
    const current = listed.find((space) => space.id === "spc_default") ?? listed[0];
    if (current) {
      setSpaceId(current.id);
      if (!edited.current.space) setSpaceName(current.name);
    }
    if (settings.settings.timezone && !edited.current.timezone) setTimezone(settings.settings.timezone);
    setExistingKeys(keys.keys.filter((key) => key.status === "active"));
    setMemberId(run.memberId ?? null);
    setKeyId(run.keyId ?? null);
    const bot = directory.members.find((member) => member.id === run.memberId);
    if (bot) {
      setBotName(bot.name);
      setBotHandle(bot.handle);
      setBotRole(bot.role);
      setKeyLabel(bot.handle);
    } else if (keys.keys[0]) {
      setKeyLabel(keys.keys[0].label);
    }
    setStep(asStep(run.step, passwordRequired));
    setReady(true);
  }

  useEffect(() => {
    void load().catch((err) => {
      setError(err instanceof Error ? err.message : "Could not load first run.");
      setReady(true);
    });
  }, [passwordRequired]);

  async function copy(value: string, id: string) {
    const ok = await copyText(value);
    setCopied(ok ? id : "");
    if (!ok) setError(strings.copyFailed);
  }

  async function savePassword() {
    if (password.length < 12) {
      setError("Password must be at least 12 characters.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords differ.");
      return;
    }
    if (!hookSaved) {
      setError("Confirm that OPEN_MCP_HOOK_KEY is saved.");
      return;
    }
    await apiFetch("/api/auth/password", {
      method: "POST",
      body: JSON.stringify({ password, confirm, newPassword: password }),
    });
    await persist({ step: "spaces" });
    setStep("spaces");
    await onPasswordSaved?.();
  }

  async function saveSpaces() {
    if (!ownerName.trim()) {
      setError("Owner name is required.");
      return;
    }
    if (ownerId) {
      const listed = await apiFetch<{ members: DirectoryMember[] }>("/api/directory");
      const current = listed.members.find((member) => member.id === ownerId);
      await apiFetch(`/api/directory/${ownerId}`, {
        method: "PATCH",
        headers: versionHeaders(current?.version),
        body: JSON.stringify({ name: ownerName.trim(), handle: ownerHandle.trim() || undefined }),
      });
    } else {
      const created = await apiFetch<{ member: DirectoryMember }>("/api/directory/owner", {
        method: "POST",
        body: JSON.stringify({ name: ownerName.trim(), handle: ownerHandle.trim() || undefined }),
      });
      setOwnerId(created.member.id);
    }
    await apiFetch("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ timezone: timezone.trim(), timezoneConfirmed: true }),
    });
    if (spaceName.trim()) {
      await apiFetch(`/api/spaces/${spaceId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: spaceName.trim() }),
      });
    }
    await persist({ step: "path" });
    setStep("path");
  }

  async function addSpace() {
    const name = newSpaceName.trim();
    if (!name) {
      setError("Space name is required.");
      return;
    }
    const created = await apiFetch<{ space: SpaceRecord }>("/api/spaces", {
      method: "POST",
      body: JSON.stringify({ name }),
    });
    setSpaces((prev) => [...prev, created.space]);
    setNewSpaceName("");
  }

  async function choosePath(next: "bot" | "key") {
    await persist({ step: next });
    setStep(next);
  }

  async function saveBot() {
    if (!botName.trim() || !botHandle.trim()) {
      setError("Name and handle are required.");
      return;
    }
    const created = await apiFetch<{ member: DirectoryMember }>("/api/directory", {
      method: "POST",
      body: JSON.stringify({
        name: botName.trim(),
        handle: botHandle.trim(),
        kind: "bot",
        role: botRole.trim() || undefined,
        webhookUrl: botWebhook.trim() || undefined,
        upsert: false,
      }),
    });
    setMemberId(created.member.id);
    setKeyLabel(created.member.handle);
    await persist({ step: "key", memberId: created.member.id });
    setStep("key");
  }

  async function createKey() {
    const label = keyLabel.trim() || botHandle.trim() || "board";
    const created = await apiFetch<{ key: ApiKeyRecord; token: string }>("/api/keys", {
      method: "POST",
      body: JSON.stringify({ label, memberId: memberId || undefined }),
    });
    setSecret(created.token);
    setKeyId(created.key.id);
    setExistingKeys((prev) => [...prev, created.key]);
    await persist({ step: "key", memberId, keyId: created.key.id });
  }

  async function continueFromKey() {
    await persist({ step: "client", memberId, keyId });
    setStep("client");
  }

  async function testConnection() {
    setTestResult("");
    setTestOk(null);
    const data = await apiFetch<{ ok?: boolean; result?: string; text?: string }>("/api/connect/test", {
      method: "POST",
      body: JSON.stringify({
        endpoint,
        keyId: keyId || undefined,
        secret: secret || undefined,
      }),
    });
    const text = data.result || data.text || "";
    setTestResult(text);
    setTestOk(Boolean(data.ok) && /initialize succeeded|health succeeded/.test(text));
  }

  async function run(action: () => Promise<void>) {
    setError("");
    setWorking(true);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save this step.");
    } finally {
      setWorking(false);
    }
  }

  if (!ready) {
    return (
      <section className="first-run-screen">
        <h1>{strings.firstRun}</h1>
        <p className="muted">{strings.loading}</p>
      </section>
    );
  }

  const keyAlreadyCreated = Boolean(keyId) && !secret;

  return (
    <section className="first-run-screen">
      <h1>{strings.firstRun}</h1>
      <p className="muted">{strings.firstRunSteps[step]}</p>
      {error && <div className="error-banner">{error}</div>}
      {step === "password" && (
        <form className="card" onSubmit={(e) => { e.preventDefault(); void run(savePassword); }}>
          <label className="field">
            <span>New admin password</span>
            <input type="password" inputMode="text" enterKeyHint="next" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <label className="field">
            <span>Confirm admin password</span>
            <input type="password" inputMode="text" enterKeyHint="done" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </label>
          <label className="check-row">
            <input type="checkbox" checked={hookSaved} onChange={(e) => setHookSaved(e.target.checked)} />
            {strings.hookKeyConfirm}
          </label>
          <button type="submit" className="first-run-continue" disabled={working}>{working ? strings.working : strings.continue}</button>
        </form>
      )}
      {step === "spaces" && (
        <form className="card" onSubmit={(e) => { e.preventDefault(); void run(saveSpaces); }}>
          <label className="field">
            <span>{strings.ownerName}</span>
            <input type="text" inputMode="text" enterKeyHint="next" autoCapitalize="words" autoCorrect="on" spellCheck={true} autoComplete="name" value={ownerName} onChange={(e) => { edited.current.owner = true; setOwnerName(e.target.value); }} />
          </label>
          <label className="field">
            <span>{strings.ownerHandle}</span>
            <input type="text" inputMode="text" enterKeyHint="next" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="username" value={ownerHandle} onChange={(e) => { edited.current.owner = true; setOwnerHandle(e.target.value); }} />
          </label>
          <label className="field">
            <span>{strings.timezone}</span>
            <input type="text" inputMode="text" enterKeyHint="next" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" value={timezone} onChange={(e) => { edited.current.timezone = true; setTimezone(e.target.value); }} />
          </label>
          <label className="field">
            <span>{strings.spaceName}</span>
            <input type="text" inputMode="text" enterKeyHint="next" autoCapitalize="words" autoCorrect="on" spellCheck={true} placeholder="Personal" value={spaceName} onChange={(e) => { edited.current.space = true; setSpaceName(e.target.value); }} />
          </label>
          {spaces.length > 0 && (
            <ul className="plain-list">
              {spaces.map((space) => <li key={space.id}>{space.name} <span className="muted">{space.slug}</span></li>)}
            </ul>
          )}
          <label className="field">
            <span>{strings.addSpace}</span>
            <input type="text" inputMode="text" enterKeyHint="done" autoCapitalize="words" autoCorrect="on" spellCheck={true} placeholder="Work" value={newSpaceName} onChange={(e) => setNewSpaceName(e.target.value)} />
          </label>
          <button type="button" className="secondary" disabled={working} onClick={() => void run(addSpace)}>{strings.addSpace}</button>
          <button type="submit" className="first-run-continue" disabled={working}>{working ? strings.working : strings.continue}</button>
        </form>
      )}
      {step === "path" && (
        <div className="card first-run-actions">
          <button type="button" disabled={working} onClick={() => void run(() => choosePath("bot"))}>{strings.addBotAndConnect}</button>
          <button type="button" className="secondary" disabled={working} onClick={() => void run(() => choosePath("key"))}>{strings.alreadyHaveClient}</button>
        </div>
      )}
      {step === "bot" && (
        <form className="card" onSubmit={(e) => { e.preventDefault(); void run(saveBot); }}>
          <label className="field"><span>Name</span><input type="text" inputMode="text" enterKeyHint="next" autoCapitalize="words" autoComplete="name" value={botName} onChange={(e) => setBotName(e.target.value)} /></label>
          <label className="field"><span>Handle</span><input type="text" inputMode="text" enterKeyHint="next" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="username" value={botHandle} onChange={(e) => setBotHandle(e.target.value)} /></label>
          <label className="field"><span>Role</span><input type="text" inputMode="text" enterKeyHint="next" autoCapitalize="words" autoComplete="organization-title" value={botRole} onChange={(e) => setBotRole(e.target.value)} /></label>
          <label className="field"><span>Webhook URL</span><input type="url" inputMode="url" enterKeyHint="done" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="url" value={botWebhook} onChange={(e) => setBotWebhook(e.target.value)} /></label>
          <button type="submit" className="first-run-continue" disabled={working}>{working ? strings.working : strings.continue}</button>
        </form>
      )}
      {step === "key" && (
        <div className="card">
          {existingKeys.length > 0 && !secret && (
            <p className="muted">{strings.setupKeyShownOnce} {existingKeys.map((key) => key.label).join(", ")}</p>
          )}
          {keyAlreadyCreated && <p>{strings.keyExistsResume}</p>}
          {!secret && (
            <label className="field">
              <span>{strings.keyLabel}</span>
              <input type="text" inputMode="text" enterKeyHint="next" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" value={keyLabel} onChange={(e) => setKeyLabel(e.target.value)} />
            </label>
          )}
          <p>{strings.keyShownOnce}</p>
          {secret && (
            <>
              <pre className="code-block" data-first-run-secret>{secret}</pre>
              <button type="button" className="secondary" onClick={() => void copy(secret, "secret")}>{copied === "secret" ? strings.copied : strings.copy}</button>
            </>
          )}
          {!secret && (
            <button type="button" disabled={working} onClick={() => void run(createKey)}>
              {working ? strings.working : keyAlreadyCreated ? strings.createAnotherKey : strings.createKeyNow}
            </button>
          )}
          {(secret || keyAlreadyCreated) && (
            <button type="button" className="first-run-continue" disabled={working} onClick={() => void run(continueFromKey)}>
              {working ? strings.working : strings.continue}
            </button>
          )}
        </div>
      )}
      {step === "client" && (
        <div className="card">
          <p>Copy the snippet into the client, then test the connection.</p>
          <div className="sub-tabs">
            {([
              ["same", strings.sameMachine],
              ["container", strings.container],
              ["other", strings.otherDevices],
              ["custom", strings.customEndpoint],
            ] as const).map(([id, label]) => (
              <button key={id} type="button" className={choice === id ? "active" : "secondary"} onClick={() => setChoice(id)}>{label}</button>
            ))}
          </div>
          {choice === "other" && !config.publicUrl && <p className="muted">{strings.publicUrlNeeded}</p>}
          {choice === "custom" && (
            <label className="field">
              <span>{strings.customEndpoint}</span>
              <input type="url" inputMode="url" value={customEndpoint} onChange={(e) => setCustomEndpoint(e.target.value)} />
            </label>
          )}
          <p className="muted">{endpoint}/mcp</p>
          <div className="sub-tabs">
            {([
              ["rakazo", "Rakazo"],
              ["claude", "Claude Desktop"],
              ["cursor", "Cursor"],
              ["http", "HTTP"],
            ] as const).map(([id, label]) => (
              <button key={id} type="button" className={clientTab === id ? "active" : "secondary"} onClick={() => setClientTab(id)}>{label}</button>
            ))}
          </div>
          <pre className="code-block" data-first-run-snippet><code>{snippet}</code></pre>
          <button type="button" className="secondary" onClick={() => void copy(snippet, "snippet")}>{copied === "snippet" ? strings.copied : strings.copySnippet}</button>
          <button type="button" disabled={working || (choice === "other" && !config.publicUrl)} onClick={() => void run(testConnection)}>
            {working ? strings.working : strings.testConnection}
          </button>
          {testResult && (
            <p data-first-run-test>
              {testOk ? strings.connectionPassed : strings.connectionFailed}: {testResult}
            </p>
          )}
          <button type="button" className="first-run-continue" disabled={working} onClick={() => void run(async () => { setSecret(""); onDone(); })}>
            {strings.done}
          </button>
        </div>
      )}
      {step !== "password" && (
        <button type="button" className="secondary" disabled={working} onClick={onSkip}>{strings.skip}</button>
      )}
    </section>
  );
}
