import { useEffect, useRef } from "react";

export function parseAuditRows<T>(data: { audit?: T[]; rows?: T[]; items?: T[] } | null | undefined): T[] {
  if (!data) return [];
  return data.audit ?? data.rows ?? data.items ?? [];
}

export function enqueuePage(queue: { current: Promise<void> }, task: () => Promise<void>) {
  const run = queue.current.then(task, task);
  queue.current = run.then(() => undefined, () => undefined);
  return run;
}

export function useInfiniteScroll(enabled: boolean, onLoadMore: () => void, disabled = false) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!enabled || disabled) return;
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onLoadMore();
    }, { rootMargin: "120px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, disabled, onLoadMore]);
  return ref;
}
