/**
 * Topp 10 parker — datamodell i klienten (Kärnfunktion A, ADR-21).
 *
 * Grunddatan är statisk (`data/park/parker.geojson`) och byggs av `tools/parker_osm.py` från
 * OpenStreetMap, Wikidata och Wikipedia. Rankningen, dess vikter och delbetygen ligger i filen,
 * så panelen kan visa *varför* en park hamnat där den hamnat (DK-05) utan att räkna själv.
 * Inget i den här modulen anropar någon extern tjänst — bara sajtens egen fil.
 */
import { PARKER_URL } from '../config/site.ts';
import { fetchJson } from '../net/fetchJson.ts';

/** Nycklar för "Utbud" — samma tio som i verktyget (FACILITIES). */
export type FacilityKey =
  | 'lekplats'
  | 'toalett'
  | 'dricksvatten'
  | 'utegym'
  | 'grillplats'
  | 'hundrastgard'
  | 'servering'
  | 'konst'
  | 'vatten'
  | 'bollplan';

export type ScorePart = 'utbud' | 'storlek' | 'kandhet' | 'kollektivtrafik';

export interface ParkProps {
  slug: string;
  rank: number;
  name: string;
  /** Punkt garanterat inuti parken (lon, lat) — där symbolen ritas. */
  center: [number, number];
  /** Planärt i SWEREF 99 TM. */
  areaM2: number;
  facilities: FacilityKey[];
  transit: { name: string; kind: 'buss' | 'spårvagn'; distanceM: number } | null;
  wikipedia: { title: string; url: string; extract: string; license: string; licenseUrl: string } | null;
  pageviews12m: number;
  score: number;
  scoreParts: Record<ScorePart, number>;
  links: { osm: string[]; wikidata: string | null };
  provenance: {
    geometrySource: string;
    geometryLicense: string;
    positionAccuracyM: number;
    updated: string;
    reviewDue: string;
  };
}

export type ParkGeometry =
  | { type: 'Polygon'; coordinates: number[][][] }
  | { type: 'MultiPolygon'; coordinates: number[][][][] };

export interface Park {
  id: string;
  geometry: ParkGeometry;
  props: ParkProps;
}

export interface ParkMethod {
  definition: string;
  weights: Record<ScorePart, number>;
  facilities: Record<FacilityKey, string>;
  transit: { fullScoreM: number; zeroScoreM: number };
  pageviewsPeriod: string;
  crs: string;
  candidates: number;
}

export interface ParkData {
  parks: Park[];
  method: ParkMethod;
  runnersUp: Array<{ name: string; score: number }>;
  retrieved: string;
  attribution: string;
}

interface Collection {
  attribution: string;
  retrieved: string;
  method: ParkMethod;
  runnersUp: Array<{ name: string; score: number }>;
  features: Array<{ id: string; geometry: ParkGeometry; properties: ParkProps }>;
}

/** Ordningen delarna visas i — samma som vikterna i metoden. */
export const SCORE_PARTS: readonly ScorePart[] = ['utbud', 'storlek', 'kandhet', 'kollektivtrafik'];

export async function loadParker(signal?: AbortSignal): Promise<ParkData> {
  const c = await fetchJson<Collection>(PARKER_URL, { signal, retries: 1 });
  return {
    parks: c.features.map((f) => ({ id: f.id, geometry: f.geometry, props: f.properties })).sort((a, b) => a.props.rank - b.props.rank),
    method: c.method,
    runnersUp: c.runnersUp,
    retrieved: c.retrieved,
    attribution: c.attribution,
  };
}

/** 12 345 m² → "1,2 ha"; under en hektar i m². */
export function formatArea(m2: number, locale: string): string {
  if (m2 < 10_000) return `${(Math.round(m2 / 100) * 100).toLocaleString(locale)} m²`;
  const ha = m2 / 10_000;
  return `${ha.toLocaleString(locale, { maximumFractionDigits: ha < 10 ? 1 : 0 })} ha`;
}
