/**
 * Planär längd och area, och vitlistan över projektioner där de är godkända (NFK-12).
 *
 * Det här är **den kod som mäter på sajten**. Verktygslägets mätkontroll (Origo) anropar den via
 * `src/origo/measureHook.ts` och en patch i Origos bygge (ADR-20) — tidigare räknade Origo på en
 * sfär och gav −0,36 % öst–väst. Testerna i measure.test.ts och planar.test.ts testar därmed
 * samma funktioner som besökaren kör (TK-03).
 *
 * Egen modul **utan beroenden** — precis som crs.ts — så att verktygsläget kan mäta utan att
 * dra in proj4 (42 kB gzip) via measure.ts.
 */
import { EPSG_3006 } from './crs.ts';

export type XY = readonly [number, number];

/**
 * Projektioner där planär längd/area är godkänd. Sedan ADR-18 är det bara SWEREF 99 TM —
 * sajtens enda referenssystem. Web Mercator finns medvetet inte med (NFK-12).
 */
export const MEASURABLE_PROJECTIONS: ReadonlySet<string> = new Set([EPSG_3006]);

export class ProjectionNotMeasurableError extends Error {
  constructor(public readonly projection: string) {
    super(
      `Mätning i ${projection} är inte tillåten (NFK-12). Använd ${EPSG_3006} eller geodetisk beräkning.`,
    );
    this.name = 'ProjectionNotMeasurableError';
  }
}

/** Planär längd av en bruten linje i godtyckliga projicerade enheter. Ingen kontroll — se measureLength. */
export function planarLength(coords: readonly XY[]): number {
  let sum = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    if (!a || !b) continue;
    sum += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return sum;
}

/**
 * Planär area av en polygon given som ringar — yttre ring först, därefter hål — med
 * skosnöresformeln. Ringarnas orientering spelar ingen roll: varje rings belopp räknas, och
 * hålen dras av från den yttre.
 */
export function planarArea(rings: readonly (readonly XY[])[]): number {
  let total = 0;
  rings.forEach((ring, i) => {
    let twice = 0;
    for (let j = 0; j < ring.length; j++) {
      const a = ring[j];
      const b = ring[(j + 1) % ring.length];
      if (!a || !b) continue;
      twice += a[0] * b[1] - b[0] * a[1];
    }
    const area = Math.abs(twice) / 2;
    total += i === 0 ? area : -area;
  });
  return Math.max(0, total);
}

/** Geometri i GeoJSON-form: typ och koordinater. OpenLayers geometrier har samma två delar. */
export interface GeometryLike {
  type: string;
  coordinates: unknown;
}

/**
 * Planär längd av en linjegeometri, eller `null` om typen inte har någon längd. Samma typer som
 * Origo mäter: LineString, LinearRing och MultiLineString.
 */
export function planarLengthOf(geometry: GeometryLike): number | null {
  switch (geometry.type) {
    case 'LineString':
    case 'LinearRing':
      return planarLength(geometry.coordinates as readonly XY[]);
    case 'MultiLineString':
      return (geometry.coordinates as readonly (readonly XY[])[]).reduce((sum, line) => sum + planarLength(line), 0);
    default:
      return null;
  }
}

/** Planär area av en ytgeometri, eller `null` om typen inte har någon area (Polygon, MultiPolygon). */
export function planarAreaOf(geometry: GeometryLike): number | null {
  switch (geometry.type) {
    case 'Polygon':
      return planarArea(geometry.coordinates as readonly (readonly XY[])[]);
    case 'MultiPolygon':
      return (geometry.coordinates as readonly (readonly (readonly XY[])[])[]).reduce(
        (sum, polygon) => sum + planarArea(polygon),
        0,
      );
    default:
      return null;
  }
}
