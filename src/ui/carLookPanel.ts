/**
 * Chooses the paint color of the car and turns its shadow and reflections off. The choice is kept in
 * this browser.
 *
 * Tests:
 *   npx vitest run test/ui/carLook.test.ts
 */
import { DEFAULT_CAR_LOOK, type CarLook } from './carLook.ts';

const STORAGE_KEY = 'telemetry-sim.car-look';

export const PAINT_COLORS: ReadonlyArray<{ name: string; paint: string | null }> = [
  { name: 'Original', paint: null },
  { name: 'White', paint: '#eceff1' },
  { name: 'Gray', paint: '#4b5358' },
  { name: 'Black', paint: '#14171a' },
  { name: 'Red', paint: '#b0121b' },
  { name: 'Blue', paint: '#164a9c' },
  { name: 'Green', paint: '#1c5a3c' },
  { name: 'Orange', paint: '#e2570f' },
];

/** The saved choice. Anything unknown or unreadable counts as the default. */
export function loadCarLook(storage: () => Pick<Storage, 'getItem'>): CarLook {
  try {
    const saved: unknown = JSON.parse(storage().getItem(STORAGE_KEY) ?? 'null');
    if (typeof saved !== 'object' || saved === null) return DEFAULT_CAR_LOOK;
    const { paint, effects } = saved as Partial<Record<keyof CarLook, unknown>>;
    return {
      paint: PAINT_COLORS.find((color) => color.paint === paint)?.paint ?? DEFAULT_CAR_LOOK.paint,
      effects: typeof effects === 'boolean' ? effects : DEFAULT_CAR_LOOK.effects,
    };
  } catch {
    return DEFAULT_CAR_LOOK;
  }
}

/** Without storage, as in some private windows, the choice lasts until the page is closed. */
export function saveCarLook(storage: () => Pick<Storage, 'setItem'>, look: CarLook): void {
  try {
    storage().setItem(STORAGE_KEY, JSON.stringify(look));
  } catch {
    // Nothing else depends on it
  }
}

function button(className: string): HTMLButtonElement {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = className;
  return node;
}

export function createCarLookPanel(options: {
  initial: CarLook;
  onChange(look: CarLook): void;
}): { section: HTMLElement } {
  let look = options.initial;

  const section = document.createElement('section');
  section.className = 'panel-section';
  const heading = document.createElement('h2');
  heading.className = 'panel-heading';
  heading.textContent = 'CAR LOOK';

  const colors = document.createElement('div');
  colors.className = 'paint-colors';
  colors.setAttribute('role', 'group');
  colors.setAttribute('aria-label', 'Paint color');
  const swatches = PAINT_COLORS.map(({ name, paint }) => {
    const swatch = button('paint-color');
    swatch.title = name;
    swatch.setAttribute('aria-label', name);
    if (paint) swatch.style.background = paint;
    swatch.addEventListener('click', () => change({ paint }));
    colors.append(swatch);
    return { swatch, paint };
  });

  const effectsRow = document.createElement('div');
  effectsRow.className = 'section-row';
  const effectsLabel = document.createElement('span');
  effectsLabel.className = 'control-label';
  effectsLabel.textContent = 'Shadow and reflections';
  const effectsButton = button('preset-btn');
  effectsButton.style.minWidth = '64px';
  effectsButton.title = 'Turn off on a slow computer';
  effectsButton.setAttribute('aria-label', 'Shadow and reflections');
  effectsButton.addEventListener('click', () => change({ effects: !look.effects }));
  effectsRow.append(effectsLabel, effectsButton);
  section.append(heading, colors, effectsRow);

  function sync(): void {
    for (const { swatch, paint } of swatches) {
      swatch.classList.toggle('is-active', paint === look.paint);
      swatch.setAttribute('aria-pressed', String(paint === look.paint));
    }
    effectsButton.textContent = look.effects ? 'ON' : 'OFF';
    effectsButton.classList.toggle('is-active', look.effects);
    effectsButton.setAttribute('aria-pressed', String(look.effects));
  }

  function change(next: Partial<CarLook>): void {
    look = { ...look, ...next };
    sync();
    options.onChange(look);
  }

  sync();
  return { section };
}
