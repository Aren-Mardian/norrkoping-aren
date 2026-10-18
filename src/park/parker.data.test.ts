/**
 * Parkfilen följer sina egna regler (DK-01–DK-05, JK-03, ADR-21).
 *
 * `data/park/parker.geojson` byggs av tools/parker_osm.py, men den checkas in och kan ändras för
 * hand. Testet ser till att det som publiceras går ihop: tio parker i rangordning, betyget är
 * exakt den publicerade viktningen av delbetygen, allt ligger i kommunen, varje objekt bär sin
 * härkomst och lägesosäkerhet, och licenserna står där de ska.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatArea } from './model.ts';

interface ParkFile {
  type: string;
  license: string;
  attribution: string;
  retrieved: string;
  method: {
    weights: Record<string, number>;
    facilities: Record<string, string>;
    candidates: number;
    excluded: Array<{ name: string; reason: string }>;
  };
  runnersUp: Array<{ name: string; score: number }>;
  features: Array<{
    id: string;
    geometry: { type: string; coordinates: unknown };
    properties: {
      rank: number;
      name: string;
      center: [number, number];
      areaM2: number;
      facilities: string[];
      score: number;
      scoreParts: Record<string, number>;
      wikipedia: { url: string; extract: string; license: string } | null;
      provenance: { geometryLicense: string; positionAccuracyM: number; updated: string; reviewDue: string };
    };
  }>;
}

const url = new URL('../../data/park/parker.geojson', import.meta.url);
const file = JSON.parse(readFileSync(url, 'utf8')) as ParkFile;
const parks = file.features;

/** Kommunens utbredning med marginal, som DK-02 anger den: [15,58]–[18,59]. */
const inBbox = ([lon, lat]: number[]): boolean => lon! >= 15 && lon! <= 18 && lat! >= 58 && lat! <= 59;

function* allCoords(c: unknown): Generator<number[]> {
  if (Array.isArray(c) && typeof c[0] === 'number') yield c as number[];
  else if (Array.isArray(c)) for (const x of c) yield* allCoords(x);
}

describe('data/park/parker.geojson', () => {
  it('är en FeatureCollection med tio parker i rangordning 1–10', () => {
    expect(file.type).toBe('FeatureCollection');
    expect(parks.map((p) => p.properties.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(new Set(parks.map((p) => p.id)).size).toBe(10);
  });

  it('rangordningen följer betyget', () => {
    const scores = parks.map((p) => p.properties.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    const worstInTop = scores.at(-1)!;
    for (const r of file.runnersUp) expect(r.score).toBeLessThanOrEqual(worstInTop);
  });

  it('DK-05: betyget är exakt den publicerade viktningen av delbetygen', () => {
    const w = file.method.weights;
    expect(Object.values(w).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    for (const p of parks) {
      const sum = Object.entries(p.properties.scoreParts).reduce((acc, [k, v]) => acc + (w[k] ?? NaN) * v, 0);
      expect(Math.abs(sum - p.properties.score), p.properties.name).toBeLessThanOrEqual(0.1);
      for (const v of Object.values(p.properties.scoreParts)) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(100);
      }
    }
  });

  it('DK-02: geometrin är lon/lat inom kommunens område, utan crs-medlem', () => {
    expect(file).not.toHaveProperty('crs');
    for (const p of parks) {
      expect(['Polygon', 'MultiPolygon']).toContain(p.geometry.type);
      for (const c of allCoords(p.geometry.coordinates)) expect(inBbox(c), p.properties.name).toBe(true);
      expect(inBbox(p.properties.center)).toBe(true);
    }
  });

  it('DK-03: varje park har lägesosäkerhet, härkomst och datum för nästa översyn (FV-01)', () => {
    for (const p of parks) {
      const prov = p.properties.provenance;
      expect(prov.positionAccuracyM).toBeGreaterThan(0);
      expect(prov.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(prov.reviewDue > prov.updated).toBe(true);
    }
  });

  it('utbudet använder bara de tio publicerade kategorierna', () => {
    const allowed = new Set(Object.keys(file.method.facilities));
    expect(allowed.size).toBe(10);
    for (const p of parks) for (const f of p.properties.facilities) expect(allowed.has(f), f).toBe(true);
  });

  it('JK-03: databasen är ODbL, med licensfilen bredvid och OpenStreetMap krediterad', () => {
    expect(file.license).toBe('ODbL-1.0');
    expect(file.attribution).toContain('OpenStreetMap');
    expect(existsSync(new URL('../../data/park/LICENSE-ODbL', import.meta.url))).toBe(true);
    for (const p of parks) expect(p.properties.provenance.geometryLicense).toBe('ODbL-1.0');
  });

  it('Wikipedia-text bär alltid sin licens och länk (Bilaga C, CC BY-SA 4.0)', () => {
    for (const p of parks) {
      const w = p.properties.wikipedia;
      if (!w) continue;
      expect(w.license).toBe('CC BY-SA 4.0');
      expect(w.url).toMatch(/^https:\/\/sv\.wikipedia\.org\//);
      expect(w.extract.length).toBeLessThanOrEqual(330);
    }
  });

  it('naturreservat räknas aldrig som park', () => {
    for (const p of parks) expect(p.properties.name).not.toMatch(/naturreservat/i);
    for (const e of file.method.excluded) expect(e.reason).toBeTruthy();
  });

  it('NFK-02: filen håller budgeten för Topp 10-data (40 kB gzip — rå storlek som övre gräns)', () => {
    expect(readFileSync(url).byteLength).toBeLessThan(40 * 1024);
  });
});

describe('formatArea', () => {
  it('hektar med en decimal under 10 ha, hela hektar därefter', () => {
    expect(formatArea(15_483, 'sv-SE')).toBe('1,5 ha');
    expect(formatArea(268_290, 'sv-SE')).toBe('27 ha');
  });

  it('under en hektar i kvadratmeter, avrundat till hundratal', () => {
    expect(formatArea(9_249, 'sv-SE')).toBe('9 200 m²');
    expect(formatArea(5_000, 'sv-SE')).toBe('5 000 m²');
  });
});
