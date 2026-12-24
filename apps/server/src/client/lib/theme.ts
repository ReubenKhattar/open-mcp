export type ThemePreference = "light" | "dark" | "system";

export const THEME_KEY = "open-mcp-theme";

export function readThemePreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === "light" || stored === "dark" || stored === "system") return stored;
  } catch {
    // Ignore storage access issues.
  }
  return "system";
}

export function resolveDark(preference: ThemePreference): boolean {
  if (preference === "dark") return true;
  if (preference === "light") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function applyTheme(preference: ThemePreference): void {
  const dark = resolveDark(preference);
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.dataset.theme = preference;
  try {
    localStorage.setItem(THEME_KEY, preference);
  } catch {
    // Ignore storage access issues.
  }
}
