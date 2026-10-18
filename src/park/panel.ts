/**
 * Parkpanelen — Topp 10 parker (Kärnfunktion A, ADR-21).
 *
 * Lista i rangordning (FK-08, FK-09), detaljvy med beskrivning, utbud, kollektivtrafik och
 * väder (FK-10), motivering i form av delbetygen (FK-12) och metoden förklarad på plats
 * (DK-05) — samma upplägg som badplatserna, så att den som lärt sig den ena kan den andra.
 * Listan innehåller samma uppgifter som kartan (NFK-09).
 *
 * Ingen mallmotor: DOM byggs med textContent, ingen sträng ur datan går genom innerHTML.
 */
import { LOCALE, t } from '../i18n/index.ts';
import { appendWeather } from '../ui/weather.ts';
import { type Park, type ParkData, SCORE_PARTS, formatArea } from './model.ts';

export interface ParkPanelHandlers {
  onSelect(id: string | null): void;
  onHover(id: string | null): void;
}

export interface ParkPanel {
  render(data: ParkData): void;
  setSelected(id: string | null): void;
  setHover(id: string | null): void;
  /** Laddningen misslyckades — säg det i panelen i stället för att lämna den tom (NFK-25). */
  showError(): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};

function fmtDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });
}

const fmtInt = (n: number): string => n.toLocaleString(LOCALE);

function transitText(park: Park): string | null {
  const tr = park.props.transit;
  if (!tr) return null;
  return t('park.transit.value')
    .replace('{kind}', t(`park.transit.${tr.kind === 'spårvagn' ? 'tram' : 'bus'}`))
    .replace('{name}', tr.name)
    .replace('{m}', fmtInt(tr.distanceM));
}

export function createParkPanel(root: HTMLElement, handlers: ParkPanelHandlers): ParkPanel {
  let data: ParkData | null = null;
  let selectedId: string | null = null;
  let weatherAbort: AbortController | null = null;

  const meta = root.querySelector<HTMLElement>('#park-meta')!;
  const list = root.querySelector<HTMLOListElement>('#park-list')!;
  const method = root.querySelector<HTMLElement>('#park-method')!;
  const detail = root.querySelector<HTMLElement>('#park-detail')!;
  const scroller = document.getElementById('panel-body');

  const selectedPark = (): Park | undefined => (selectedId ? data?.parks.find((p) => p.id === selectedId) : undefined);

  function syncVisibility(): void {
    const open = selectedPark() !== undefined;
    detail.hidden = !open;
    list.hidden = open;
    method.hidden = open || !data;
  }

  const fmtScore = (score: number): string => score.toLocaleString(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  function card(park: Park): HTMLLIElement {
    const p = park.props;
    const li = el('li', `park${park.id === selectedId ? ' is-selected' : ''}`);
    li.dataset['id'] = park.id;
    const btn = el('button', 'park__btn');
    btn.type = 'button';
    btn.setAttribute('aria-label', `${t('park.rankLabel').replace('{n}', String(p.rank))}: ${p.name}, ${formatArea(p.areaM2, LOCALE)}`);

    const head = el('div', 'park__head');
    head.appendChild(el('span', 'park__rank', String(p.rank)));
    const names = el('div', 'park__names');
    names.appendChild(el('span', 'park__name', p.name));
    const facts = [formatArea(p.areaM2, LOCALE)];
    if (p.facilities.length > 0) facts.push(t('park.facilityCount').replace('{n}', String(p.facilities.length)));
    names.appendChild(el('span', 'park__sub', facts.join(' · ')));
    head.appendChild(names);
    head.appendChild(el('span', 'park__score', fmtScore(p.score)));
    btn.appendChild(head);

    const tr = transitText(park);
    if (tr) btn.appendChild(el('p', 'park__transit', tr));

    btn.addEventListener('click', () => handlers.onSelect(park.id));
    btn.addEventListener('mouseenter', () => handlers.onHover(park.id));
    btn.addEventListener('mouseleave', () => handlers.onHover(null));
    btn.addEventListener('focus', () => handlers.onHover(park.id));
    btn.addEventListener('blur', () => handlers.onHover(null));
    li.appendChild(btn);
    return li;
  }

  function renderMeta(): void {
    meta.replaceChildren();
    if (!data) return;
    meta.appendChild(el('span', undefined, t('park.meta').replace('{n}', String(data.method.candidates))));
    const src = el('span', 'meta__source', t('park.source.short'));
    src.title = t('park.source.how');
    meta.appendChild(src);
  }

  /** Metoden på plats (DK-05): definition, vikter och vilka som hamnade närmast utanför. */
  function renderMethod(): void {
    method.replaceChildren();
    if (!data) return;
    const m = data.method;
    const d = el('details', 'top3__method');
    d.appendChild(el('summary', undefined, t('park.method.title')));
    d.appendChild(el('p', undefined, t('park.method.intro').replace('{n}', String(m.candidates))));
    const ul = el('ul', 'park__weights');
    for (const part of SCORE_PARTS) {
      const li = el('li');
      li.appendChild(el('strong', undefined, `${Math.round(m.weights[part] * 100)} % ${t(`park.part.${part}`)}`));
      li.appendChild(document.createTextNode(` — ${t(`park.part.${part}.how`)}`));
      ul.appendChild(li);
    }
    d.appendChild(ul);
    d.appendChild(el('p', undefined, t('park.method.facilities').replace('{list}', Object.values(m.facilities).join(', '))));
    d.appendChild(el('p', undefined, t('park.method.crs')));
    if (data.runnersUp.length > 0) {
      const names = data.runnersUp.map((r) => `${r.name} (${fmtScore(r.score)})`).join(', ');
      d.appendChild(el('p', undefined, t('park.method.runnersUp').replace('{list}', names)));
    }
    method.appendChild(d);
  }

  function renderList(): void {
    list.replaceChildren();
    if (!data) return;
    for (const park of data.parks) list.appendChild(card(park));
    syncVisibility();
  }

  function scoreBars(park: Park): HTMLElement {
    const wrap = el('div', 'scorebars');
    for (const part of SCORE_PARTS) {
      const value = park.props.scoreParts[part];
      const row = el('div', 'scorebar');
      row.appendChild(el('span', 'scorebar__label', t(`park.part.${part}`)));
      const track = el('span', 'scorebar__track');
      track.setAttribute('aria-hidden', 'true');
      const fill = el('span', 'scorebar__fill');
      // Bredden är ett tal ur datan, inte en sträng — och sätts via CSSOM, så CSP:n behöver inget
      // undantag för inline-stilar (NFK-16).
      fill.style.width = `${Math.max(0, Math.min(100, value))}%`;
      track.appendChild(fill);
      row.appendChild(track);
      row.appendChild(el('span', 'scorebar__value', `${Math.round(value)}/100`));
      wrap.appendChild(row);
    }
    return wrap;
  }

  function renderDetail(park: Park): void {
    weatherAbort?.abort();
    weatherAbort = new AbortController();
    const p = park.props;
    detail.replaceChildren();

    const back = el('button', 'detail__back', t('park.detail.back'));
    back.type = 'button';
    back.addEventListener('click', () => handlers.onSelect(null));
    detail.appendChild(back);
    detail.appendChild(el('h3', 'detail__title', p.name));
    detail.appendChild(
      el('p', 'detail__sub', `${t('park.rankLabel').replace('{n}', String(p.rank))} · ${formatArea(p.areaM2, LOCALE)}`),
    );

    // Beskrivning från Wikipedia, med licens och länk i själva textstycket (Bilaga C, CC BY-SA 4.0).
    if (p.wikipedia) {
      const fig = el('figure', 'park__about');
      const quote = el('blockquote', undefined, p.wikipedia.extract);
      quote.cite = p.wikipedia.url;
      fig.appendChild(quote);
      const cap = el('figcaption');
      const a = el('a', undefined, t('park.wiki.source').replace('{title}', p.wikipedia.title));
      a.href = p.wikipedia.url;
      a.target = '_blank';
      a.rel = 'noopener';
      cap.appendChild(a);
      cap.appendChild(document.createTextNode(' · '));
      const lic = el('a', undefined, p.wikipedia.license);
      lic.href = p.wikipedia.licenseUrl;
      lic.target = '_blank';
      lic.rel = 'noopener license';
      cap.appendChild(lic);
      fig.appendChild(cap);
      detail.appendChild(fig);
    }

    const dl = el('dl', 'facts');
    const fact = (k: string, v: string | HTMLElement): void => {
      dl.appendChild(el('dt', undefined, k));
      const dd = el('dd');
      if (typeof v === 'string') dd.textContent = v;
      else dd.appendChild(v);
      dl.appendChild(dd);
    };
    fact(t('park.detail.area'), `${formatArea(p.areaM2, LOCALE)} (${fmtInt(p.areaM2)} m², SWEREF 99 TM)`);
    if (p.facilities.length > 0) {
      const ul = el('ul', 'park__facilities');
      for (const key of p.facilities) ul.appendChild(el('li', undefined, data?.method.facilities[key] ?? key));
      fact(t('park.detail.facilities'), ul);
    } else {
      fact(t('park.detail.facilities'), t('park.detail.noFacilities'));
    }
    fact(t('park.detail.transit'), transitText(park) ?? t('park.transit.none'));
    fact(
      t('park.detail.pageviews'),
      p.wikipedia ? t('park.detail.pageviewsValue').replace('{n}', fmtInt(p.pageviews12m)) : t('park.detail.noArticle'),
    );
    fact(t('park.detail.accuracy'), `±${p.provenance.positionAccuracyM} m`);
    detail.appendChild(dl);

    // Motivering (FK-12): betyget och hur det är sammansatt, del för del.
    const why = el('section', 'park__why');
    why.appendChild(el('h4', 'weather__title', t('park.detail.why').replace('{score}', fmtScore(p.score))));
    why.appendChild(scoreBars(park));
    detail.appendChild(why);

    const weatherSlot = el('div', 'detail__weather');
    detail.appendChild(weatherSlot);
    void appendWeather(weatherSlot, p.center, weatherAbort.signal);

    detail.appendChild(
      el('p', 'detail__source', `${t('park.source.long')} · ${t('park.detail.retrieved')} ${fmtDate(p.provenance.updated)}`),
    );
    const osm = p.links.osm[0];
    if (osm) {
      const a = el('a', 'detail__link', t('park.detail.osm'));
      a.href = osm;
      a.target = '_blank';
      a.rel = 'noopener';
      detail.appendChild(a);
    }
  }

  return {
    render(d) {
      data = d;
      renderMeta();
      renderMethod();
      renderList();
    },
    setSelected(id) {
      selectedId = id;
      for (const node of list.querySelectorAll<HTMLElement>('.park')) node.classList.toggle('is-selected', node.dataset['id'] === id);
      const park = selectedPark();
      if (park) {
        renderDetail(park);
      } else {
        weatherAbort?.abort();
        detail.replaceChildren();
      }
      syncVisibility();
      if (scroller) scroller.scrollTop = 0;
      if (park) detail.querySelector<HTMLButtonElement>('.detail__back')?.focus({ preventScroll: true });
    },
    setHover(id) {
      for (const node of list.querySelectorAll<HTMLElement>('.park')) node.classList.toggle('is-hover', node.dataset['id'] === id);
    },
    showError() {
      meta.replaceChildren(el('span', 'meta--warn', t('park.unavailable')));
    },
  };
}
