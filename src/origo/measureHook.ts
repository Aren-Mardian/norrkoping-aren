/**
 * Verktygslägets mätning går genom sajtens egen, testade kod (ADR-20).
 *
 * Origo räknar som standard längd och area med `ol/sphere` — på en sfär med radien
 * 6 371 008,8 m. I Norrköpings latitud ger det −0,36 % öst–väst (1 000 m blir 996,44 m) och
 * −0,53 % i area. Det klarar kravens procentgränser men inte projektmål M5 (≤ 1 m per km), och
 * det är tio gånger sämre än planärt i SWEREF 99 TM (−0,034 %).
 *
 * Den vendorerade Origo-bundlen är därför byggd med en patch
 * (`tools/origo-patches/0001-matning-via-appens-matfunktion.patch`) som låter Origos alla
 * längd- och areaanrop fråga `globalThis.__ORIGO_MEASURE__` först. Den här modulen sätter den
 * kroken till `planarLengthOf`/`planarAreaOf` i `shared/geo/planar.ts` — samma funktioner som
 * TK-03 testar. Svarar kroken inget (annan projektion, okänd geometrityp) räknar Origo som förut,
 * så patchen kan aldrig göra mätningen sämre än originalet.
 *
 * Projektioner utanför vitlistan (NFK-12) mäts aldrig planärt här: Web Mercator ger `undefined`
 * och faller tillbaka på Origos sfäriska beräkning, som åtminstone inte har Mercators +92 %.
 */
import { MEASURABLE_PROJECTIONS, planarAreaOf, planarLengthOf } from '../../shared/geo/planar.ts';

/** OpenLayers-geometri, avläst utan att bero på någon viss OL-kopia (Origo har sin egen). */
interface OlGeometryLike {
  getType(): string;
  getCoordinates?(): unknown;
}

/** Projektion som OL skickar den: ett Projection-objekt eller en kod. */
type ProjectionLike = string | { getCode(): string } | null | undefined;

export interface MeasureOverride {
  length(geometry: OlGeometryLike, projection: ProjectionLike): number | undefined;
  area(geometry: OlGeometryLike, projection: ProjectionLike): number | undefined;
}

declare global {
  // Kroken som den patchade Origo-bundlen läser. `var` krävs för att den ska hamna på globalThis.
  var __ORIGO_MEASURE__: MeasureOverride | undefined;
}

function codeOf(projection: ProjectionLike): string | null {
  if (typeof projection === 'string') return projection;
  return projection?.getCode() ?? null;
}

/** Läser ut typ och koordinater ur geometrin, eller `null` om det inte går (t.ex. en Circle). */
function asGeometry(geometry: OlGeometryLike): { type: string; coordinates: unknown } | null {
  if (typeof geometry.getCoordinates !== 'function') return null;
  return { type: geometry.getType(), coordinates: geometry.getCoordinates() };
}

export const measureOverride: MeasureOverride = {
  length(geometry, projection) {
    const code = codeOf(projection);
    if (!code || !MEASURABLE_PROJECTIONS.has(code)) return undefined;
    const geom = asGeometry(geometry);
    return (geom && planarLengthOf(geom)) ?? undefined;
  },
  area(geometry, projection) {
    const code = codeOf(projection);
    if (!code || !MEASURABLE_PROJECTIONS.has(code)) return undefined;
    const geom = asGeometry(geometry);
    return (geom && planarAreaOf(geom)) ?? undefined;
  },
};

/** Sätts innan Origo initieras. Idempotent — att öppna verktygen flera gånger byter inget. */
export function installMeasureOverride(): void {
  globalThis.__ORIGO_MEASURE__ = measureOverride;
}
