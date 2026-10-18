/**
 * Ett klick på kartan ger exakt ett urval (ADR-21).
 *
 * Kartan har två klickbara lager — badplatser och parker — och två motorer som kan rita dem
 * (vår OpenLayers och Origos kopia, ADR-15). Lyssnade varje lager själv på klick fick ett klick
 * på en park två svar: "park X" från parklagret och "ingenting" från badlagret, som då nollställde
 * badplatsen och kunde stänga panelen. Här finns i stället en lyssnare per karta som frågar
 * lagren i ritordning — översta först — och svarar en gång.
 *
 * Modulen är skriven mot ett injicerat OpenLayers-gränssnitt, precis som lagren, så samma kod
 * används i båda motorerna.
 */

export type PickKind = 'bad' | 'park';

export interface Selection {
  kind: PickKind;
  id: string;
}

export const sameSelection = (a: Selection | null, b: Selection | null): boolean =>
  a === b || (!!a && !!b && a.kind === b.kind && a.id === b.id);

/** Det OpenLayers-gränssnitt som klickhanteringen behöver — uppfyllt av både 'ol' och Origo.ol. */
export interface PickMapLike {
  on(type: 'singleclick' | 'pointermove', listener: (e: { pixel: number[]; dragging?: boolean }) => void): void;
  un(type: 'singleclick' | 'pointermove', listener: (e: { pixel: number[]; dragging?: boolean }) => void): void;
  forEachFeatureAtPixel<T>(
    pixel: number[],
    callback: (f: { getId(): string | number | undefined }) => T,
    options: { layerFilter(l: unknown): boolean; hitTolerance: number },
  ): T | undefined;
  getTargetElement(): HTMLElement;
}

export interface Pickable {
  kind: PickKind;
  layer: unknown;
  /** Träffyta i pixlar runt symbolen — ger ≥ 44 px total yta (NFK-10). */
  hitTolerance: number;
}

export interface Picker {
  onSelect(cb: (selection: Selection | null) => void): void;
  onHover(cb: (selection: Selection | null) => void): void;
  destroy(): void;
}

/**
 * `layers` i ritordning, översta först. Hovring använder en mindre tolerans än klick, så att
 * pekaren inte "fastnar" på en symbol en bit bort.
 */
export function createPicker(map: PickMapLike, layers: readonly Pickable[]): Picker {
  const selectListeners: Array<(s: Selection | null) => void> = [];
  const hoverListeners: Array<(s: Selection | null) => void> = [];
  let hovered: Selection | null = null;

  function hit(pixel: number[], shrink: number): Selection | null {
    for (const p of layers) {
      const id = map.forEachFeatureAtPixel(pixel, (f) => f.getId(), {
        layerFilter: (l) => l === p.layer,
        hitTolerance: Math.max(0, p.hitTolerance - shrink),
      });
      if (id !== undefined) return { kind: p.kind, id: String(id) };
    }
    return null;
  }

  const onClick = (e: { pixel: number[] }): void => {
    const selection = hit(e.pixel, 0);
    for (const cb of selectListeners) cb(selection);
  };

  const onMove = (e: { pixel: number[]; dragging?: boolean }): void => {
    if (e.dragging) return;
    const selection = hit(e.pixel, 4);
    if (sameSelection(selection, hovered)) return;
    hovered = selection;
    map.getTargetElement().style.cursor = selection ? 'pointer' : '';
    for (const cb of hoverListeners) cb(selection);
  };

  map.on('singleclick', onClick);
  map.on('pointermove', onMove);

  return {
    onSelect: (cb) => void selectListeners.push(cb),
    onHover: (cb) => void hoverListeners.push(cb),
    destroy() {
      map.un('singleclick', onClick);
      map.un('pointermove', onMove);
      selectListeners.length = 0;
      hoverListeners.length = 0;
    },
  };
}
