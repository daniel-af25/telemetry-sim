/**
 * The example trips in `public/demo/`, made by `scripts/buildDemoTrip.ts`, and the marks of every
 * made-up trip. A trip is recognized by the lines at the top of its file, so one that was saved in
 * the browser or loaded from disk keeps its marks.
 *
 * Tests:
 *   npx vitest run test/demoTrip.test.ts
 */
/** Profiles of `src/core/virtualDriver.ts`. */
export type DemoDriver = 'brisk' | 'calm';

/** In `public/demo/`. The first is the example of the start screen. */
export const DEMO_FILES = {
  brisk: 'made-up-trip-algarve-brisk.csv',
  calm: 'made-up-trip-algarve-calm.csv',
} as const satisfies Record<DemoDriver, string>;

/** `# place=` of the example trips. */
export const DEMO_PLACE = 'Algarve International Circuit';
const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';
const FIRST_LINE = '# synthetic=true';

/** Loads an example. Rejects with a message for the user. */
export async function loadDemoTrip(
  baseUrl: string,
  driver: DemoDriver,
  fetchFile: typeof fetch = fetch,
): Promise<string> {
  let reason = 'there is no connection to the server';
  try {
    const response = await fetchFile(`${baseUrl}demo/${DEMO_FILES[driver]}`);
    reason = `the server answered ${response.status}`;
    if (response.ok) {
      reason = 'the download was interrupted';
      const text = await response.text();
      if (text.startsWith(FIRST_LINE)) return text;
      reason = 'the server sent another file';
    }
  } catch {
    // The reason so far says what was missing
  }
  throw new Error(`The example could not be loaded: ${reason}. Try again, or open a CSV file of your own.`);
}

export type TripMetadata = Readonly<Record<string, string>>;

export function isMadeUp(metadata: TripMetadata): boolean {
  return metadata['synthetic'] === 'true';
}

/** For the report, or `null` for a recorded trip. */
export function madeUpNote(metadata: TripMetadata): string | null {
  if (!isMadeUp(metadata)) return null;
  const { place, attribution } = metadata;
  return ['Made-up trip: nobody drove it.', place && `Place: ${place}.`, attribution && `Track: ${attribution}.`]
    .filter((part) => part)
    .join(' ');
}

/** The driver of an example trip, or `null` for every other trip. */
export function demoDriver(metadata: TripMetadata): DemoDriver | null {
  if (!isMadeUp(metadata) || metadata['place'] !== DEMO_PLACE) return null;
  const driver = metadata['trip']?.split(' ').at(-1);
  return driver === 'brisk' || driver === 'calm' ? driver : null;
}

export interface DemoSection {
  readonly section: HTMLElement;
  /** `null` for a trip that is not an example. */
  show(driver: DemoDriver | null): void;
}

/** In the side panel while an example is on screen: what it is, whose map data, and the other driver. */
export function createDemoSection(callbacks: {
  onLoadGhost(driver: DemoDriver): Promise<void>;
  onOpen(driver: DemoDriver): Promise<void>;
}): DemoSection {
  let other: DemoDriver = 'calm';
  const section = document.createElement('section');
  section.className = 'panel-section is-hidden';

  const heading = document.createElement('h2');
  heading.className = 'panel-heading';
  heading.textContent = 'MADE-UP TRIP';

  const text = document.createElement('div');
  text.className = 'field-hint';
  const honesty = document.createElement('div');
  honesty.className = 'field-hint';
  const credit = document.createElement('div');
  credit.className = 'field-hint';
  const link = document.createElement('a');
  link.href = OSM_COPYRIGHT_URL;
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = '© OpenStreetMap contributors';
  credit.append('Shape of the track: ', link, ' (ODbL).');

  const addButton = (action: (driver: DemoDriver) => Promise<void>): HTMLButtonElement => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'preset-btn';
    button.addEventListener('click', () => runOnce(button, () => action(other)));
    return button;
  };
  const ghostButton = addButton(callbacks.onLoadGhost);
  const openButton = addButton(callbacks.onOpen);
  const buttons = document.createElement('div');
  buttons.className = 'preset-row';
  buttons.append(ghostButton, openButton);
  section.append(heading, text, honesty, credit, buttons);

  return {
    section,
    show(driver) {
      section.classList.toggle('is-hidden', driver === null);
      if (!driver) return;
      other = driver === 'brisk' ? 'calm' : 'brisk';
      text.textContent =
        `A program drove this: a ${driver} virtual driver on the Algarve International Circuit, ` +
        'recorded by a virtual circuit board. Save both trips to compare them.';
      honesty.textContent =
        (driver === 'brisk'
          ? 'It is not a typical result: it was chosen from eight such drives, with scores of 81 to 88 ' +
            'and 11 to 36 incidents. Most of its incidents come from measurement errors, not from the driving. '
          : '') +
        'The driver had the grip of a race track, 1.05. The limits and the score are the same with 0.95, the normal setting here.';
      ghostButton.textContent = `Add ${other} ghost`;
      openButton.textContent = `Open ${other} trip`;
    },
  };
}

/** Runs the action of a button that keeps the focus, and ignores more clicks until it has ended. */
export function runOnce(button: HTMLButtonElement, action: () => Promise<void>): void {
  if (button.getAttribute('aria-busy') === 'true') return;
  button.setAttribute('aria-busy', 'true');
  void action().finally(() => button.removeAttribute('aria-busy'));
}
