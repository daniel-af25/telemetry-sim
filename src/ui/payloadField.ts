/**
 * The payload field. An empty field is ignored while typing and shows the payload in use again
 * when it loses focus.
 *
 * Tests:
 *   npx vitest run test/ui/payloadField.test.ts
 */
import { createDebouncedEdit } from './debouncedEdit.ts';

export const MAX_PAYLOAD_KG = 600;
const TYPING_DELAY_MS = 180;

export interface PayloadField {
  /** Shows the payload of the CSV, without disturbing what the user is typing. */
  show(payloadKg: number): void;
  flush(): void;
  dispose(): void;
}

/** `null` for an empty, invalid or negative field, which is not the same as 0 kg. */
export function parsePayloadKg(text: string): number | null {
  if (text.trim() === '') return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 ? Math.min(MAX_PAYLOAD_KG, value) : null;
}

export function bindPayloadField(
  input: Pick<HTMLInputElement, 'value' | 'addEventListener'>,
  onChange: (payloadKg: number) => void,
): PayloadField {
  let payloadInUse = parsePayloadKg(input.value) ?? 0;
  /** The user emptied the field and has not left it yet. */
  let emptied = false;
  const edit = createDebouncedEdit<number>(TYPING_DELAY_MS, (payloadKg) => {
    payloadInUse = payloadKg;
    onChange(payloadKg);
  });

  input.addEventListener('input', () => {
    const payloadKg = parsePayloadKg(input.value);
    emptied = payloadKg === null;
    if (payloadKg === null) edit.cancel();
    else edit.set(payloadKg);
  });
  input.addEventListener('blur', () => {
    emptied = false;
    edit.flush();
    input.value = String(payloadInUse);
  });

  return {
    show(payloadKg) {
      payloadInUse = Math.round(payloadKg);
      if (!edit.isPending() && !emptied) input.value = String(payloadInUse);
    },
    flush: edit.flush,
    dispose: edit.cancel,
  };
}
