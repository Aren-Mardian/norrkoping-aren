/**
 * TK-03 i verktygsläget: mätningen besökaren gör går genom den testade koden (ADR-20).
 *
 * Testerna bevisar tre led i kedjan:
 *  1. Kroken ger planär längd och area i SWEREF 99 TM för de geometrier Origo mäter.
 *  2. Den vendorerade Origo-bundlen läser kroken — den är byggd med patchen.
 *  3. Bundlen är byggd med *just den* patchfil som ligger i repot (SHA-256 i VERSION.json),
 *     så ingen kan ändra patchen utan att bygga om, eller tvärtom, utan att testet slår larm.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { toSweref99TM, type LonLat } from '../../shared/geo/projDefs.ts';
import { installMeasureOverride, measureOverride } from './measureHook.ts';

/** Samma kontrollsträcka som shared/geo/measure.test.ts: exakt 1 000,000 m geodetiskt österut. */
const START: LonLat = [16.1859, 58.58734];
const END: LonLat = [16.20309351, 58.58733885];

/** Duck-typad OL-geometri, som Origos egen OL-kopia lämnar över. */
const geom = (type: string, coordinates: unknown) => ({ getType: () => type, getCoordinates: () => coordinates });
const proj = (code: string) => ({ getCode: () => code });

const SQUARE = [
  [568_000, 6_494_000],
  [569_000, 6_494_000],
  [569_000, 6_495_000],
  [568_000, 6_495_000],
  [568_000, 6_494_000],
];

describe('kroken mäter planärt i SWEREF 99 TM', () => {
  it('kontrollsträckan på 1 000 m ger 999,66 m — inte sfärens 996,44 m', () => {
    const line = geom('LineString', [toSweref99TM(START), toSweref99TM(END)]);
    const length = measureOverride.length(line, proj('EPSG:3006'));
    expect(length).toBeDefined();
    expect(Math.abs(length! - 999.659)).toBeLessThanOrEqual(0.01);
    // M5: ≤ 1 m per 1 000 m. Origos sfäriska beräkning missade med 3,56 m.
    expect(Math.abs(length! - 1_000)).toBeLessThanOrEqual(1);
  });

  it('projektionen kan komma som kod eller som Projection-objekt', () => {
    const line = geom('LineString', [
      [0, 0],
      [0, 1_000],
    ]);
    expect(measureOverride.length(line, 'EPSG:3006')).toBe(1_000);
    expect(measureOverride.length(line, proj('EPSG:3006'))).toBe(1_000);
  });

  it('area av kontrollpolygonen är 1 000 000 m²', () => {
    expect(measureOverride.area(geom('Polygon', [SQUARE]), proj('EPSG:3006'))).toBeCloseTo(1_000_000, 6);
  });

  it('NFK-12: Web Mercator mäts aldrig planärt — kroken avstår och Origo räknar själv', () => {
    const line = geom('LineString', [
      [0, 0],
      [1_000, 0],
    ]);
    expect(measureOverride.length(line, proj('EPSG:3857'))).toBeUndefined();
    expect(measureOverride.area(geom('Polygon', [SQUARE]), 'EPSG:3857')).toBeUndefined();
  });

  it('saknad projektion eller geometri utan koordinater (Origos buffertcirkel) ger undefined', () => {
    expect(measureOverride.length(geom('LineString', SQUARE), undefined)).toBeUndefined();
    expect(measureOverride.area({ getType: () => 'Circle' }, proj('EPSG:3006'))).toBeUndefined();
    expect(measureOverride.length(geom('Point', [0, 0]), proj('EPSG:3006'))).toBeUndefined();
  });

  it('en linje med längden noll är noll, inte "okänd"', () => {
    const point = [568_000, 6_494_000];
    expect(measureOverride.length(geom('LineString', [point, point]), proj('EPSG:3006'))).toBe(0);
  });
});

describe('installMeasureOverride', () => {
  afterEach(() => {
    globalThis.__ORIGO_MEASURE__ = undefined;
  });

  it('sätter kroken där den patchade Origo letar', () => {
    installMeasureOverride();
    expect(globalThis.__ORIGO_MEASURE__).toBe(measureOverride);
  });
});

describe('den vendorerade Origo-bundlen', () => {
  const vendor = new URL('../../public/vendor/origo-2.10.0/', import.meta.url);
  const bundle = readFileSync(new URL('js/origo.min.js', vendor), 'utf8');
  const version = JSON.parse(readFileSync(new URL('VERSION.json', vendor), 'utf8')) as {
    patches?: Array<{ file: string; sha256: string }>;
  };

  it('läser mätkroken — annars mäter verktygsläget fortfarande på en sfär', () => {
    expect(bundle).toContain('__ORIGO_MEASURE__');
  });

  it('är byggd med exakt de patchfiler som ligger i repot', () => {
    expect(version.patches?.length).toBeGreaterThan(0);
    for (const patch of version.patches ?? []) {
      const onDisk = readFileSync(new URL(`../../${patch.file}`, import.meta.url));
      expect(createHash('sha256').update(onDisk).digest('hex'), patch.file).toBe(patch.sha256);
    }
  });
});
