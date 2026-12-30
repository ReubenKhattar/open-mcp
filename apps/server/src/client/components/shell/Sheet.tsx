import { useEffect, useRef, type ReactNode } from "react";
import { confirmDiscardUnsaved } from "../../lib/dirty-close";

export function Sheet({
  title,
  dirty,
  onClose,
  children,
  actions,
}: {
  title: string;
  dirty?: boolean;
  onClose: () => void;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const startY = useRef<number | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previouslyFocused.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus();
    return () => previouslyFocused.current?.focus();
  }, []);

  useEffect(() => {
    const viewport = window.visualViewport;
    const apply = () => {
      if (!panelRef.current || !viewport) return;
      panelRef.current.style.height = `${viewport.height}px`;
    };
    apply();
    viewport?.addEventListener("resize", apply);
    viewport?.addEventListener("scroll", apply);
    return () => {
      viewport?.removeEventListener("resize", apply);
      viewport?.removeEventListener("scroll", apply);
    };
  }, []);

  function requestClose() {
    if (!confirmDiscardUnsaved(Boolean(dirty))) return;
    onClose();
  }

  return (
    <div className="sheet-root" role="presentation">
      <button type="button" className="sheet-backdrop" aria-label="Close" onClick={requestClose} />
      <div
        ref={panelRef}
        className="sheet-panel"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onTouchStart={(event) => {
          startY.current = event.touches[0]?.clientY ?? null;
        }}
        onTouchEnd={(event) => {
          const start = startY.current;
          const end = event.changedTouches[0]?.clientY;
          startY.current = null;
          if (start != null && end != null && end - start > 80) requestClose();
        }}
      >
        <div className="sheet-grabber" aria-hidden="true" />
        <header className="sheet-header">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={requestClose} aria-label="Close">
            Close
          </button>
        </header>
        <div className="sheet-body">{children}</div>
        {actions && <div className="sheet-actions">{actions}</div>}
      </div>
    </div>
  );
}
