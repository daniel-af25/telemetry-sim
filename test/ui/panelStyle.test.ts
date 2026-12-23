/**
 * Tests:
 *   npx vitest run test/ui/panelStyle.test.ts
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('the style of the panels', () => {
  it.each(['src/style.css', 'src/ui/comparisonPanel.css'])('%s has no backdrop filter', (file) => {
    const css = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    // Firefox calculates it again for every frame of the map, which made playback slow
    expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/backdrop-filter/);
  });
});
