/**
 * Issue #13 — Phase 3.3: Telemetry Ribbon GeoJSON (src/ui/mapView.ts)
 * Validates RdYlGn_r quantization, contiguous segment merging, tunnel separation
 * (`TRACK_FLAG.IS_TUNNEL_DR`), `TRACK_FLAG.IS_GAP` breaks, and `bounds` computation.
 */
import { describe, expect, it } from 'vitest';
import { packToSoA, type ProcessedFrameInput } from '../../src/core/soa.ts';
import {
  ESRI_SATELLITE_TILES,
  buildTelemetryRibbonGeoJson,
  RDYLGN_R_PALETTE,
  tiltedZoomChange,
  UNKNOWN_COLOR,
} from '../../src/ui/mapView.ts';

function makeSoA(
  entries: Array<Partial<ProcessedFrameInput> & { t: number; lat: number; lon: number }>,
) {
  return packToSoA(
    entries.map((e, idx) => ({
      x: idx * 2,
      y: 0,
      speedMs: 12,
      ax: 0,
      ay: 0,
      az: 9.81,
      omegaZ: 0,
      yaw: 0,
      steerRad: 0,
      rollRad: 0,
      pitchRad: 0,
      fzFL: 3600,
      fzFR: 3600,
      fzRL: 3600,
      fzRR: 3600,
      kammIndex: 0.1,
      roadGradePct: 0,
      distM: idx * 2,
      gpsValid: true,
      isGap: false,
      isTunnelDr: false,
      isSlip: false,
      ...e,
    })),
  );
}

describe('mapView — buildTelemetryRibbonGeoJson (RdYlGn_r & IS_TUNNEL_DR)', () => {
  it('quantiza segmentos em RdYlGn_r (verde -> vermelho) e funde segmentos adjacentes no mesmo escalão', () => {
    const soa = makeSoA([
      // 3 consecutive points in low regime (bin 0 => green)
      { t: 0.0, lat: 41.15, lon: -8.61, kammIndex: 0.02 },
      { t: 0.2, lat: 41.1501, lon: -8.61, kammIndex: 0.02 },
      { t: 0.4, lat: 41.1502, lon: -8.61, kammIndex: 0.02 },
      // Severe peak (kammIndex >= 1.2 => last red bin)
      { t: 0.6, lat: 41.1503, lon: -8.61, kammIndex: 1.25 },
    ]);

    const res = buildTelemetryRibbonGeoJson(soa, 'kammIndex');
    expect(res.tunnels.features).toHaveLength(0);
    // 2 low segments merged into one LineString (3 vertices) + 1 peak segment (2 vertices)
    expect(res.ribbon.features).toHaveLength(2);

    const lowSeg = res.ribbon.features[0];
    const peakSeg = res.ribbon.features[1];
    expect(lowSeg?.geometry.coordinates).toHaveLength(3);
    expect(lowSeg?.properties.bin).toBe(0);
    expect(lowSeg?.properties.color).toBe(RDYLGN_R_PALETTE[0]);

    expect(peakSeg?.properties.bin).toBe(RDYLGN_R_PALETTE.length - 1);
    expect(peakSeg?.properties.color).toBe(RDYLGN_R_PALETTE[RDYLGN_R_PALETTE.length - 1]);
    expect(peakSeg?.properties.value).toBeCloseTo(1.25, 2);

    expect(res.bounds).not.toBeNull();
    expect(res.bounds?.[0]).toEqual([-8.61, 41.15]);
    expect(res.bounds?.[1]).toEqual([-8.61, 41.1503]);
  });

  it('separa segmentos com IS_TUNNEL_DR para a camada tunnels e respeita quebras IS_GAP', () => {
    const soa = makeSoA([
      // Surface before tunnel
      { t: 0.0, lat: 41.16, lon: -8.62, speedMs: 10, isTunnelDr: false },
      { t: 0.2, lat: 41.1601, lon: -8.62, speedMs: 10, isTunnelDr: false },
      // Tunnel section (dead-reckoning)
      { t: 0.4, lat: 41.1602, lon: -8.62, speedMs: 10, isTunnelDr: true, gpsValid: false },
      { t: 0.6, lat: 41.1603, lon: -8.62, speedMs: 10, isTunnelDr: true, gpsValid: false },
      // Tunnel exit
      { t: 0.8, lat: 41.1604, lon: -8.62, speedMs: 10, isTunnelDr: false },
      // Temporal gap > 1.0 s (must not connect to previous point)
      { t: 5.0, lat: 41.17, lon: -8.63, speedMs: 30, isGap: true, isTunnelDr: false },
      { t: 5.2, lat: 41.1701, lon: -8.63, speedMs: 30, isGap: false, isTunnelDr: false },
    ]);

    const res = buildTelemetryRibbonGeoJson(soa, 'speed');

    // Tunnel has contiguous segments touching IS_TUNNEL_DR samples
    expect(res.tunnels.features).toHaveLength(1);
    expect(res.tunnels.features[0]?.properties.isTunnel).toBe(true);
    expect(res.tunnels.features[0]?.geometry.coordinates.length).toBeGreaterThanOrEqual(3);

    // Surface has 2 separate segments (before tunnel and after IS_GAP break)
    expect(res.ribbon.features).toHaveLength(2);
    // Post-gap speed (30 m/s = 108 km/h) has a higher bin than pre-tunnel (36 km/h)
    const preBin = res.ribbon.features[0]?.properties.bin ?? -1;
    const postBin = res.ribbon.features[1]?.properties.bin ?? -1;
    expect(postBin).toBeGreaterThan(preBin);
  });

  it('gives a slope that is not known a neutral colour, never the green of a flat road (issue #73)', () => {
    const soa = makeSoA([
      { t: 0.0, lat: 41.15, lon: -8.61, roadGradePct: 0 },
      { t: 0.2, lat: 41.1501, lon: -8.61, roadGradePct: 0 },
      { t: 0.4, lat: 41.1502, lon: -8.61, roadGradePct: Number.NaN },
      { t: 0.6, lat: 41.1503, lon: -8.61, roadGradePct: Number.NaN },
    ]);
    const { features } = buildTelemetryRibbonGeoJson(soa, 'roadGradePct').ribbon;
    expect(features.map((f) => f.properties.color)).toEqual([RDYLGN_R_PALETTE[0], UNKNOWN_COLOR]);
    expect(features.every((f) => Number.isFinite(f.properties.value))).toBe(true);
  });

  it('suporta todas as métricas do RibbonMetric sem NaN e ignora coordenadas (0, 0)', () => {
    const soa = makeSoA([
      { t: 0.0, lat: 0, lon: 0, gpsValid: false },
      { t: 0.2, lat: 41.15, lon: -8.61, ax: -4.9, ay: 3.9, roadGradePct: 6.5 },
      { t: 0.4, lat: 41.1502, lon: -8.6102, ax: -5.0, ay: 4.0, roadGradePct: 7.0 },
    ]);

    for (const metric of ['kammIndex', 'speed', 'ay', 'ax', 'roadGradePct'] as const) {
      const res = buildTelemetryRibbonGeoJson(soa, metric);
      expect(res.ribbon.features).toHaveLength(1);
      expect(res.bounds?.[0]).toEqual([-8.6102, 41.15]);
      expect(res.bounds?.[1]).toEqual([-8.61, 41.1502]);
    }
  });
});

it('asks the satellite server for the row before the column', () => {
  for (const address of ESRI_SATELLITE_TILES) expect(address).toMatch(/\/tile\/\{z\}\/\{y\}\/\{x\}$/);
});

describe('a tilted map that shows the whole route', () => {
  const view = { freeWidth: 980, freeHeight: 480, pitchDeg: 65, cameraDistance: 1152 };

  /** Where the near corner of a centered route ends, from the center of the map. */
  function nearCorner(width: number, height: number, zoomChange: number): [number, number] {
    const scale = 2 ** zoomChange;
    const pitch = (view.pitchDeg * Math.PI) / 180;
    const down = (height * scale) / 2;
    const closer = view.cameraDistance / (view.cameraDistance - down * Math.sin(pitch));
    return [((width * scale) / 2) * closer, down * Math.cos(pitch) * closer];
  }

  it.each([
    ['wide', 980, 300],
    ['long', 260, 480],
    ['square', 480, 480],
  ])('keeps the near end of a %s route on the screen', (_, width, height) => {
    const change = tiltedZoomChange({ ...view, width, height });
    expect(change).toBeLessThanOrEqual(0);
    const [x, y] = nearCorner(width, height, change);
    expect(x).toBeLessThanOrEqual(view.freeWidth / 2 + 1e-6);
    expect(y).toBeLessThanOrEqual(view.freeHeight / 2 + 1e-6);
  });

  it('zooms out for a wide route, which would run off the screen', () => {
    expect(nearCorner(980, 300, 0)[0]).toBeGreaterThan(view.freeWidth / 2 + 50);
    expect(tiltedZoomChange({ ...view, width: 980, height: 300 })).toBeLessThan(-0.1);
  });

  it('changes nothing without a tilt', () => {
    expect(tiltedZoomChange({ ...view, pitchDeg: 0, width: 980, height: 480 })).toBeCloseTo(0);
  });
});
