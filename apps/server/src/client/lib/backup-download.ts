/** Keep a single .json suffix. Catalog filenames already end in .json. */
export function backupDownloadName(filename: string): string {
  const trimmed = filename.trim() || "backup";
  return trimmed.toLowerCase().endsWith(".json") ? trimmed : `${trimmed}.json`;
}
