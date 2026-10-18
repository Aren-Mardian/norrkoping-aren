/**
 * Panelen med flikarna Badplatser och Parker (ADR-21) — en enda sanning om vad som syns.
 *
 * - **Stängd från början.** Kartan får hela ytan vid första besöket; panelen öppnas med flikraden
 *   vid kartans högra kant. Samma knapp stänger den igen.
 * - **Desktop (≥ 900 px):** panelen är en kolumn till höger om kartan. Kartan krymper när den
 *   öppnas, så att inget hamnar under panelen — `onLayout` säger till kartan att mäta om sig.
 * - **Mobil:** samma panel är en bottom sheet (UX-03) i två storlekar, halv och hel, som växlas
 *   med handtaget eller dras. Dragen nedåt från halv stängs den.
 *
 * Flikarna följer WAI-ARIA:s mönster för flikar: piltangenter och Home/End byter flik, den
 * valda fliken är den enda i tabbordningen. Escape hanteras av anroparen, som först stänger en
 * öppen detaljvy och sedan panelen.
 *
 * Ersätter sheet.ts (bottom sheet med peek-läge) och panelCollapse.ts (in-/utfällning på desktop)
 * från ADR-13: med en stängd panel som utgångsläge behövs varken peek eller en separat infällning.
 */

export type PanelTab = 'bad' | 'park';
export type SheetSize = 'half' | 'full';

const TABS: readonly PanelTab[] = ['bad', 'park'];
const DESKTOP = '(min-width: 900px)';
/** Andel av kartytan som en öppen sheet täcker på mobil — samma tal som i panel.css. */
const SHEET_COVER: Record<SheetSize, number> = { half: 0.56, full: 0.92 };

export interface PanelTabs {
  /** Öppnar panelen på fliken (eller byter flik om den redan är öppen). */
  open(tab: PanelTab, opts?: { focus?: boolean }): void;
  close(opts?: { restoreFocus?: boolean }): void;
  /** Flikradens beteende: samma flik igen stänger, en annan flik byter. */
  toggle(tab: PanelTab): void;
  isOpen(): boolean;
  current(): PanelTab;
  isDesktop(): boolean;
  /** Pixlar av kartans nederkant som täcks av panelen just nu (bara mobil). */
  bottomInset(mapHeight: number): number;
  onChange(cb: (open: boolean, tab: PanelTab) => void): void;
}

export interface PanelTabsOptions {
  panel: HTMLElement;
  handle: HTMLButtonElement | null;
  closeButton: HTMLButtonElement | null;
  /** Kartan har ändrat storlek (desktop) — OpenLayers ska mäta om. */
  onLayout(): void;
}

export function createPanelTabs({ panel, handle, closeButton, onLayout }: PanelTabsOptions): PanelTabs {
  const desktop = window.matchMedia(DESKTOP);
  const rail = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-rail-tab]'));
  const tabs = Array.from(panel.querySelectorAll<HTMLButtonElement>('[role="tab"][data-tab]'));
  const tabPanels = new Map(
    TABS.map((tab) => [tab, panel.querySelector<HTMLElement>(`[role="tabpanel"][data-tab="${tab}"]`)] as const),
  );
  const listeners: Array<(open: boolean, tab: PanelTab) => void> = [];

  let open = false;
  let tab: PanelTab = 'bad';
  let size: SheetSize = 'half';
  /** Knappen som öppnade panelen — dit fokus går tillbaka när den stängs. */
  let opener: HTMLElement | null = null;

  function apply(): void {
    panel.dataset['open'] = String(open);
    panel.dataset['tab'] = tab;
    panel.dataset['sheet'] = size;
    // Stängd panel ska varken gå att tabba in i eller läsas upp.
    panel.inert = !open;
    panel.setAttribute('aria-hidden', String(!open));
    document.body.classList.toggle('panel-open', open);

    for (const b of rail) {
      const active = open && b.dataset['railTab'] === tab;
      b.setAttribute('aria-expanded', String(active));
      b.classList.toggle('is-active', active);
    }
    for (const b of tabs) {
      const selected = b.dataset['tab'] === tab;
      b.setAttribute('aria-selected', String(selected));
      b.tabIndex = selected ? 0 : -1;
    }
    for (const [t, el] of tabPanels) if (el) el.hidden = t !== tab;

    if (handle) {
      handle.setAttribute('aria-expanded', String(size === 'full'));
      handle.setAttribute('aria-label', handle.dataset[size === 'full' ? 'labelCollapse' : 'labelExpand'] ?? '');
    }
    onLayout();
    for (const cb of listeners) cb(open, tab);
  }

  function setTab(next: PanelTab): void {
    if (next === tab) return;
    tab = next;
    // Ny flik börjar överst — inte där den förra råkade vara scrollad.
    const body = document.getElementById('panel-body');
    if (body) body.scrollTop = 0;
  }

  const api: PanelTabs = {
    open(next, opts = {}) {
      const wasOpen = open;
      setTab(next);
      if (!wasOpen) {
        opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        size = 'half';
      }
      open = true;
      apply();
      if (opts.focus) tabs.find((b) => b.dataset['tab'] === tab)?.focus({ preventScroll: true });
    },
    close(opts = {}) {
      if (!open) return;
      open = false;
      apply();
      if (opts.restoreFocus !== false) {
        const back = rail.find((b) => b.dataset['railTab'] === tab) ?? opener;
        back?.focus({ preventScroll: true });
      }
    },
    toggle(next) {
      if (open && next === tab) api.close();
      else api.open(next, { focus: true });
    },
    isOpen: () => open,
    current: () => tab,
    isDesktop: () => desktop.matches,
    bottomInset(mapHeight) {
      if (!open || desktop.matches) return 0;
      return Math.round(mapHeight * SHEET_COVER[size]);
    },
    onChange: (cb) => void listeners.push(cb),
  };

  for (const b of rail) {
    const t = b.dataset['railTab'] as PanelTab;
    b.addEventListener('click', () => api.toggle(t));
  }

  for (const b of tabs) {
    b.addEventListener('click', () => api.open(b.dataset['tab'] as PanelTab));
    b.addEventListener('keydown', (e) => {
      const i = TABS.indexOf(tab);
      let next: PanelTab | undefined;
      if (e.key === 'ArrowRight') next = TABS[(i + 1) % TABS.length];
      else if (e.key === 'ArrowLeft') next = TABS[(i - 1 + TABS.length) % TABS.length];
      else if (e.key === 'Home') next = TABS[0];
      else if (e.key === 'End') next = TABS[TABS.length - 1];
      if (!next) return;
      e.preventDefault();
      api.open(next, { focus: true });
    });
  }

  closeButton?.addEventListener('click', () => api.close());

  // Handtaget (mobil): klick växlar halv ↔ hel; drag uppåt förstorar, nedåt förminskar eller stänger.
  if (handle) {
    let startY = 0;
    let dragging = false;
    // Ett drag följs av ett click från webbläsaren. Utan spärren byttes storleken två gånger.
    let justDragged = false;
    handle.addEventListener('click', () => {
      if (justDragged) {
        justDragged = false;
        return;
      }
      size = size === 'half' ? 'full' : 'half';
      apply();
    });
    handle.addEventListener('pointerdown', (e) => {
      dragging = true;
      startY = e.clientY;
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      dragging = false;
      const dy = startY - e.clientY;
      if (Math.abs(dy) < 30) return; // ett klick, inte ett drag — click-lyssnaren tar det
      justDragged = true;
      e.preventDefault();
      if (dy > 0) size = 'full';
      else if (size === 'full') size = 'half';
      else return api.close();
      apply();
    });
  }

  desktop.addEventListener('change', apply);
  apply();
  return api;
}
