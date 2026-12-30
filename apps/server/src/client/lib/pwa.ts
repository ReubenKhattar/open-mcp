export function registerBoardWorker(onWaiting: (worker: ServiceWorker) => void): void {
  if (!("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").then((reg) => {
      if (reg.waiting) onWaiting(reg.waiting);
      reg.addEventListener("updatefound", () => {
        const worker = reg.installing;
        worker?.addEventListener("statechange", () => {
          if (worker.state === "installed" && navigator.serviceWorker.controller) onWaiting(worker);
        });
      });
    }).catch(() => undefined);
  });
}
