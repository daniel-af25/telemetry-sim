/**
 * Issue #92: the part of the map that the panels leave free (`src/ui/mapArea.ts`).
 *
 * Run:
 *   npx vitest run test/ui/mapArea.test.ts
 */
import { expect, it } from 'vitest';
import { limitEdges } from '../../src/ui/mapArea.ts';

it('keeps the edges that leave enough room', () => {
  const edges = { top: 64, bottom: 390, left: 332, right: 312 };
  expect(limitEdges(edges, 1366, 768)).toEqual(edges);
});

it('leaves some map free when the panels cover a small window', () => {
  const { top, bottom, left, right } = limitEdges(
    { top: 200, bottom: 600, left: 332, right: 312 },
    700,
    640,
  );
  expect(640 - top - bottom).toBeGreaterThanOrEqual(139);
  expect(700 - left - right).toBeGreaterThanOrEqual(139);
  expect(bottom).toBeGreaterThan(top);
});

it('works without any panel', () => {
  const none = { top: 0, bottom: 0, left: 0, right: 0 };
  expect(limitEdges(none, 100, 100)).toEqual(none);
});
