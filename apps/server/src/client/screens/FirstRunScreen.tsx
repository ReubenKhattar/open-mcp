import { useState } from "react";
import { apiFetch } from "../api";
import { strings } from "../strings";

const STEPS = ["password", "spaces", "path", "bot", "key", "client"] as const;
type Step = (typeof STEPS)[number];

export function FirstRunScreen({
  passwordRequired,
  onSkip,
  onDone,
}: {
  passwordRequired: boolean;
  onSkip: () => void;
  onDone: () => void;
}) {
  const [step, setStep] = useState<Step>(passwordRequired ? "password" : "spaces");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [hookSaved, setHookSaved] = useState(false);
  const [error, setError] = useState("");
  const [path, setPath] = useState<"bot" | "key" | "">("");

  async function next() {
    setError("");
    if (step === "password") {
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
      try {
        await apiFetch("/api/auth/password", {
          method: "POST",
          body: JSON.stringify({ password, confirm, newPassword: password }),
        });
        await apiFetch("/api/first-run", {
          method: "PATCH",
          body: JSON.stringify({ status: "in_progress", step: "spaces" }),
        });
        setStep("spaces");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not save the admin password.");
      }
      return;
    }
    if (step === "spaces") {
      setStep("path");
      return;
    }
    if (step === "path") {
      setStep(path === "key" ? "key" : "bot");
      return;
    }
    if (step === "bot") {
      setStep("key");
      return;
    }
    if (step === "key") {
      setStep("client");
      return;
    }
    onDone();
  }

  return (
    <section className="first-run-screen">
      <h1>{strings.firstRun}</h1>
      <p className="muted">{strings.firstRunSteps[step]}</p>
      {error && <div className="error-banner">{error}</div>}
      {step === "password" && (
        <form className="card" onSubmit={(e) => { e.preventDefault(); void next(); }}>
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
          <button type="submit" className="first-run-continue">Continue</button>
        </form>
      )}
      {step === "spaces" && (
        <div className="card">
          <label className="field">
            <span>Owner name</span>
            <input type="text" inputMode="text" enterKeyHint="next" autoCapitalize="words" autoCorrect="on" spellCheck={true} autoComplete="name" />
          </label>
          <label className="field">
            <span>Timezone</span>
            <input type="text" defaultValue={Intl.DateTimeFormat().resolvedOptions().timeZone} />
          </label>
          <label className="field">
            <span>Space name</span>
            <input type="text" placeholder="Personal" />
          </label>
          <button type="button" className="secondary">{strings.addSpace}</button>
          <button type="button" onClick={next}>Continue</button>
        </div>
      )}
      {step === "path" && (
        <div className="card">
          <button type="button" onClick={() => { setPath("bot"); setStep("bot"); }}>{strings.addBotAndConnect}</button>
          <button type="button" className="secondary" onClick={() => { setPath("key"); setStep("key"); }}>{strings.alreadyHaveClient}</button>
        </div>
      )}
      {step === "bot" && (
        <div className="card">
          <label className="field"><span>Name</span><input type="text" inputMode="text" enterKeyHint="next" autoCapitalize="words" autoComplete="name" /></label>
          <label className="field"><span>Handle</span><input type="text" inputMode="text" enterKeyHint="next" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="username" /></label>
          <label className="field"><span>Role</span><input type="text" inputMode="text" enterKeyHint="next" autoCapitalize="words" autoComplete="organization-title" /></label>
          <label className="field"><span>Webhook URL</span><input type="url" inputMode="url" enterKeyHint="next" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="url" /></label>
          <button type="button" onClick={next}>Continue</button>
        </div>
      )}
      {step === "key" && (
        <div className="card">
          <label className="field"><span>Key label</span><input type="text" inputMode="text" enterKeyHint="next" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" /></label>
          <p>{strings.keyShownOnce}</p>
          <button type="button" onClick={next}>Continue</button>
        </div>
      )}
      {step === "client" && (
        <div className="card">
          <p>Copy the snippet into the client, then test the connection.</p>
          <button type="button" onClick={next}>Done</button>
        </div>
      )}
      {step !== "password" && (
        <button type="button" className="secondary" onClick={onSkip}>{strings.skip}</button>
      )}
    </section>
  );
}
