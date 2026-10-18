/**
 * FK-24 — Areamätning mot kontrollpolygon, och geometrityperna som verktygsläget mäter.
 *
 * Kontrollpolygonen är en kvadrat på exakt 1 000 × 1 000 m i SWEREF 99 TM över Norrköpings
 * centrum (E 568 000–569 000, N 6 494 000–6 495 000). Referensarean är polygonens hörn
 * omräknade till lon/lat och mätta geodetiskt på GRS80 med PROJ (pyproj 3.8.0, PROJ 9.8.1,
 * Geod.polygon_area_perimeter): **1 000 685,314 m²**. Planärt i 3006 blir arean 1 000 000 m²,
 * alltså −0,0685 % — skalfaktorn i kvadrat (Bilaga B.4). Origos sfäriska beräkning, som
 * verktygsläget använde före ADR-20, ger cirka −0,53 %.
 */
import { describe, expect, it } from 'vitest';
import { planarArea, planarAreaOf, planarLength, planarLengthOf, type XY } from './planar.ts';

const GEODETIC_REFERENCE_M2 = 1_000_685.314;

const SQUARE: XY[] = [
  [568_000, 6_494_000],
  [569_000, 6_494_000],
  [569_000, 6_495_000],
  [568_000, 6_495_000],
  [568_000, 6_494_000],
];

const HOLE: XY[] = [
  [568_400, 6_494_400],
  [568_600, 6_494_400],
  [568_600, 6_494_600],
  [568_400, 6_494_600],
  [568_400, 6_494_400],
];

describe('FK-24 kontrollpolygon 1 km²', () => {
  it('planär area i EPSG:3006 är exakt 1 000 000 m²', () => {
    expect(planarArea([SQUARE])).toBeCloseTo(1_000_000, 6);
  });

  it('avviker −0,0685 % från PROJ:s geodetiska referens, långt inom kravets 1 %', () => {
    const deviation = planarArea([SQUARE]) / GEODETIC_REFERENCE_M2 - 1;
    expect(deviation).toBeCloseTo(-0.000685, 5);
    expect(Math.abs(deviation)).toBeLessThan(0.01);
  });

  it('ringens riktning spelar ingen roll', () => {
    expect(planarArea([[...SQUARE].reverse()])).toBeCloseTo(1_000_000, 6);
  });

  it('hål dras av från den yttre ringen, oavsett hålets riktning', () => {
    expect(planarArea([SQUARE, HOLE])).toBeCloseTo(960_000, 6);
    expect(planarArea([SQUARE, [...HOLE].reverse()])).toBeCloseTo(960_000, 6);
  });

  it('öppen ring (utan upprepad startpunkt) ger samma area som stängd', () => {
    expect(planarArea([SQUARE.slice(0, 4)])).toBeCloseTo(1_000_000, 6);
  });
});

describe('geometrityper som verktygsläget mäter', () => {
  it('LineString och LinearRing mäts som bruten linje', () => {
    const line: XY[] = [
      [0, 0],
      [300, 400],
      [300, 1_400],
    ];
    expect(planarLengthOf({ type: 'LineString', coordinates: line })).toBe(1_500);
    expect(planarLengthOf({ type: 'LinearRing', coordinates: SQUARE })).toBeCloseTo(4_000, 6);
  });

  it('MultiLineString summerar sina delar', () => {
    const parts: XY[][] = [
      [
        [0, 0],
        [1_000, 0],
      ],
      [
        [0, 0],
        [0, 250],
      ],
    ];
    expect(planarLengthOf({ type: 'MultiLineString', coordinates: parts })).toBe(1_250);
  });

  it('Polygon och MultiPolygon mäts som area', () => {
    expect(planarAreaOf({ type: 'Polygon', coordinates: [SQUARE, HOLE] })).toBeCloseTo(960_000, 6);
    expect(planarAreaOf({ type: 'MultiPolygon', coordinates: [[SQUARE], [HOLE]] })).toBeCloseTo(1_040_000, 6);
  });

  it('typer utan längd respektive area ger null — då räknar Origo själv', () => {
    expect(planarLengthOf({ type: 'Point', coordinates: [0, 0] })).toBeNull();
    expect(planarLengthOf({ type: 'Polygon', coordinates: [SQUARE] })).toBeNull();
    expect(planarAreaOf({ type: 'LineString', coordinates: SQUARE })).toBeNull();
    expect(planarAreaOf({ type: 'Circle', coordinates: [0, 0] })).toBeNull();
  });

  it('segmentens längder summerar till hela linjens — etiketterna i kartan går ihop', () => {
    const line: XY[] = [
      [568_000, 6_494_000],
      [568_640, 6_494_480],
      [569_000, 6_495_000],
    ];
    const segments = [planarLength(line.slice(0, 2)), planarLength(line.slice(1, 3))];
    expect(segments[0]! + segments[1]!).toBeCloseTo(planarLength(line), 9);
  });
});
