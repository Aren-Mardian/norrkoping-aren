/**
 * Väderprognos för en plats — SMHI via sajtens proxy (`/api/vader`, IK-03, FK-18).
 *
 * Används av både badplatser och parker. Prognosen hämtas först när en plats öppnas, aldrig
 * för hela listan. Proxyn avrundar koordinaterna till två decimaler innan de går till SMHI
 * (≈ 1 km), och klienten skickar dem redan avrundade.
 *
 * Går hämtningen inte att genomföra tas sektionen bort i stället för att visa ett fel —
 * vädret är ett tillägg, inte huvudsaken (NFK-25). Sektionen ska därför ligga sist i sin vy, så
 * att borttagningen inte flyttar något annat (ingen layoutförskjutning).
 */
import { VADER_URL } from '../config/site.ts';
import { LOCALE, t } from '../i18n/index.ts';
import { fetchJson } from '../net/fetchJson.ts';

interface Forecast {
  referenceTime: string | null;
  hours: Array<{
    time: string;
    tempC: number | null;
    windMs: number | null;
    gustMs: number | null;
    precipMm: number | null;
    precipProb: number | null;
    symbol: number | null;
  }>;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};

const fmtTime = (iso: string): string => new Date(iso).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });

/**
 * Lägger en vädersektion sist i `host` och fyller den när prognosen kommit. Avbryts via `signal`
 * när användaren hinner byta plats — då rörs ingenting.
 */
export async function appendWeather(host: HTMLElement, lonLat: readonly [number, number], signal: AbortSignal): Promise<void> {
  const section = el('section', 'weather');
  section.appendChild(el('h4', 'weather__title', t('weather.title')));
  const body = el('p', 'weather__body', t('weather.loading'));
  section.appendChild(body);
  host.appendChild(section);

  try {
    const url = `${VADER_URL}?lat=${lonLat[1].toFixed(2)}&lon=${lonLat[0].toFixed(2)}`;
    const f = await fetchJson<Forecast>(url, { signal, retries: 1 });
    const now = f.hours[0];
    if (!now) throw new Error('tom prognos');

    body.replaceChildren();
    const parts: string[] = [];
    if (now.symbol) parts.push(t(`weather.symbol.${now.symbol}`));
    if (now.tempC !== null) parts.push(`${Math.round(now.tempC)} °C`);
    if (now.windMs !== null) {
      parts.push(`${t('weather.wind')} ${Math.round(now.windMs)} m/s${now.gustMs !== null ? ` (${Math.round(now.gustMs)})` : ''}`);
    }
    if (now.precipProb !== null) parts.push(`${t('weather.rain')} ${Math.round(now.precipProb)} %`);
    body.appendChild(el('span', 'weather__now', parts.join(' · ')));

    const strip = el('ul', 'weather__hours');
    for (const h of f.hours.slice(1, 7)) {
      const li = el('li');
      li.appendChild(el('span', 'weather__h', fmtTime(h.time)));
      li.appendChild(el('span', 'weather__t', h.tempC === null ? '–' : `${Math.round(h.tempC)}°`));
      li.appendChild(el('span', 'weather__p', h.precipProb === null ? '' : `${Math.round(h.precipProb)} %`));
      strip.appendChild(li);
    }
    section.appendChild(strip);
    section.appendChild(
      el('p', 'weather__meta', `${t('weather.source')}${f.referenceTime ? ` · ${t('weather.issued')} ${fmtTime(f.referenceTime)}` : ''}`),
    );
  } catch {
    if (signal.aborted) return;
    section.remove();
  }
}
