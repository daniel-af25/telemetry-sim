/**
 * Issue #42: an empty payload field is not 0 kg, and the last of several quick edits counts
 * (`src/ui/payloadField.ts`, `src/ui/debouncedEdit.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDebouncedEdit } from '../../src/ui/debouncedEdit.ts';
import { bindPayloadField, parsePayloadKg } from '../../src/ui/payloadField.ts';

class FakeInput extends EventTarget {
  value = '75';
  type(text: string): void {
    this.value = text;
    this.dispatchEvent(new Event('input'));
  }
  blur(): void {
    this.dispatchEvent(new Event('blur'));
  }
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup() {
  const input = new FakeInput();
  const onChange = vi.fn();
  const field = bindPayloadField(input as unknown as HTMLInputElement, onChange);
  return { input, onChange, field };
}

describe('payload field', () => {
  it('an empty field is unknown, and 0 is 0 kg', () => {
    expect(parsePayloadKg('')).toBeNull();
    expect(parsePayloadKg('  ')).toBeNull();
    expect(parsePayloadKg('0')).toBe(0);
    expect(parsePayloadKg('900')).toBe(600);
  });

  it('refuses a negative payload like an empty field', () => {
    expect(parsePayloadKg('-5')).toBeNull();
    const { input, onChange } = setup();
    input.type('-5');
    input.blur();
    expect(input.value).toBe('75');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('ignores an empty field and restores the payload on blur', () => {
    const { input, onChange } = setup();
    input.type('');
    vi.runAllTimers();
    expect(input.value).toBe('');
    input.blur();
    expect(input.value).toBe('75');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('clearing the field drops a digit that was not applied yet', () => {
    const { input, onChange } = setup();
    input.type('1');
    input.type('');
    vi.runAllTimers();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('applies only the last value, and at once when the field loses focus', () => {
    const { input, onChange } = setup();
    input.type('1');
    input.type('12');
    input.type('120');
    input.blur();
    vi.runAllTimers();
    expect(onChange.mock.calls).toEqual([[120]]);
    input.type('');
    input.blur();
    expect(input.value).toBe('120');
  });

  it('a result that arrives meanwhile does not disturb the typing', () => {
    const { input, field } = setup();
    input.type('');
    field.show(140);
    expect(input.value).toBe('');
    input.blur();
    expect(input.value).toBe('140');
    field.show(80);
    expect(input.value).toBe('80');
  });
});

describe('debounced edit', () => {
  it('a cancelled value never overrides a later choice', () => {
    const apply = vi.fn();
    const edit = createDebouncedEdit<number>(150, apply);
    edit.set(0.6);
    expect(edit.isPending()).toBe(true);
    edit.cancel();
    vi.runAllTimers();
    expect(apply).not.toHaveBeenCalled();
    edit.set(0.7);
    edit.flush();
    vi.runAllTimers();
    expect(apply.mock.calls).toEqual([[0.7]]);
    expect(edit.isPending()).toBe(false);
  });
});
