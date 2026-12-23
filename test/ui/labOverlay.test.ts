/**
 * Name of the active lab view (`src/ui/labOverlay.ts`, issue #49).
 *
 * Run:
 *   npx vitest run test/ui/labOverlay.test.ts
 */
import { expect, it } from 'vitest';
import { labViewLabel } from '../../src/ui/labOverlay.ts';

it('names the view on screen', () => {
  const view = { is3D: true, isIsometric: true, isChase: false };
  expect(labViewLabel(view)).toBe('LAB 3D • ISOMETRIC');
  expect(labViewLabel({ ...view, isIsometric: false })).toBe('LAB 3D • PERSPECTIVE');
  expect(labViewLabel({ ...view, isIsometric: false, isChase: true })).toBe(
    'LAB 3D • PERSPECTIVE • CHASE',
  );
  expect(labViewLabel({ ...view, is3D: false, isChase: true })).toBe('LAB 2D • TOP-DOWN');
});
