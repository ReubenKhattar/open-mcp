import { ApiError, apiFetch } from "../api";

export async function optionalFetch<T>(path: string, init?: RequestInit): Promise<T | null> {
  try {
    return await apiFetch<T>(path, init);
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.status === 501)) return null;
    throw err;
  }
}

const CODE_MESSAGES: Record<string, string> = {
  not_found: "Not found.",
  version_conflict: "This record changed while you were editing.",
  version_required: "Reload this record and try again.",
  invalid_if_match: "Reload this record and try again.",
  confirm_required: "Confirm this action.",
  host_scheme_conflict: "That host change would lock you out.",
  host_not_allowed: "Host not allowed.",
  import_failed: "Import failed.",
  import_id_exists: "A record with that id already exists.",
  import_member_not_found: "Not found.",
  record_exists: "A record with that id already exists.",
  restore_confirm_required: "Confirm the restore.",
  restore_keys_confirm_required: "Choose how restored keys should be handled.",
  backup_not_found: "Backup not found.",
  backup_malformed: "That backup file cannot be read.",
  backup_decrypt_failed: "That backup file cannot be read.",
  backup_unsupported_version: "That backup file cannot be read.",
  reset_failed: "Reset failed.",
  backup_failed: "Backup failed.",
  upload_failed: "Upload failed.",
  restore_failed: "Restore failed.",
  restore_conflict: "This restore was already confirmed.",
  audit_failed: "Failed to load audit log.",
  first_run_failed: "Could not update first run.",
  host_register_failed: "Could not register host.",
  public_url_failed: "Could not save Public URL.",
  request_failed: "Request failed.",
  actor_override_forbidden: "This key cannot act as another member.",
  space_required: "Space required.",
  admin_required: "This action requires admin.",
};

export function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    if (err.status === 429) {
      return err.retryAfter ? `Too many attempts. Retry after ${err.retryAfter} seconds.` : "Too many attempts. Try again later.";
    }
    if (err.code && CODE_MESSAGES[err.code]) return CODE_MESSAGES[err.code];
    return fallback;
  }
  return fallback;
}
