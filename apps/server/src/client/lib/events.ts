import { SPACE_HEADER } from "./space";

export interface LiveEvent {
  type: string;
  recordId?: string;
  spaceId?: string;
  spaceSlug?: string;
  at?: string;
}

export function openEventStream(options: {
  spaceId: string;
  onEvent: (event: LiveEvent) => void;
  onOpen: () => void;
  onClose: () => void;
}): () => void {
  const abort = new AbortController();
  let closed = false;
  let retry = 1000;
  let timer: number | undefined;

  const connect = async () => {
    if (closed) return;
    try {
      const res = await fetch("/api/events", {
        method: "GET",
        credentials: "same-origin",
        headers: {
          Accept: "text/event-stream",
          [SPACE_HEADER]: options.spaceId,
        },
        signal: abort.signal,
      });
      if (!res.ok || !res.body) {
        throw new Error(`events ${res.status}`);
      }
      options.onOpen();
      retry = 1000;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (!closed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() ?? "";
        for (const chunk of chunks) {
          const lines = chunk.split("\n");
          let type = "message";
          let data = "";
          for (const line of lines) {
            if (line.startsWith("event:")) type = line.slice(6).trim();
            if (line.startsWith("data:")) data += line.slice(5).trim();
          }
          if (!data) continue;
          try {
            const parsed = JSON.parse(data) as LiveEvent;
            options.onEvent({ ...parsed, type: parsed.type || type });
          } catch {
            options.onEvent({ type });
          }
        }
      }
      if (!closed) throw new Error("stream ended");
    } catch {
      if (closed || abort.signal.aborted) return;
      options.onClose();
      timer = window.setTimeout(() => {
        void connect();
      }, retry);
      retry = Math.min(retry * 2, 15000);
    }
  };

  void connect();
  return () => {
    closed = true;
    abort.abort();
    if (timer) window.clearTimeout(timer);
    options.onClose();
  };
}
