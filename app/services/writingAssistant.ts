export interface WritingAssistantEvent {
  stage?: string;
  delta?: string;
  error?: string;
  model?: string;
  draft?: Record<string, unknown>;
}

/** Same configured writing assistant and draft protocol for Create and Compare. */
export async function streamWritingAssistant(
  payload: string,
  signal: AbortSignal,
  onEvent?: (event: WritingAssistantEvent) => void,
): Promise<Record<string, unknown> | null> {
  const live = await fetch('/v1/assistant/write/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
    signal,
  });
  signal.throwIfAborted();
  if (!live.ok || !live.body) {
    const refused = await live.json().catch(() => null);
    throw new Error(refused?.error || String(live.status));
  }
  const reader = live.body.getReader();
  const decoder = new TextDecoder();
  let carry = '';
  let draft: Record<string, unknown> | null = null;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return draft;
      carry += decoder.decode(value, { stream: true });
      let split = carry.indexOf('\n\n');
      while (split !== -1) {
        const frame = carry.slice(0, split).trim();
        carry = carry.slice(split + 2);
        split = carry.indexOf('\n\n');
        if (!frame.startsWith('data:')) continue;
        let event: WritingAssistantEvent;
        try {
          event = JSON.parse(frame.slice(5).trim());
        } catch {
          continue;
        }
        if (event.error) throw new Error(event.error);
        if (event.draft) draft = event.draft;
        onEvent?.(event);
      }
    }
  } finally {
    reader.releaseLock();
  }
}
