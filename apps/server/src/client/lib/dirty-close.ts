export function confirmDiscardUnsaved(dirty: boolean): boolean {
  if (!dirty) return true;
  return window.confirm("Discard unsaved changes?");
}
