/**
 * Holds back a value that is still changing, so that only the last one is applied.
 *
 * Tests:
 *   npx vitest run test/ui/payloadField.test.ts
 */
export interface DebouncedEdit<T> {
  set(value: T): void;
  /** Applies a value that is still held back, now. */
  flush(): void;
  cancel(): void;
  isPending(): boolean;
}

export function createDebouncedEdit<T>(
  delayMs: number,
  apply: (value: T) => void,
): DebouncedEdit<T> {
  let pending: { value: T; timer: ReturnType<typeof setTimeout> } | null = null;

  function cancel(): void {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  }

  function flush(): void {
    if (!pending) return;
    const { value } = pending;
    cancel();
    apply(value);
  }

  return {
    set(value) {
      cancel();
      pending = { value, timer: setTimeout(flush, delayMs) };
    },
    flush,
    cancel,
    isPending: () => pending !== null,
  };
}
