/**
 * Parklagret, skrivet mot ett injicerat OpenLayers — samma mönster som badplatserna (ADR-15,
 * ADR-21). Byggs med vår OpenLayers i normalläget och med Origos kopia i verktygsläget.
 *
 * Två lager:
 *  - **Symboler** (klickbara): en numrerad kvadrat per park, placerad på en punkt som garanterat
 *    ligger inuti parken. Kvadrat i stället för cirkel så att parker och badplatser skiljer sig
 *    i form och inte bara i färg (UX-06). Symboler som skulle överlappa döljs tills man zoomar
 *    in, med högst rankad först (FK-08).
 *  - **Ytor** (inte klickbara, under symbolerna): parkens avgränsning, som bara ritas när parken
 *    är vald eller hovrad. Bakgrundskartan visar redan parkerna gröna; ytan visar *vilken*.
 *
 * Koordinaterna kommer färdiga i EPSG:3006 från anroparen.
 */
import type { OlLayerLike, OlMapLike } from '../bad/layerCore.ts';
import type { Park } from './model.ts';

export interface ParkOlKit {
  Feature: new (opts: { geometry: unknown }) => ParkFeatureLike;
  Point: new (coords: number[]) => unknown;
  Polygon: new (coords: number[][][]) => unknown;
  MultiPolygon: new (coords: number[][][][]) => unknown;
  VectorLayer: new (opts: Record<string, unknown>) => OlLayerLike;
  VectorSource: new (opts?: Record<string, unknown>) => ParkSourceLike;
  Style: new (opts: Record<string, unknown>) => unknown;
  RegularShape: new (opts: Record<string, unknown>) => unknown;
  Fill: new (opts: Record<string, unknown>) => unknown;
  Stroke: new (opts: Record<string, unknown>) => unknown;
  Text: new (opts: Record<string, unknown>) => unknown;
}

interface ParkFeatureLike {
  setId(id: string): void;
  getId(): string | number | undefined;
  set(key: string, value: unknown): void;
  get(key: string): unknown;
  getGeometry(): { getCoordinates(): unknown; getExtent(): number[] } | undefined;
}

interface ParkSourceLike {
  clear(): void;
  addFeatures(features: ParkFeatureLike[]): void;
  getFeatureById(id: string): ParkFeatureLike | null;
}

/** En park med färdiga EPSG:3006-koordinater. */
export interface ParkPlacement {
  park: Park;
  center: number[];
  area: { type: 'Polygon'; coordinates: number[][][] } | { type: 'MultiPolygon'; coordinates: number[][][][] };
}

export interface ParkLayerCore {
  /** Det klickbara lagret — det enda `map/picker.ts` ska fråga. */
  markers: OlLayerLike;
  setParks(parks: readonly ParkPlacement[]): void;
  setSelected(id: string | null): void;
  setHover(id: string | null): void;
  getCoordinates(id: string): number[] | undefined;
  /** Parkens utbredning [minX, minY, maxX, maxY] — för att passa in den i kartan. */
  getExtent(id: string): number[] | undefined;
  destroy(): void;
}

function token(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/**
 * `attribution` visas i kartans attributionsrad så länge lagret syns — geometrin kommer från
 * OpenStreetMap och ODbL kräver erkännande (JK-02, JK-03).
 */
export function createParkLayerCore(ol: ParkOlKit, map: OlMapLike, attribution: string): ParkLayerCore {
  const markerSource = new ol.VectorSource({ attributions: attribution });
  const areaSource = new ol.VectorSource();
  let selectedId: string | null = null;
  let hoverId: string | null = null;
  const markerCache = new Map<string, unknown[]>();
  let areaStyles: { sel: unknown[]; hov: unknown[] } | null = null;

  const stateOf = (id: string | number | undefined): 'sel' | 'hov' | 'idle' =>
    id === selectedId ? 'sel' : id === hoverId ? 'hov' : 'idle';

  function markerStyle(feature: ParkFeatureLike): unknown[] {
    const rank = feature.get('rank') as number;
    const state = stateOf(feature.getId());
    const key = `${rank}|${state}`;
    const cached = markerCache.get(key);
    if (cached) return cached;
    const size = state === 'sel' ? 16 : state === 'hov' ? 14 : 12;
    const styles = [
      new ol.Style({
        image: new ol.RegularShape({
          points: 4,
          radius: size,
          angle: Math.PI / 4, // fyrkant med raka sidor
          fill: new ol.Fill({ color: token('--c-park', '#2e7d32') }),
          stroke: new ol.Stroke({ color: token('--c-surface', '#fff'), width: state === 'sel' ? 3 : 2 }),
        }),
        text: new ol.Text({
          text: String(rank),
          font: `bold ${state === 'sel' ? 14 : 12}px system-ui, sans-serif`,
          fill: new ol.Fill({ color: token('--c-park-contrast', '#fff') }),
        }),
        // Deklutter ger företräde åt den som ritas först, alltså lägst zIndex: vald park först,
        // sedan hovrad, sedan i rangordning. Etta döljs aldrig av tia, och en vald park aldrig alls.
        zIndex: state === 'sel' ? -2 : state === 'hov' ? -1 : rank,
      }),
    ];
    markerCache.set(key, styles);
    return styles;
  }

  function areaStyle(feature: ParkFeatureLike): unknown[] {
    const state = stateOf(feature.getId());
    if (state === 'idle') return [];
    areaStyles ??= {
      sel: [
        new ol.Style({
          fill: new ol.Fill({ color: token('--c-park-area', 'rgba(46,125,50,0.18)') }),
          stroke: new ol.Stroke({ color: token('--c-park', '#2e7d32'), width: 3 }),
        }),
      ],
      hov: [new ol.Style({ stroke: new ol.Stroke({ color: token('--c-park', '#2e7d32'), width: 2, lineDash: [6, 4] }) })],
    };
    return state === 'sel' ? areaStyles.sel : areaStyles.hov;
  }

  const areas = new ol.VectorLayer({
    source: areaSource,
    style: (f: ParkFeatureLike) => areaStyle(f),
    zIndex: 18,
    name: 'parker-ytor',
    title: 'Parkernas ytor',
    group: 'none',
  });
  const markers = new ol.VectorLayer({
    source: markerSource,
    style: (f: ParkFeatureLike) => markerStyle(f),
    zIndex: 19, // under badplatserna (20): de är färre och mindre, och får inte skymmas
    // Åtta av tio parker ligger i centralorten och skulle staplas på varandra vid startzoom
    // (FK-08). Överlappande symboler döljs tills man zoomar in. Bara parkerna — badplatsernas
    // varningar får aldrig döljas (FK-17), så det lagret dekluttras inte.
    declutter: 'parker',
    updateWhileAnimating: false,
    updateWhileInteracting: false,
    name: 'parker',
    title: 'Topp 10 parker',
    group: 'none',
  });
  map.addLayer(areas);
  map.addLayer(markers);

  const redraw = (): void => {
    markers.changed();
    areas.changed();
  };

  return {
    markers,
    setParks(parks) {
      markerSource.clear();
      areaSource.clear();
      markerSource.addFeatures(
        parks.map(({ park, center }) => {
          const f = new ol.Feature({ geometry: new ol.Point(center) });
          f.setId(park.id);
          f.set('rank', park.props.rank);
          f.set('name', park.props.name);
          return f;
        }),
      );
      areaSource.addFeatures(
        parks.map(({ park, area }) => {
          const geometry =
            area.type === 'Polygon' ? new ol.Polygon(area.coordinates) : new ol.MultiPolygon(area.coordinates);
          const f = new ol.Feature({ geometry });
          f.setId(park.id);
          return f;
        }),
      );
      markerCache.clear();
      areaStyles = null;
    },
    setSelected(id) {
      selectedId = id;
      redraw();
    },
    setHover(id) {
      hoverId = id;
      redraw();
    },
    getCoordinates(id) {
      return markerSource.getFeatureById(id)?.getGeometry()?.getCoordinates() as number[] | undefined;
    },
    getExtent(id) {
      return areaSource.getFeatureById(id)?.getGeometry()?.getExtent();
    },
    destroy() {
      map.removeLayer(markers);
      map.removeLayer(areas);
    },
  };
}
