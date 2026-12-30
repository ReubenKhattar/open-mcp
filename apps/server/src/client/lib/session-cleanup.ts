import { clearDraftsForSpace, clearSessionDrafts } from "./drafts";

export async function clearClientSession(options: { spaceId?: string; dropDrafts?: boolean } = {}): Promise<void> {
  if (options.dropDrafts) {
    if (options.spaceId) clearDraftsForSpace(options.spaceId);
    else clearSessionDrafts();
  }
  if ("serviceWorker" in navigator) {
    const regs = await navigator.serviceWorker.getRegistrations();
    for (const reg of regs) {
      const sub = await reg.pushManager.getSubscription();
      if (sub) await sub.unsubscribe().catch(() => undefined);
    }
  }
}

export async function clearPushSubscriptionsForSpace(_spaceId: string): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  const regs = await navigator.serviceWorker.getRegistrations();
  for (const reg of regs) {
    const sub = await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe().catch(() => undefined);
  }
}
