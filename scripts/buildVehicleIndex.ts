/**
 * Compiles the raw `data/vehicles.csv` catalog (~25k vehicles) into a compact JSON index
 * (`public/data/vehicles.index.json`, ~480 KB gzip) ready for lazy-loading in the Web Worker.
 * Uses only running curb mass (`weight_kg`), never `gross_weight_kg` (GVWR).
 * Lists the impossible values, which the app replaces, and the doubtful ones, which it uses.
 *
 * Usage:
 *   npm run build:catalog
 *   node scripts/buildVehicleIndex.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { parseVehiclesCsv } from '../src/core/vehicleCatalog.ts';
import { buildVehicleIndexFile } from '../src/core/vehicleIndex.ts';
import { isPlausibleCurbMassKg, isPlausiblePowerHp } from '../src/core/vehicleSpecs.ts';

const INPUT_PATH = resolve(process.cwd(), 'data/vehicles.csv');
const OUTPUT_PATH = resolve(process.cwd(), 'public/data/vehicles.index.json');
/** Screens of the audit (`docs/AUDIT.md`, appendix) for values that may well be right. */
const DOUBTFUL_CURB_MASS_KG = 6000;
const DOUBTFUL_MIN_POWER_HP = 10;

const csvContent = readFileSync(INPUT_PATH, 'utf-8');
const catalog = parseVehiclesCsv(csvContent);
const indexData = buildVehicleIndexFile(catalog.values());

const json = JSON.stringify(indexData);
mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
writeFileSync(OUTPUT_PATH, json, 'utf-8');

const rejected: string[] = [];
const doubtful: string[] = [];
for (const entry of catalog.values()) {
  const { weight_kg: curb, gross_weight_kg: gross, power_hp: power } = entry;
  const car = `id ${entry.id} ${entry.model}:`;
  if (curb !== undefined) {
    if (!isPlausibleCurbMassKg(curb)) rejected.push(`${car} curb mass ${curb} kg`);
    else if (curb > DOUBTFUL_CURB_MASS_KG) doubtful.push(`${car} curb mass ${curb} kg`);
    else if (gross !== undefined && curb > gross) {
      doubtful.push(`${car} curb mass ${curb} kg above gross mass ${gross} kg`);
    }
  }
  if (power !== undefined) {
    if (!isPlausiblePowerHp(power)) rejected.push(`${car} power ${power} hp`);
    else if (power < DOUBTFUL_MIN_POWER_HP) doubtful.push(`${car} power ${power} hp`);
  }
}

console.log(`Rejected values, replaced by a default in the app: ${rejected.length}`);
for (const line of rejected) console.log(`  ${line}`);
console.log(`Doubtful values, still used: ${doubtful.length}`);
for (const line of doubtful) console.log(`  ${line}`);

const rawBytes = Buffer.byteLength(json, 'utf-8');
const gzipBytes = gzipSync(json).byteLength;

console.log(
  `Built ${OUTPUT_PATH}: ${indexData.count} vehicles (${indexData.makes.length} makes, ` +
    `${indexData.cylinders.length} cylinder configs) | ` +
    `${(rawBytes / (1024 * 1024)).toFixed(2)} MB raw | ${(gzipBytes / 1024).toFixed(1)} KB gzip`,
);
