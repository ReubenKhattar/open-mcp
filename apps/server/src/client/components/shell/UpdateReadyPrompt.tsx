import { useEffect, useState } from "react";
import { strings } from "../../strings";

export function UpdateReadyPrompt() {
  const [worker, setWorker] = useState<ServiceWorker | null>(null);

  useEffect(() => {
    const onReady = (event: Event) => {
      const detail = (event as CustomEvent<ServiceWorker>).detail;
      if (detail) setWorker(detail);
    };
    window.addEventListener("board-update-ready", onReady);
    return () => window.removeEventListener("board-update-ready", onReady);
  }, []);

  if (!worker) return null;

  return (
    <div className="update-ready-banner" role="status">
      <span>{strings.updateReady}</span>
      <button
        type="button"
        onClick={() => {
          const reload = () => window.location.reload();
          navigator.serviceWorker?.addEventListener("controllerchange", reload, { once: true });
          worker.postMessage("SKIP_WAITING");
          window.setTimeout(reload, 1500);
        }}
      >
        {strings.reload}
      </button>
    </div>
  );
}
