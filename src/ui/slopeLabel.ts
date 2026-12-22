/**
 * How the road slope and its check against the terrain are written in the header, the HUD, the
 * colour legend, the chart selector, the side panel and the video.
 *
 * Tests:
 *   npx vitest run test/ui/slopeLabel.test.ts
 */
import type { SlopeCheck } from '../core/slopeValidation.ts';

type Checked = Pick<SlopeCheck, 'status' | 'trusted' | 'comparison'>;

/** The slope without its unit. A question mark follows a value that is no fact. */
export function formatSlope(pct: number, check: Checked | null): string {
  if (!Number.isFinite(pct)) return '—';
  return `${signed(pct)}${check && !check.trusted ? '?' : ''}`;
}

/** A few words for next to the value; empty without a trip. */
export function slopeTag(check: Checked | null): string {
  switch (check?.status) {
    case 'corrected':
      // A shift that changes along the trip takes most of the long variations from the terrain
      return (
        `${check.comparison?.shiftKind === 'moving' ? 'RELEVO' : 'CORR.'} ` +
        signed(-(check.comparison?.shiftPct ?? 0))
      );
    case 'confirmed':
      return 'VERIFICADO';
    case 'checking':
      return 'A VERIFICAR';
    case 'unverified':
      return 'NÃO VERIFICADO';
    case 'unreliable':
      return 'NÃO FIÁVEL';
    case 'missing':
      return 'SEM DADOS';
    case undefined:
      return '';
  }
}

export function slopeTitle(check: Checked | null): string {
  const tag = slopeTag(check);
  return tag ? `DECLIVE (${tag})` : 'DECLIVE';
}

/** The whole explanation; empty without a trip. */
export function describeSlope(check: SlopeCheck | null): string {
  if (!check) return '';
  const { comparison } = check;
  const climb = `${Math.abs(check.recordedClimbM).toFixed(0)} m`;

  switch (check.status) {
    case 'checking':
      return check.trusted
        ? 'Declive: a comparar com o relevo do mapa…'
        : `Declive não fiável (desnível de ${climb}, impossível nesta distância): a comparar com o relevo do mapa…`;
    case 'corrected': {
      if (!comparison) return '';
      const { shiftKind, shiftPct, minShiftPct, maxShiftPct, before, after } = comparison;
      const amount =
        shiftKind === 'constant'
          ? `${signed(-shiftPct)} pontos`
          : `${signed(-shiftPct)} pontos em mediana, entre ${signed(-minShiftPct)} e ` +
            `${signed(-maxShiftPct)} ao longo da viagem`;
      return (
        `Declive corrigido pelo relevo do mapa: ${amount}. ` +
        `Erro médio (RMSE) de ${before.rmsePct.toFixed(1)} para ${after.rmsePct.toFixed(1)} pontos.` +
        (shiftKind === 'moving' ? ' Segue sobretudo o relevo do mapa, não o sensor.' : '') +
        (comparison.shapeConfirmed
          ? ''
          : ' O relevo confirma o nível, mas não as variações ao longo do percurso.')
      );
    }
    case 'confirmed':
      return comparison
        ? 'Declive verificado: concorda com o relevo do mapa. Diferença mediana de ' +
            `${signed(comparison.shiftPct)} pontos, RMSE de ${comparison.before.rmsePct.toFixed(1)}.`
        : '';
    case 'unverified':
      return 'Declive não verificado: sem relevo do mapa suficiente para o comparar.';
    case 'unreliable':
      return comparison
        ? 'Declive não fiável: o relevo do mapa não o explica, mesmo depois da correção ' +
            `(RMSE de ${comparison.after.rmsePct.toFixed(1)} pontos). É mostrado o valor registado.`
        : `Declive não fiável: desnível de ${climb}, impossível nesta distância, e sem relevo do ` +
            'mapa suficiente para o corrigir.';
    case 'missing':
      return 'Sem declive: a viagem não traz valores.';
  }
}

function signed(value: number): string {
  const text = value.toFixed(1);
  return text === '-0.0' ? '+0.0' : value >= 0 ? `+${text}` : text;
}
