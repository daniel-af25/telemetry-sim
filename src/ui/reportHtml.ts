/**
 * Writes a report as one HTML file: styles and drawings inside, no scripts and no requests, which a
 * content policy in the file also forbids. It only gets `ReportData`, where hidden parts are already
 * missing. Every text goes through `escapeHtml`.
 *
 * Grip use is told apart by darkness and by line width, and incidents by number, so the report can
 * be read in black and white.
 *
 * Tests:
 *   npx vitest run test/ui/reportHtml.test.ts
 */
import type { GradeBlocker, QualityReason } from '../core/dataQuality.ts';
import {
  ROUTE_BOX,
  type HiddenRange,
  type ReportData,
  type ReportIncident,
  type RoutePoint,
  type ShownPart,
} from '../core/reportData.ts';
import type { IncidentCategory, KammLimits } from '../core/types.ts';
import { describeReason, LEVEL_LABELS } from './dataQualityPanel.ts';
import { describeBlocker, describeResult, formatInterval } from './gradeLabel.ts';
import { escapeHtml } from './sanitize.ts';
import { describeDuration } from './savedTripLabels.ts';
import { describeVehicleSources } from './vehicleSources.ts';

export const REPORT_FILE_NAME = 'trip-report.html';

const MAX_NAME_LENGTH = 90;
const INK = '#1a1a19';
const MUTED = '#5c5b56';
const GRID = '#d9d8d3';

/** One hue from light to dark, and wider with more grip use. */
const GRIP_STYLES = [
  { color: '#86b6ef', width: 1.6, label: 'up to 50%' },
  { color: '#3987e5', width: 2.8, label: '50 to 75%' },
  { color: '#1c5cab', width: 4.2, label: '75 to 100%' },
  { color: '#0a1f3d', width: 6.5, label: 'above the limit' },
] as const satisfies ReadonlyArray<{ color: string; width: number; label: string }>;

const PILLAR_LABELS: Record<string, string> = {
  'CORNERING STABILITY': 'Cornering stability',
  'BRAKING DISCIPLINE': 'Braking discipline',
  'TRACTION CONTROL': 'Traction control',
  'CHASSIS CARE': 'Chassis care',
  'POWERTRAIN SYMPATHY': 'Powertrain sympathy',
};

const CATEGORY_LABELS: Record<IncidentCategory, string> = {
  braking: 'Braking',
  lateral: 'Cornering',
  acceleration: 'Acceleration',
  combined_brake: 'Braking in a corner',
  combined_traction: 'Acceleration in a corner',
  bump: 'Jump or speed bump',
  slip: 'Skid',
};

/** The reasons without a number, because those are about the whole trip. */
const REASON_LABELS: Record<Exclude<QualityReason, GradeBlocker>, string> = {
  some_imu_faults: 'The motion sensor (IMU) had faults.',
  calibration_warning: 'The calibration has a warning: the accelerations may be offset.',
  default_vehicle_values: 'The limits use default car values.',
  no_gps: 'No measured GPS position.',
  low_gps_coverage: 'The GPS position is missing in part of the trip.',
  long_gps_outage: 'There was a long GPS outage.',
  recording_gaps: 'Recording is missing in part of the trip.',
  estimated_speed: 'The speed was estimated in part of the trip.',
  rejected_rows: 'Rows of the file were rejected.',
  repaired_times: 'Times in the file were repaired.',
};

function decimal(value: number, digits: number): string {
  return value.toFixed(digits);
}

/** SVG numbers. One decimal is finer than any printer needs here. */
function n(value: number): string {
  return String(Number(value.toFixed(1)));
}

function shorten(text: string): string {
  const letters = [...text];
  return letters.length > MAX_NAME_LENGTH
    ? `${letters.slice(0, MAX_NAME_LENGTH - 1).join('')}…`
    : text;
}

function formatClock(sec: number): string {
  const whole = Math.round(sec);
  const hours = Math.floor(whole / 3600);
  const minutes = String(Math.floor((whole % 3600) / 60)).padStart(2, '0');
  const seconds = String(whole % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}

export function describeRange({ minM, maxM }: HiddenRange): string {
  if (maxM < 1000) return `${minM} to ${maxM} m`;
  return `${minM < 1000 ? `${minM} m` : minM / 1000} to ${maxM / 1000} km`;
}

function describeIntensity(incident: ReportIncident): string {
  const { category, lonG, latG, verticalG, yawRateDps } = incident;
  switch (category) {
    case 'braking':
    case 'acceleration':
      return `${decimal(Math.abs(lonG), 2)} g`;
    case 'lateral':
      return `${decimal(Math.abs(latG), 2)} g`;
    case 'combined_brake':
    case 'combined_traction':
      return `${decimal(Math.abs(latG), 2)} g lat., ${decimal(Math.abs(lonG), 2)} g long.`;
    case 'bump':
      return `${decimal(verticalG, 2)} g vert.`;
    case 'slip':
      return `${decimal(yawRateDps, 0)} °/s`;
  }
}

function svg(width: number, height: number, label: string, content: string): string {
  return (
    `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(label)}">` +
    `${content}</svg>`
  );
}

function text(x: number, y: number, content: string, attributes = ''): string {
  return `<text x="${n(x)}" y="${n(y)}" ${attributes}>${escapeHtml(content)}</text>`;
}

function path(points: readonly RoutePoint[]): string {
  return `M${points.map(([x, y]) => `${n(x)} ${n(y)}`).join('L')}`;
}

const LABEL_RADIUS = 7.5;

function numberedDot(x: number, y: number, number: number): string {
  return (
    `<circle cx="${n(x)}" cy="${n(y)}" r="${LABEL_RADIUS}" fill="#fff" stroke="${INK}" stroke-width="1.2"/>` +
    text(x, y + 3, String(number), 'text-anchor="middle" font-size="9" font-weight="700"')
  );
}

/** Puts each number next to its place, where it covers no other number. */
function placeLabels(places: readonly RoutePoint[]): RoutePoint[] {
  const { width, height } = ROUTE_BOX;
  const labels: RoutePoint[] = [];
  const isFree = ([x, y]: RoutePoint): boolean =>
    x > LABEL_RADIUS &&
    x < width - LABEL_RADIUS &&
    y > LABEL_RADIUS &&
    y < height - LABEL_RADIUS &&
    labels.every(([ox, oy]) => Math.hypot(ox - x, oy - y) > 2 * LABEL_RADIUS + 1);

  for (const [x, y] of places) {
    let label: RoutePoint | null = null;
    for (let distance = 14; distance <= 110 && !label; distance += 8) {
      for (let turn = 0; turn < 16 && !label; turn++) {
        const angle = -Math.PI / 2 + (turn * Math.PI) / 8;
        const candidate: RoutePoint = [
          x + distance * Math.cos(angle),
          y + distance * Math.sin(angle),
        ];
        if (isFree(candidate)) label = candidate;
      }
    }
    labels.push(label ?? [x, y - 14]);
  }
  return labels;
}

function drawRoute({ route, incidents }: ShownPart, isProtected: boolean): string {
  if (!route) return '<p class="note">The trip has no GPS positions to draw the route.</p>';

  // The strongest use on top
  const styles = [null, 0, 1, 2, 3].map((gripClass) => {
    const d = route.lines
      .filter((line) => line.gripClass === gripClass)
      .map((line) => path(line.points))
      .join('');
    if (d === '') return '';
    const style = gripClass === null ? null : GRIP_STYLES[gripClass];
    return (
      `<path d="${d}" fill="none" stroke-linejoin="round" ` +
      (style
        ? `stroke="${style.color}" stroke-width="${style.width}" stroke-linecap="round"/>`
        : `stroke="${MUTED}" stroke-width="1.4" stroke-dasharray="4 3"/>`)
    );
  });
  const marks = [
    ...route.starts.map(
      ([x, y]) => `<circle cx="${n(x)}" cy="${n(y)}" r="5" fill="#fff" stroke="${INK}" stroke-width="2"/>`,
    ),
    ...route.ends.map(
      ([x, y]) => `<rect x="${n(x - 4.5)}" y="${n(y - 4.5)}" width="9" height="9" fill="${INK}" stroke="#fff"/>`,
    ),
  ];
  const placed = incidents.flatMap(({ at }, i) => (at ? [{ at, number: i + 1 }] : []));
  const labels = placeLabels(placed.map(({ at }) => at));
  const pins = placed.map(({ at: [x, y], number }, i) => {
    const [lx, ly] = labels[i]!;
    return (
      `<path d="M${n(x)} ${n(y)}L${n(lx)} ${n(ly)}" stroke="${INK}" stroke-width="0.8"/>` +
      `<circle cx="${n(x)}" cy="${n(y)}" r="2.2" fill="${INK}" stroke="#fff" stroke-width="0.8"/>` +
      numberedDot(lx, ly, number)
    );
  });

  const hasEstimate = route.lines.some(({ gripClass }) => gripClass === null);
  const key = [
    ...GRIP_STYLES.map(
      ({ color, width, label }) =>
        `<span><svg viewBox="0 0 24 8" class="key"><path d="M2 4H22" stroke="${color}" ` +
        `stroke-width="${width}" stroke-linecap="round"/></svg>${label}</span>`,
    ),
    ...(hasEstimate
      ? [
          `<span><svg viewBox="0 0 24 8" class="key"><path d="M2 4H22" stroke="${MUTED}" ` +
            'stroke-width="1.4" stroke-dasharray="4 3"/></svg>estimated position</span>',
        ]
      : []),
    `<span><svg viewBox="0 0 12 12" class="key key--dot"><circle cx="6" cy="6" r="4" fill="#fff" stroke="${INK}" stroke-width="2"/></svg>` +
      `${isProtected ? 'shown start' : 'start'}</span>`,
    `<span><svg viewBox="0 0 12 12" class="key key--dot"><rect x="2" y="2" width="8" height="8" fill="${INK}"/></svg>` +
      `${isProtected ? 'shown end' : 'end'}</span>`,
  ];
  return (
    svg(ROUTE_BOX.width, ROUTE_BOX.height, 'Route drawing', [...styles, ...marks, ...pins].join('')) +
    `<p class="legend"><b>Grip used:</b> ${key.join('')}</p>`
  );
}

/** A round step that gives at most `most` intervals. */
function niceStep(max: number, steps: readonly number[], most: number): number {
  return steps.find((step) => max / step <= most) ?? Math.ceil(max / most);
}

const PIN_ROWS = 3;
const PIN_ROW_HEIGHT = 17;
const PIN_GAP = 2 * LABEL_RADIUS + 1;

/** Spreads the numbers over a few rows, and moves them sideways where that is not enough. */
function placeOnRows(places: readonly number[], right: number): Array<{ x: number; row: number }> {
  const lastX = new Array<number>(PIN_ROWS).fill(-Infinity);
  const labels = places.map((place) => {
    const free = lastX.findIndex((last) => place - last >= PIN_GAP);
    const row = free >= 0 ? free : lastX.indexOf(Math.min(...lastX));
    const x = Math.max(place, lastX[row]! + PIN_GAP);
    lastX[row] = x;
    return { x, row };
  });
  // Back from the right edge
  const nextX = new Array<number>(PIN_ROWS).fill(right - LABEL_RADIUS + PIN_GAP);
  for (const label of labels.toReversed()) {
    label.x = Math.min(label.x, nextX[label.row]! - PIN_GAP);
    nextX[label.row] = label.x;
  }
  return labels;
}

function drawChart({ chart, incidents }: ShownPart): string {
  const left = 44;
  const right = 692;
  const { totalSec, speedKmh, cutsSec } = chart;
  const gripPct = chart.grip.map((share) => (share === null ? null : share * 100));
  const xAt = (sec: number): number => left + (sec / Math.max(totalSec, 1e-9)) * (right - left);

  const plot = (
    values: ReadonlyArray<number | null>,
    title: string,
    top: number,
    height: number,
    max: number,
    step: number,
    unit: string,
  ): string => {
    const yAt = (value: number): number => top + height * (1 - Math.min(value, max) / max);
    const parts = [text(left, top - 6, title, 'font-weight="700"')];
    for (let tick = 0; tick <= max + 1e-9; tick += step) {
      const y = yAt(tick);
      parts.push(
        `<path d="M${left} ${n(y)}H${right}" stroke="${GRID}" stroke-width="0.8"/>`,
        text(left - 5, y + 3, `${decimal(tick, 0)}${unit}`, 'text-anchor="end" class="tick"'),
      );
    }
    const runs: RoutePoint[][] = [];
    let run: RoutePoint[] | null = null;
    values.forEach((value, i) => {
      if (value === null) {
        run = null;
        return;
      }
      if (!run) runs.push((run = []));
      run.push([xAt(((i + 0.5) / values.length) * totalSec), yAt(value)]);
    });
    parts.push(
      `<path d="${runs.map(path).join('')}" fill="none" stroke="#1c5cab" stroke-width="1.5" ` +
        'stroke-linejoin="round" stroke-linecap="round"/>',
    );
    return parts.join('');
  };

  const highest = (values: ReadonlyArray<number | null>): number =>
    values.reduce<number>((max, value) => Math.max(max, value ?? 0), 0);
  const speedStep = niceStep(highest(speedKmh), [10, 20, 30, 40, 50, 100], 4);
  const speedMax = Math.max(1, Math.ceil(highest(speedKmh) / speedStep)) * speedStep;
  // One wrong reading must not flatten the rest
  const gripMax = Math.min(300, Math.max(100, Math.ceil(highest(gripPct) / 50) * 50));
  const gripTop = 152;
  const gripHeight = 80;
  const limitY = gripTop + gripHeight * (1 - 100 / gripMax);

  const timeStep = niceStep(totalSec, [10, 30, 60, 120, 300, 600, 1200, 1800, 3600], 8);
  const ticks: string[] = [];
  for (let sec = 0; sec <= totalSec; sec += timeStep) {
    ticks.push(text(xAt(sec), 247, formatClock(sec), 'text-anchor="middle" class="tick"'));
  }
  const cuts = cutsSec.map(
    (sec) =>
      `<path d="M${n(xAt(sec))} 20V${gripTop + gripHeight}" stroke="${INK}" stroke-width="1" stroke-dasharray="1.5 2.5"/>`,
  );
  const labels = placeOnRows(incidents.map(({ timeSec }) => xAt(timeSec)), right);
  const lowestRow = labels.reduce((lowest, { row }) => Math.max(lowest, row), 0);
  const leaders: string[] = [];
  const dots: string[] = [];
  incidents.forEach(({ timeSec }, i) => {
    const x = xAt(timeSec);
    const label = labels[i]!;
    const y = 260 + label.row * PIN_ROW_HEIGHT;
    leaders.push(`M${n(x)} ${gripTop + gripHeight - 3}v6M${n(x)} 249L${n(label.x)} ${n(y)}`);
    dots.push(numberedDot(label.x, y, i + 1));
  });
  const pins = [`<path d="${leaders.join('')}" stroke="${INK}" stroke-width="0.8"/>`, ...dots];

  return (
    svg(
      700,
      incidents.length > 0 ? 270 + lowestRow * PIN_ROW_HEIGHT : 252,
      'Speed and grip used over time',
      plot(speedKmh, 'Speed (km/h)', 20, 105, speedMax, speedStep, '') +
        plot(gripPct, 'Grip used (% of the limit)', gripTop, gripHeight, gripMax, gripMax > 200 ? 100 : 50, '%') +
        `<path d="M${left} ${n(limitY)}H${right}" stroke="${INK}" stroke-width="1" stroke-dasharray="6 3"/>` +
        cuts.join('') +
        (incidents.length > 0 ? pins.join('') : '') +
        ticks.join(''),
    ) +
    '<p class="legend">Time in minutes and seconds. Horizontal dashed line: grip limit.' +
    (cutsSec.length > 0 ? ' Vertical dotted line: a section was left out there.' : '') +
    (speedKmh.includes(null) ? ' The line is missing where there is no measurement.' : '') +
    '</p>'
  );
}

function drawGg({ gg }: ShownPart, limits: KammLimits): string {
  const size = 300;
  const middle = size / 2;
  const { latLimit, accelLimit, brakeLimit } = limits;
  const furthest = gg.reduce((max, [x, y]) => Math.max(max, Math.abs(x), Math.abs(y)), 0);
  const most = Math.min(1.5, Math.max(latLimit, accelLimit, brakeLimit, furthest) * 1.05);
  const scale = (middle - 18) / most;
  const ring = [0.25, 0.5, 0.75, 1, 1.25, 1.5]
    .filter((g) => g <= most)
    .map(
      (g) =>
        `<circle cx="${middle}" cy="${middle}" r="${n(g * scale)}" fill="none" stroke="${GRID}" stroke-width="0.8"/>` +
        text(middle + g * scale * 0.71 + 2, middle + g * scale * 0.71 + 8, decimal(g, 2), 'class="tick"'),
    );
  const dots = gg
    .filter(([x, y]) => Math.max(Math.abs(x), Math.abs(y)) <= most)
    .map(([x, y]) => `M${n(middle + x * scale)} ${n(middle - y * scale)}h0`)
    .join('');
  const [rx, up, down] = [latLimit, accelLimit, brakeLimit].map((limit) => n(limit * scale));
  const [west, east] = [n(middle - latLimit * scale), n(middle + latLimit * scale)];
  return svg(
    size,
    size,
    'G-G diagram: lateral and longitudinal accelerations, with the limit',
    ring.join('') +
      `<path d="M${middle} 14V${size - 14}M14 ${middle}H${size - 14}" stroke="${MUTED}" stroke-width="0.8"/>` +
      `<path d="${dots}" stroke="#3987e5" stroke-width="2.6" stroke-linecap="round"/>` +
      `<path d="M${west} ${middle}A${rx} ${up} 0 0 1 ${east} ${middle}A${rx} ${down} 0 0 1 ${west} ${middle}" ` +
      `fill="none" stroke="${INK}" stroke-width="2"/>` +
      text(middle, 10, 'accelerate', 'text-anchor="middle"') +
      text(middle, size - 3, 'brake', 'text-anchor="middle"') +
      text(2, middle - 5, 'left') +
      text(size - 2, middle - 5, 'right', 'text-anchor="end"'),
  );
}

function figure(label: string, value: string, unit: string): string {
  return `<div><dt>${label}</dt><dd>${escapeHtml(value)}<small> ${unit}</small></dd></div>`;
}

function describeFigures(shown: ShownPart, isProtected: boolean): string {
  const about = isProtected ? 'about ' : '';
  return (
    '<dl class="figures">' +
    figure('Distance', about + decimal(shown.distanceKm, 1), 'km') +
    figure('Duration', about + describeDuration(shown.durationSec), '') +
    figure('Moving', about + describeDuration(shown.movingSec), '') +
    figure('Top speed', decimal(shown.peakSpeedKmh, 0), 'km/h') +
    figure('Max acceleration', decimal(shown.peakAccelG, 2), 'g') +
    figure('Max braking', decimal(shown.peakBrakeG, 2), 'g') +
    figure('Max lateral', decimal(shown.peakLatG, 2), 'g') +
    figure('Incidents', String(shown.incidents.length + shown.omittedIncidents), '') +
    '</dl>'
  );
}

function describeGrade(data: ReportData): string {
  const { grade, margin, pillars, gradeBlockers, movedEnough, hidden } = data;
  if (!grade) {
    const reasons = gradeBlockers.map((blocker) =>
      describeBlocker(blocker, movedEnough ? Infinity : 0),
    );
    return (
      '<section class="grade"><div class="grade__score grade__score--none"><b>No score</b></div>' +
      `<p>This trip has no score: ${escapeHtml(reasons.join(', '))}.</p></section>`
    );
  }
  const bars = pillars.map(
    ({ name, score }, k) =>
      `<tr><th scope="row">${escapeHtml(PILLAR_LABELS[name] ?? name)}</th>` +
      `<td class="bar"><svg viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">` +
      `<rect width="100" height="6" fill="${GRID}"/><rect width="${score}" height="6" fill="#1c5cab"/></svg></td>` +
      `<td class="number">${hidden ? '≈ ' : ''}${score}</td>` +
      (margin?.details?.pillars[k]
        ? `<td class="interval">${formatInterval(margin.details.pillars[k])}</td></tr>`
        : '</tr>'),
  );
  const marginText = margin
    ? describeResult({ ...margin, ...margin.details }).join(' ')
    : 'The margin of error of the score has not been calculated yet.';
  return (
    '<section class="grade"><div class="grade__score">' +
    `<b>${grade.score}<small>/100</small></b><strong>${escapeHtml(grade.letter)}</strong>` +
    (margin ? `<span>margin: ${formatInterval(margin.interval)}</span>` : '') +
    `<span>version ${escapeHtml(grade.scoringVersion)} · provisional</span></div>` +
    `<table class="pillars">${bars.join('')}</table></section>` +
    `<p class="note">${escapeHtml(marginText)}</p>`
  );
}

function describeIncidents({ incidents, omittedIncidents }: ShownPart): string {
  if (incidents.length === 0) return '<p>No incidents.</p>';
  const rows = incidents.map(
    (incident, i) =>
      `<tr><td>${i + 1}</td><td>${formatClock(incident.timeSec)}</td>` +
      `<td>${CATEGORY_LABELS[incident.category]}</td><td>${describeIntensity(incident)}</td>` +
      `<td class="number">${incident.points}</td></tr>`,
  );
  const table = (part: string[]): string =>
    '<table class="list"><tr><th>No.</th><th>Time</th><th>Type</th><th>Value</th><th>Points</th></tr>' +
    `${part.join('')}</table>`;
  const half = rows.length > 6 ? Math.ceil(rows.length / 2) : rows.length;
  return (
    `<div class="columns">${table(rows.slice(0, half))}${half < rows.length ? table(rows.slice(half)) : ''}</div>` +
    '<p class="legend">More points: more severe.' +
    (omittedIncidents > 0
      ? ` <b>Shortened list: ${incidents.length} of ${incidents.length + omittedIncidents} incidents. ${omittedIncidents} left out</b>, less severe or, with the same severity, later in the trip.`
      : '') +
    '</p>'
  );
}

function describeQualityReasons({ quality, movedEnough }: ReportData): string[] {
  const { report, reasons } = quality;
  return reasons.map((reason) => {
    if (report) return describeReason(reason, report);
    if (reason in REASON_LABELS) return REASON_LABELS[reason as keyof typeof REASON_LABELS];
    return `No score: ${describeBlocker(reason as GradeBlocker, movedEnough ? Infinity : 0)}.`;
  });
}

function list(items: readonly string[]): string {
  return items.length === 0
    ? ''
    : `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`;
}

/** What the reader must know about the hidden part, or that there is none. */
export function describeProtection({ hidden, shown }: ReportData): string {
  if (!hidden) {
    return 'The route is not protected: this report shows the whole trip, including where it starts and where it ends.';
  }
  const zone = `The start and the end are not shown. The drawn route stays at least ${hidden.minM} m away from them.`;
  if (!shown) return zone;
  return (
    `${zone} Distance, durations, maximum values, incidents and charts are of the shown part only, ` +
    'and time counts from where it begins.'
  );
}

const NOTHING_SHOWN = {
  too_short:
    'The trip is too short to show the route, the charts and the incidents without revealing where it starts or ends.',
  no_positions:
    'The trip has no GPS positions. Without them it is not known which part is near the start or the end, so the route, the charts and the incidents are not shown.',
} as const;

const STYLES = `
@page{size:A4;margin:0}
*{box-sizing:border-box}
body{margin:0;background:#8b8a85;color:${INK};font:12px/1.4 system-ui,"Segoe UI",Arial,sans-serif;overflow-wrap:anywhere;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.page{width:210mm;max-width:100%;min-height:297mm;margin:16px auto;padding:11mm 12mm;background:#fff}
h1{margin:0;font-size:21px}
h2{margin:13px 0 5px;padding-bottom:2px;border-bottom:1px solid ${INK};font-size:13px}
p{margin:4px 0}
ul{margin:4px 0;padding-left:17px}
header p{color:${MUTED}}
svg{display:block;width:100%;height:auto}
svg text{fill:${INK};font-size:10px;font-family:inherit}
svg .tick{fill:${MUTED};font-size:9px}
.notice{margin:8px 0;padding:6px 9px;border:1px solid ${MUTED};border-radius:4px}
.notice--open{border:3px solid ${INK};font-weight:700}
.grade{display:grid;grid-template-columns:165px 1fr;gap:18px;align-items:center;margin:10px 0}
.grade__score b{font-size:38px;line-height:1.1}
.grade__score b small{font-size:15px;font-weight:400}
.grade__score--none b{font-size:28px}
.grade__score strong{margin-left:9px;font-size:23px}
.grade__score span{display:block;color:${MUTED}}
table{width:100%;border-collapse:collapse}
th{font-weight:600;text-align:left}
.pillars th{width:150px;font-weight:400}
.pillars td,.pillars th{padding:1.5px 0}
.pillars svg{height:7px}
.interval{width:62px;text-align:right;color:${MUTED};font-size:11px;font-variant-numeric:tabular-nums}
.number{width:44px;text-align:right;font-variant-numeric:tabular-nums}
.figures{display:grid;grid-template-columns:repeat(4,1fr);gap:7px 12px;margin:8px 0}
.figures dt{color:${MUTED};font-size:11px}
.figures dd{margin:0;font-size:16px;font-weight:600}
.figures small{font-size:11px;font-weight:400}
.legend,.note{color:${MUTED};font-size:11px}
.legend span{display:inline-block;margin-right:11px;white-space:nowrap}
.key{display:inline-block;width:24px;height:8px;margin-right:4px}
.key--dot{width:11px;height:11px;vertical-align:-1px}
.columns{display:grid;grid-template-columns:1fr 1fr;gap:18px;align-items:start}
.columns>div{min-width:0;overflow-wrap:anywhere}
.columns h2:first-child{margin-top:0}
.gg{max-width:300px;margin:0 auto}
.list th,.list td{padding:2px 5px 2px 0;border-bottom:1px solid ${GRID};font-size:10.5px}
.list .number{padding-right:0}
.limits td{text-align:right}
@media print{body{background:#fff}.page{max-width:none;margin:0;break-after:page}.page:last-child{break-after:auto}section,.columns{break-inside:avoid}}
`.replaceAll('\n', '');

export function renderReportHtml(data: ReportData): string {
  const { hidden, driverName, recordedAt, shown, nothingShown, limits, vehicleSpecs } = data;
  const isProtected = hidden !== null;
  const { info, warnings } = describeVehicleSources(vehicleSpecs, true);
  const subtitle = [
    recordedAt,
    driverName ? `Driver: ${shorten(driverName)}` : null,
    shorten(vehicleSpecs.name),
  ].filter((part) => part !== null);

  const limitRows = (
    [
      ['Accelerating', limits.accelLimit],
      ['Braking', limits.brakeLimit],
      ['Cornering', limits.latLimit],
      ['Road grip', limits.gripLimitG],
    ] as const
  ).map(([label, value]) => `<tr><th scope="row">${label}</th><td>${decimal(value, 2)} g</td></tr>`);
  const limitsHtml =
    `<h2>Car limits (${data.tripMode === 'competition' ? 'competition' : 'road'})</h2>` +
    `<table class="list limits">${limitRows.join('')}</table>`;
  const carHtml = `<h2>Car</h2><p><b>${escapeHtml(shorten(vehicleSpecs.name))}</b></p>${list([...info, ...warnings])}`;
  const qualityHtml =
    `<h2>Data quality</h2><p><b>${LEVEL_LABELS[data.quality.level]}</b></p>` +
    list(describeQualityReasons(data));
  const notes = [
    ...(data.grade
      ? [
          'Provisional: the scoring criteria have not yet been validated with labelled trips. Only scores of the same version can be compared.',
        ]
      : []),
    ...(isProtected && shown
      ? [
          (data.grade
            ? 'The score, the pillars and the data quality are of the whole trip, so they may not match just the incidents shown. The pillars are rounded to steps of 5, the'
            : 'The data quality is that of the whole trip. The') +
            ' distance is rounded to the nearest 100 m and the durations to the minute, so that they do not reveal the length of the part left out.',
        ]
      : []),
    ...(shown?.route ? ['The route drawing is rotated and has no scale.'] : []),
  ];

  const head =
    `<header><h1>Trip report</h1><p>${subtitle.map(escapeHtml).join(' · ')}</p></header>` +
    (data.madeUpNote ? `<p class="notice notice--open"><b>${escapeHtml(data.madeUpNote)}</b></p>` : '') +
    `<p class="notice${isProtected ? '' : ' notice--open'}">${escapeHtml(describeProtection(data))}</p>` +
    describeGrade(data);
  const pages = shown
    ? [
        head +
          describeFigures(shown, isProtected) +
          `<section><h2>Route</h2>${drawRoute(shown, isProtected)}</section>` +
          `<section><h2>Speed and grip</h2>${drawChart(shown)}</section>`,
        `<div class="columns"><div><h2>G-G diagram</h2><div class="gg">${drawGg(shown, limits)}</div>` +
          '<p class="legend">Accelerations in g. Black line: the car limit.</p></div>' +
          `<div>${limitsHtml}${qualityHtml}</div></div>` +
          `<section><h2>Incidents</h2>${describeIncidents(shown)}</section>` +
          `<section>${carHtml}</section><section><h2>Notes</h2>${list(notes)}</section>`,
      ]
    : [
        head +
          `<p>${nothingShown ? NOTHING_SHOWN[nothingShown] : ''}</p>` +
          `<section>${limitsHtml}</section><section>${qualityHtml}</section>` +
          `<section>${carHtml}</section><section><h2>Notes</h2>${list(notes)}</section>`,
      ];

  return (
    '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">` +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<title>Trip report</title><style>${STYLES}</style></head><body>` +
    `<main>${pages.map((page) => `<div class="page">${page}</div>`).join('')}</main>` +
    '</body></html>\n'
  );
}
