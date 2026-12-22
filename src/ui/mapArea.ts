/**
 * The part of the map that no panel covers. The car and a fitted route are shown there.
 *
 * Tests:
 *   npx vitest run test/ui/mapArea.test.ts
 */
export interface Edges {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** What always stays free, because a map without room cannot be fitted. */
const MIN_FREE_PX = 140;

/** Edges that leave some room, however many panels are open. */
export function limitEdges(edges: Edges, width: number, height: number): Edges {
  const shrink = (size: number, a: number, b: number): number =>
    a + b <= 0 ? 1 : Math.min(1, Math.max(0, size - MIN_FREE_PX) / (a + b));
  const across = shrink(width, edges.left, edges.right);
  const down = shrink(height, edges.top, edges.bottom);
  return {
    top: Math.round(edges.top * down),
    bottom: Math.round(edges.bottom * down),
    left: Math.round(edges.left * across),
    right: Math.round(edges.right * across),
  };
}

export interface MapArea {
  /** Cheap enough for every frame. */
  getEdges(): Edges;
}

/** Follows the panels in `root`. Starts when they are all there. */
export function createMapArea(root: HTMLElement, onChange: () => void): MapArea {
  let edges: Edges = { top: 0, bottom: 0, left: 0, right: 0 };
  const find = (selector: string): HTMLElement | null => root.querySelector(selector);
  const topBar = find('.top-bar');
  const side = find('.side-shell');
  const sidePanel = find('.side-panel');
  const incidents = find('.blackbox-shell');
  const incidentPanel = find('.blackbox-panel');
  const hud = find('.hud-shell');
  const legend = find('.force-vectors-legend');
  const presentation = find('.presentation__values');

  function measure(): void {
    const { clientWidth, clientHeight } = root;
    const isOpen = (shell: HTMLElement | null): boolean =>
      shell !== null && !shell.classList.contains('is-collapsed');
    const bottomOf = (node: HTMLElement | null): number =>
      node?.offsetHeight ? node.offsetTop + node.offsetHeight : 0;
    // The offsets ignore the animation of a panel that is moving
    const next = root.classList.contains('is-presenting')
      ? { top: 0, bottom: (presentation?.offsetHeight ?? 0) + 20, left: 0, right: 0 }
      : {
          top: Math.max(bottomOf(topBar), bottomOf(legend)),
          bottom: hud?.offsetHeight ? clientHeight - hud.offsetTop : 0,
          left: isOpen(side) ? (side?.offsetLeft ?? 0) + (sidePanel?.offsetWidth ?? 0) : 0,
          right: isOpen(incidents) ? 12 + (incidentPanel?.offsetWidth ?? 0) : 0,
        };
    const limited = limitEdges(next, clientWidth, clientHeight);
    if (JSON.stringify(limited) === JSON.stringify(edges)) return;
    edges = limited;
    onChange();
  }

  const sizes = new ResizeObserver(measure);
  const classes = new MutationObserver(measure);
  sizes.observe(root);
  for (const node of [hud, incidentPanel, legend, presentation]) if (node) sizes.observe(node);
  for (const node of [root, side, incidents]) {
    if (node) classes.observe(node, { attributes: true, attributeFilter: ['class'] });
  }
  measure();
  return { getEdges: () => edges };
}
