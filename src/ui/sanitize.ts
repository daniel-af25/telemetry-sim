/**
 * HTML sanitization utility for XSS protection on strings coming from CSV,
 * vehicle catalog, or session metadata (`# key=value`).
 *
 * Tests:
 *   npx vitest run test/ui/sanitize.test.ts
 */

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * Escapes HTML special characters (`&`, `<`, `>`, `"`, `'`) to prevent XSS.
 * Returns an empty string for `null` or `undefined`.
 */
export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  return String(value).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}
