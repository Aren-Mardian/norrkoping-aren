/**
 * Sidans entry. Håll den här vägen lätt (A4, NFK-02): inga tunga bibliotek utöver
 * OpenLayers-kärnan och proj4 — Origo hämtas först när användaren öppnar verktygen (ADR-15).
 *
 * Ordning: karta först (LCP), sedan grunddatan för badplatser och parker (statiska filer), sedan
 * badvattenstatus från edge (IK-02). Väder hämtas först när en plats öppnas (FK-18).
 *
 * Badplatser och parker delar en panel med två flikar och ett gemensamt urval (ADR-21): ett
 * klick på kartan väljer exakt en sak — en badplats, en park eller ingenting.
 */
import 'ol/ol.css';
import './style.css';
import './panel.css';
import { createBadLayer, toXY } from './bad/layer.ts';
import { loadBadplatser, loadStatus, merge, type BadData } from './bad/model.ts';
import { createPanel } from './bad/panel.ts';
import { IS_DEV, LM_ENABLED } from './config/site.ts';
import { initI18n, t } from './i18n/index.ts';
import { createMap } from './map/createMap.ts';
import { createPicker, type PickMapLike, type Selection } from './map/picker.ts';
import { createPlatsmarkor } from './map/platsmarkor.ts';
import { createParkLayer, placeParks } from './park/layer.ts';
import type { ParkPlacement } from './park/layerCore.ts';
import { loadParker } from './park/model.ts';
import { createParkPanel } from './park/panel.ts';
import { createSok } from './sok/panel.ts';
import { fillFooterFacts, placeFooter } from './ui/chrome.ts';
import { showDevBanner, showMapStatus } from './ui/notices.ts';
import { createPanelTabs } from './ui/panelTabs.ts';
import { initSidor } from './ui/sidor.ts';
import { createToolsController } from './ui/toolsToggle.ts';

initI18n();
fillFooterFacts();
placeFooter(document.getElementById('panel-body'));
// Om projektet, Källor och licenser, Integritet — texterna hämtas först vid klick (ADR-19).
initSidor();

const target = document.getElementById('map');
if (!target) throw new Error('Kartcontainern #map saknas i dokumentet');

const app = createMap(target);
// Felsökningshandtag lokalt — aldrig i produktion.
if (IS_DEV) (window as unknown as { __app?: unknown }).__app = app;

// FK-33: utvecklingsbanner bara lokalt. I produktion är saknat appkonto ingen nyhet för
// besökaren — flygbildsknappen är avstängd, inget mer.
if (IS_DEV && !LM_ENABLED) showDevBanner(t('dev.noToken'));

// NFK-25: saknas den självhostade bakgrundskartan (eller slutar den svara) visas OSM med notis.
app.basemaps.onTopoFailure((reason) => {
  if (IS_DEV && reason === 'missing') showDevBanner(t('dev.noTiles'));
  showMapStatus(t('map.status.fallback'));
});

// Flygbilden går via proxyn och kan sakna appkonto på servern — då sägs det rakt ut (ADR-16).
app.basemaps.onOrtoFailure(() => showMapStatus(t('map.status.ortoFailed')));

// ── Verktygsläget: Origo i samma kartruta, på begäran (ADR-15) ────────────────
const tools = createToolsController({
  ownMap: app,
  mount: document.getElementById('origo-mount'),
  mapElement: target,
  toggle: document.getElementById('verktyg-toggle'),
  hojdToggle: document.getElementById('hojd-toggle'),
  status: document.getElementById('tools-status'),
  onBasemapFailure: () => showMapStatus(t('map.status.fallback')),
});

// ── Ortnamnssök (FK-32) + markhöjd (IK-08) ────────────────────────────────────
// Sökrutan ligger över kartan och styr den karta som är aktiv; motorn och indexet hämtas
// först när användaren söker (TK-05).
const sokHost = document.getElementById('sok-host');
if (sokHost) {
  const markor = createPlatsmarkor(app.map, sokHost.parentElement ?? sokHost);
  createSok(sokHost, {
    onPick(traff) {
      const xy = [traff.e, traff.n];
      tools.zoomTo(xy, 11);
      // Nålen ritas i vår egen karta; i verktygsläget centreras kartan och kortet visar
      // koordinater och höjd — Origo har sina egna sätt att peka ut en punkt.
      markor.show(traff);
    },
  });
}

// ── Badplatser och parker (Kärnfunktion B och A) ──────────────────────────────
const panelEl = document.getElementById('panel');
if (panelEl) {
  const panel = createPanelTabs({
    panel: panelEl,
    handle: document.getElementById('panel-handle') as HTMLButtonElement | null,
    closeButton: document.getElementById('panel-close') as HTMLButtonElement | null,
    // Desktop: kartan krymper eller växer när panelen öppnas och stängs.
    onLayout: () => tools.refresh(),
  });

  // Parkerna läggs till först och ritas under badplatserna (zIndex 19 mot 20).
  const parkLayer = createParkLayer(app.map);
  const badLayer = createBadLayer(app.map);
  // Ett klick ger ett urval. Badplatserna ligger överst och frågas först (ADR-21).
  const picker = createPicker(app.map as unknown as PickMapLike, [
    { kind: 'bad', layer: badLayer.layer, hitTolerance: 12 },
    { kind: 'park', layer: parkLayer.markers, hitTolerance: 12 },
  ]);

  let badData: BadData | null = null;
  let parkPlacements: ParkPlacement[] = [];
  let selection: Selection | null = null;
  /** Läser urvalet som det är *nu* — inne i asynkrona flöden ser TypeScript inte select():s ändringar. */
  const currentSelection = (): Selection | null => selection;

  const badPanel = createPanel(panelEl, {
    onSelect: (id) => select(id ? { kind: 'bad', id } : null),
    onHover: (id) => setHover(id ? { kind: 'bad', id } : null),
  });
  const parkPanel = createParkPanel(panelEl, {
    onSelect: (id) => select(id ? { kind: 'park', id } : null),
    onHover: (id) => setHover(id ? { kind: 'park', id } : null),
  });

  function setHover(next: Selection | null): void {
    badLayer.setHover(next?.kind === 'bad' ? next.id : null);
    parkLayer.setHover(next?.kind === 'park' ? next.id : null);
    tools.setHover(next);
  }

  /** Ett urval åt gången, i båda kartorna och båda listorna. */
  function select(next: Selection | null): void {
    selection = next;
    const bad = next?.kind === 'bad' ? next.id : null;
    const park = next?.kind === 'park' ? next.id : null;
    badLayer.setSelected(bad);
    parkLayer.setSelected(park);
    tools.setSelected(next);
    badPanel.setSelected(bad);
    parkPanel.setSelected(park);
    if (!next) return;

    // Det valda ska synas i panelen — öppna den på rätt flik om den är stängd eller visar en annan.
    if (!panel.isOpen() || panel.current() !== next.kind) panel.open(next.kind);
    // På mobil täcker panelen kartans nederkant; centrera i den del som syns.
    const inset = panel.bottomInset(target!.clientHeight);
    if (next.kind === 'bad') {
      const xy = badLayer.getCoordinates(next.id);
      // LM-nivå 11 (~10 m/px) — badplatsen och dess närmaste omgivning.
      if (xy) tools.zoomTo(xy, 11, inset);
    } else {
      // En park passas in efter sin egen yta, oavsett om den är 0,5 eller 50 hektar.
      const extent = parkLayer.getExtent(next.id);
      if (extent) tools.fitTo(extent, inset);
    }
  }

  picker.onSelect(select);
  picker.onHover((s) => {
    badPanel.setHover(s?.kind === 'bad' ? s.id : null);
    parkPanel.setHover(s?.kind === 'park' ? s.id : null);
  });
  tools.onMapSelect(select);
  tools.onMapHover((s) => {
    badPanel.setHover(s?.kind === 'bad' ? s.id : null);
    parkPanel.setHover(s?.kind === 'park' ? s.id : null);
  });

  // Verktygsläget får samma badplatser, parker och markering som vår karta.
  tools.onReady((handle) => {
    if (badData) handle.setSites(toXY(badData.sites));
    handle.setParks(parkPlacements);
    handle.setSelected(selection);
  });

  // Escape (UX-03): stäng först en öppen detaljvy, sedan panelen. Lyssnar på hela dokumentet —
  // den som just klickat på en symbol har fokus på kartan, inte i panelen. Sökrutan använder
  // Escape för att tömma fältet och dialogerna för att stänga sig; dem lämnar vi i fred.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !panel.isOpen()) return;
    const from = e.target instanceof Element ? e.target : null;
    if (from?.closest('#sok-host, dialog[open]')) return;
    if (selection && selection.kind === panel.current()) select(null);
    else panel.close();
  });

  const setCount = (id: string, n: number): void => {
    const node = document.getElementById(id);
    if (node) node.textContent = String(n);
  };

  void (async () => {
    try {
      const collection = await loadBadplatser();
      const render = (next: BadData): void => {
        badData = next;
        badLayer.setSites(next.sites);
        tools.setSites(toXY(next.sites));
        badPanel.render(next);
        setCount('rail-bad-count', next.sites.length);
      };
      render(merge(collection, null));
      // Status i ett andra steg: listan syns direkt, statusen fylls på (A4).
      render(merge(collection, await loadStatus()));
      // Är en badplats redan öppen: fyll på dess detaljvy med statusen — utan att zooma om.
      const open = currentSelection();
      if (open?.kind === 'bad') badPanel.setSelected(open.id);
    } catch {
      showMapStatus(t('bad.status.unavailable'));
    }
  })();

  void (async () => {
    try {
      const data = await loadParker();
      parkPlacements = placeParks(data.parks);
      parkLayer.setParks(parkPlacements);
      tools.setParks(parkPlacements);
      parkPanel.render(data);
      setCount('rail-park-count', data.parks.length);
    } catch {
      // NFK-25: badplatserna och kartan fungerar utan parkerna — säg det i fliken, inte som larm.
      parkPanel.showError();
    }
  })();
}
