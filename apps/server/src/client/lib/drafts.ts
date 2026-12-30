const PREFIX = "open-mcp-draft:";

export function draftKey(spaceId: string, recordId: string): string {
  return `${PREFIX}${spaceId}:${recordId}`;
}

export function readDraft(spaceId: string, recordId: string): string | null {
  try {
    return localStorage.getItem(draftKey(spaceId, recordId));
  } catch {
    return null;
  }
}

export function writeDraft(spaceId: string, recordId: string, value: string): void {
  try {
    localStorage.setItem(draftKey(spaceId, recordId), value);
  } catch {
    // Ignore storage access issues.
  }
}

export function clearDraftsForSpace(spaceId: string): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(`${PREFIX}${spaceId}:`)) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // Ignore storage access issues.
  }
}

export function clearSessionDrafts(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // Ignore storage access issues.
  }
}
