/**
 * Parklagret på vår egen OpenLayers-karta. All logik ligger i layerCore.ts; här kopplas våra
 * importer in, och parkernas lon/lat räknas om till EPSG:3006 en gång. Samma omräknade data
 * lämnas till verktygsläget, så Origo aldrig behöver göra om den (ADR-21).
 */
import Feature from 'ol/Feature';
import type OlMap from 'ol/Map';
import { MultiPolygon, Point, Polygon } from 'ol/geom';
import VectorLayer from 'ol/layer/Vector';
import { fromLonLat } from 'ol/proj';
import VectorSource from 'ol/source/Vector';
import Fill from 'ol/style/Fill';
import RegularShape from 'ol/style/RegularShape';
import Stroke from 'ol/style/Stroke';
import Style from 'ol/style/Style';
import Text from 'ol/style/Text';
import type { OlMapLike } from '../bad/layerCore.ts';
import { EPSG_3006 } from '../geo/olProjections.ts';
import { t } from '../i18n/index.ts';
import { createParkLayerCore, type ParkLayerCore, type ParkOlKit, type ParkPlacement } from './layerCore.ts';
import type { Park } from './model.ts';

export const OWN_PARK_KIT = {
  Feature,
  Point,
  Polygon,
  MultiPolygon,
  VectorLayer,
  VectorSource,
  Style,
  RegularShape,
  Fill,
  Stroke,
  Text,
} as unknown as ParkOlKit;

const toXY = (c: number[]): number[] => fromLonLat(c, EPSG_3006);

/** Lon/lat → EPSG:3006 för symbolens punkt och parkens yta. */
export function placeParks(parks: readonly Park[]): ParkPlacement[] {
  return parks.map((park) => ({
    park,
    center: toXY(park.props.center),
    area:
      park.geometry.type === 'Polygon'
        ? { type: 'Polygon', coordinates: park.geometry.coordinates.map((ring) => ring.map(toXY)) }
        : {
            type: 'MultiPolygon',
            coordinates: park.geometry.coordinates.map((poly) => poly.map((ring) => ring.map(toXY))),
          },
  }));
}

export function createParkLayer(map: OlMap): ParkLayerCore {
  return createParkLayerCore(OWN_PARK_KIT, map as unknown as OlMapLike, t('attribution.parker'));
}
