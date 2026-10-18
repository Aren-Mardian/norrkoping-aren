/**
 * Ett klick på kartan ger exakt ett urval (ADR-21).
 *
 * Före den gemensamma klickhanteraren lyssnade varje lager själv. Ett klick på en park gav då
 * två svar — "park X" från parklagret och "ingenting" från badlagret — och det senare
 * nollställde badplatsen och kunde stänga panelen. Testerna låser fast att det inte kan hända igen.
 */
import { describe, expect, it } from 'vitest';
import { createPicker, sameSelection, type PickMapLike, type Selection } from './picker.ts';

type Listener = (e: { pixel: number[]; dragging?: boolean }) => void;

/** Låtsaskarta: varje lager "träffas" om pixeln finns i dess tabell, inom given tolerans. */
function fakeMap(hits: Map<unknown, Array<{ at: number[]; id: string }>>) {
  const listeners: Record<string, Listener[]> = { singleclick: [], pointermove: [] };
  const target = { style: { cursor: '' } } as unknown as HTMLElement;
  const map: PickMapLike = {
    on: (type, l) => void listeners[type]!.push(l),
    un: (type, l) => {
      listeners[type] = listeners[type]!.filter((x) => x !== l);
    },
    forEachFeatureAtPixel(pixel, callback, { layerFilter, hitTolerance }) {
      for (const [layer, features] of hits) {
        if (!layerFilter(layer)) continue;
        for (const f of features) {
          if (Math.hypot(f.at[0]! - pixel[0]!, f.at[1]! - pixel[1]!) <= hitTolerance) {
            return callback({ getId: () => f.id });
          }
        }
      }
      return undefined;
    },
    getTargetElement: () => target,
  };
  return {
    map,
    target,
    click: (pixel: number[]) => listeners['singleclick']!.forEach((l) => l({ pixel })),
    move: (pixel: number[], dragging = false) => listeners['pointermove']!.forEach((l) => l({ pixel, dragging })),
    count: () => listeners['singleclick']!.length + listeners['pointermove']!.length,
  };
}

const BAD = { name: 'badlager' };
const PARK = { name: 'parklager' };

function setup() {
  const hits = new Map<unknown, Array<{ at: number[]; id: string }>>([
    [BAD, [{ at: [100, 100], id: 'lindo' }]],
    [PARK, [{ at: [100, 100], id: 'folkparken' }, { at: [300, 300], id: 'stromparken' }]],
  ]);
  const fake = fakeMap(hits);
  const picker = createPicker(fake.map, [
    { kind: 'bad', layer: BAD, hitTolerance: 12 },
    { kind: 'park', layer: PARK, hitTolerance: 12 },
  ]);
  const selected: Array<Selection | null> = [];
  const hovered: Array<Selection | null> = [];
  picker.onSelect((s) => selected.push(s));
  picker.onHover((s) => hovered.push(s));
  return { fake, picker, selected, hovered };
}

describe('createPicker', () => {
  it('ett klick ger exakt ett svar', () => {
    const { fake, selected } = setup();
    fake.click([300, 300]);
    expect(selected).toEqual([{ kind: 'park', id: 'stromparken' }]);
  });

  it('där lagren överlappar vinner det översta — badplatsen ligger över parken', () => {
    const { fake, selected } = setup();
    fake.click([100, 100]);
    expect(selected).toEqual([{ kind: 'bad', id: 'lindo' }]);
  });

  it('klick på tom karta ger null, en gång', () => {
    const { fake, selected } = setup();
    fake.click([600, 600]);
    expect(selected).toEqual([null]);
  });

  it('träffytan är generös för klick men snävare för hovring', () => {
    const { fake, selected, hovered } = setup();
    fake.click([310, 300]); // 10 px bort: inom 12
    fake.move([310, 300]); // 10 px bort: utanför 12 − 4
    expect(selected).toEqual([{ kind: 'park', id: 'stromparken' }]);
    expect(hovered).toEqual([]);
  });

  it('hovring meddelas bara när den ändras, och pekaren visar att något går att klicka', () => {
    const { fake, hovered } = setup();
    fake.move([300, 300]);
    fake.move([301, 300]);
    expect(hovered).toEqual([{ kind: 'park', id: 'stromparken' }]);
    expect(fake.target.style.cursor).toBe('pointer');
    fake.move([600, 600]);
    expect(hovered).toEqual([{ kind: 'park', id: 'stromparken' }, null]);
    expect(fake.target.style.cursor).toBe('');
  });

  it('drag räknas inte som hovring', () => {
    const { fake, hovered } = setup();
    fake.move([300, 300], true);
    expect(hovered).toEqual([]);
  });

  it('destroy tar bort lyssnarna från kartan', () => {
    const { fake, picker, selected } = setup();
    expect(fake.count()).toBe(2);
    picker.destroy();
    expect(fake.count()).toBe(0);
    fake.click([300, 300]);
    expect(selected).toEqual([]);
  });
});

describe('sameSelection', () => {
  it('jämför typ och id, och null med null', () => {
    expect(sameSelection(null, null)).toBe(true);
    expect(sameSelection({ kind: 'bad', id: 'a' }, { kind: 'bad', id: 'a' })).toBe(true);
    expect(sameSelection({ kind: 'bad', id: 'a' }, { kind: 'park', id: 'a' })).toBe(false);
    expect(sameSelection({ kind: 'bad', id: 'a' }, null)).toBe(false);
  });
});
