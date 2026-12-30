import type { ChangeEvent, ChangeTopic } from "@open-mcp/tools-notes";

type Listener = (event: ChangeEvent) => void;

export class ChangeBus {
  private readonly listeners = new Set<Listener>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(type: ChangeTopic, recordId: string | undefined, spaceId: string, spaceSlug = ""): void {
    if (!spaceId.trim()) return;
    const event: ChangeEvent = {
      type,
      ...(recordId ? { recordId } : {}),
      spaceId,
      spaceSlug,
      at: new Date().toISOString(),
    };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Never fail a mutation because a live subscriber threw.
      }
    }
  }

  get size(): number {
    return this.listeners.size;
  }
}
