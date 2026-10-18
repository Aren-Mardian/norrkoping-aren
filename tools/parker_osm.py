#!/usr/bin/env python
"""
Bygger data/park/parker.geojson — Topp 10 parker i Norrköpings kommun (ADR-21, Kärnfunktion A).

Allt hämtas via öppna API:er, en gång, av det här skriptet. Sajten serverar resultatet som en
statisk fil: besökaren anropar aldrig OpenStreetMap, Wikidata eller Wikipedia (NFK-06, NFK-23).

  OpenStreetMap, Overpass API   parkernas ytor (leisure=park), vad som finns i dem och
                                kollektivtrafikens hållplatser — ODbL 1.0
  Wikipedia, MediaWiki API      vilken artikel som handlar om parken (titel, koordinat,
                                Wikidata-id) — se "Koppling till Wikipedia" nedan
  Wikidata, wbgetentities       kommuntillhörighet för artiklar utan koordinat — CC0
  Wikimedia REST API            sidvisningar senaste 12 hela månader (kändhet) och artikelns
                                inledning (beskrivning) — texten CC BY-SA 4.0

Koppling till Wikipedia: först OSM:s egen tagg (wikipedia=sv:… eller wikidata=Q…). Annars
prövas parkens namn och de vanliga titelformerna — "Namn", "Namn, Norrköping",
"Namn (Norrköping)", "Namn (park)" — mot svenska Wikipedia. En träff godkänns bara om artikeln
ligger inom 1 km från parken, eller om Wikidata säger att den ligger i Norrköpings kommun;
förgreningssidor räknas aldrig. Wikidatas SPARQL-tjänst används inte: den gav timeout på frågan
om kommunens parker (2026-10-18), och ett byggsteg ska inte hänga på den.

Vad som räknas som park: det OpenStreetMap taggar leisure=park — en anlagd, allmänt tillgänglig
grönyta för rekreation. Wikidata räknar även utegym och djurparker som "park"; de är inte med.
Kandidat: har namn, är minst 0,5 ha och har sin mittpunkt innanför kommungränsen (Lantmäteriet).
Delytor med samma namn som ligger intill varandra slås ihop till en park. Naturreservat räknas
inte, även om de är taggade som park: skyddad natur är inte en anlagd park. (Djuröns naturreservat
är taggat leisure=park av programmet Parks On The Air, 2026-10-18.) Himmelstalund är i OSM en
stadsdel med idrottsområde, inte en park, och är därför inte med.

Rankning (DK-05) — varje del 0–100, viktad till ett totalbetyg:
  30 % Utbud            andel av tio kategorier som finns i parken (se FACILITIES)
  25 % Storlek          log10(yta) skalad mellan minsta och största kandidat
  25 % Kändhet          log10(1 + sidvisningar på sv.wikipedia, 12 mån) skalad mot den mest
                        visade parken; ingen artikel ger 0
  20 % Kollektivtrafik  avstånd från parkens kant till närmaste buss- eller spårvagnshållplats:
                        100 vid ≤ 100 m, linjärt ned till 0 vid 600 m
Lika betyg avgörs av ytan. Ytor och avstånd räknas planärt i SWEREF 99 TM (EPSG:3006) — samma
metod som sajtens mätverktyg (ADR-20). Kör skriptet igen och samma tal kommer ut för samma data.

Google Maps/Places används inte för något (JK-05).

  tools/.venv/Scripts/python tools/parker_osm.py
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from pyproj import Transformer
from shapely.geometry import LineString, Point, Polygon, mapping, shape
from shapely.ops import polygonize, transform, unary_union

UA = "Norrkopingskartan/1.0 (+https://github.com/Aren-Mardian/norrkoping-aren)"
OVERPASS = "https://overpass-api.de/api/interpreter"
WIKIPEDIA_API = "https://sv.wikipedia.org/w/api.php"
WIKIDATA_API = "https://www.wikidata.org/w/api.php"
PAGEVIEWS = "https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/sv.wikipedia/all-access/user"
SUMMARY = "https://sv.wikipedia.org/api/rest_v1/page/summary"

ROOT = Path(__file__).resolve().parent.parent
# Svar från API:erna sparas per dag, så att en omkörning samma dag inte belastar de öppna
# tjänsterna igen. Ett nytt datum ger alltid färska svar. Katalogen är git-ignorerad.
CACHE = ROOT / "tools" / ".cache" / "parker"
KOMMUNGRANS = ROOT / "data" / "derived" / "kommungrans.geojson"
OUT = ROOT / "data" / "park" / "parker.geojson"

KOMMUN_SCB = "0581"
NORRKOPINGS_KOMMUN_QID = "Q504676"
WIKI_MAX_DISTANCE_M = 1_000

MIN_AREA_M2 = 5_000
# Skyddad natur är inte anlagd park, oavsett hur den taggats. Utesluts och redovisas i filen.
EXCLUDE_NAME = re.compile(r"naturreservat", re.I)
MERGE_DISTANCE_M = 50
TOP_N = 10
RUNNERS_UP = 5
SIMPLIFY_M = 2.0
POSITION_ACCURACY_M = 5  # OSM-ytor i tätort, typiskt ritade mot ortofoto
REVIEW_MONTHS = 6  # FV-01

WEIGHTS = {"utbud": 0.30, "storlek": 0.25, "kandhet": 0.25, "kollektivtrafik": 0.20}
TRANSIT_FULL_M = 100
TRANSIT_ZERO_M = 600

# Tio kategorier för "Utbud". Nyckel → (visningsnamn, OSM-taggar som räknas).
FACILITIES: dict[str, tuple[str, list[tuple[str, str]]]] = {
    "lekplats": ("Lekplats", [("leisure", "playground")]),
    "toalett": ("Toalett", [("amenity", "toilets")]),
    "dricksvatten": ("Dricksvatten", [("amenity", "drinking_water")]),
    "utegym": ("Utegym", [("leisure", "fitness_station")]),
    "grillplats": ("Grillplats", [("amenity", "bbq"), ("leisure", "firepit")]),
    "hundrastgard": ("Hundrastgård", [("leisure", "dog_park")]),
    "servering": ("Servering", [("amenity", "cafe"), ("amenity", "ice_cream"), ("amenity", "restaurant"), ("shop", "kiosk")]),
    "konst": ("Konst", [("tourism", "artwork")]),
    "vatten": ("Damm eller fontän", [("natural", "water"), ("amenity", "fountain")]),
    "bollplan": ("Bollplan", [("leisure", "pitch")]),
}

TO_3006 = Transformer.from_crs("EPSG:4326", "EPSG:3006", always_xy=True).transform
TO_4326 = Transformer.from_crs("EPSG:3006", "EPSG:4326", always_xy=True).transform


def log(msg: str) -> None:
    print(msg, flush=True)


# ── HTTP ─────────────────────────────────────────────────────────────────────

def _request(url: str, data: bytes | None = None, accept: str = "application/json", timeout: float = 180):
    key = hashlib.sha256(f"{date.today().isoformat()}|{url}|{(data or b'').decode()}".encode()).hexdigest()
    cached = CACHE / f"{key}.json"
    if cached.exists():
        return json.loads(cached.read_text(encoding="utf8"))
    result = _fetch(url, data, accept, timeout)
    CACHE.mkdir(parents=True, exist_ok=True)
    cached.write_text(json.dumps(result, ensure_ascii=False), encoding="utf8")
    return result


def _fetch(url: str, data: bytes | None, accept: str, timeout: float):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA, "Accept": accept})
    last: Exception | None = None
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.load(r)
        except urllib.error.HTTPError as err:
            # 404 är ett svar (t.ex. artikel utan sidvisningar), inte ett fel att försöka om.
            if err.code == 404:
                return None
            last = err
            # Wikidata och Overpass säger hur länge man ska vänta vid 429/503 — lyssna på det.
            if err.code in (429, 502, 503, 504):
                wait = err.headers.get("Retry-After", "")
                time.sleep(min(120.0, float(wait)) if wait.isdigit() else 30.0 * (attempt + 1))
                continue
        except urllib.error.URLError as err:
            last = err
        time.sleep(2.0 * (attempt + 1))
    raise RuntimeError(f"Inget svar från {url.split('?')[0]}") from last


def overpass(query: str):
    return _request(OVERPASS, data=urllib.parse.urlencode({"data": query}).encode())


# ── Geometri ─────────────────────────────────────────────────────────────────

def to_3006(geom):
    return transform(TO_3006, geom)


def to_4326(geom):
    return transform(TO_4326, geom)


def round_coords(obj, ndigits: int = 6):
    """6 decimaler ≈ 0,1 m (NFK-07, DK-02)."""
    if isinstance(obj, (list, tuple)):
        if obj and isinstance(obj[0], (int, float)):
            return [round(v, ndigits) for v in obj]
        return [round_coords(v, ndigits) for v in obj]
    return obj


def way_polygon(geometry: list[dict]) -> Polygon | None:
    coords = [(p["lon"], p["lat"]) for p in geometry]
    if len(coords) < 4:
        return None
    if coords[0] != coords[-1]:
        coords.append(coords[0])
    poly = Polygon(coords)
    return poly if poly.is_valid else poly.buffer(0)


def relation_polygon(members: list[dict]):
    """Multipolygon ur relationens medlemmar: yttre ringar minus inre, oavsett hur de är delade."""
    lines = {"outer": [], "inner": []}
    for m in members:
        if m.get("type") != "way" or "geometry" not in m:
            continue
        role = "inner" if m.get("role") == "inner" else "outer"
        lines[role].append([(p["lon"], p["lat"]) for p in m["geometry"]])
    outer = list(polygonize([LineString(c) for c in lines["outer"] if len(c) >= 2]))
    inner = list(polygonize([LineString(c) for c in lines["inner"] if len(c) >= 2]))
    if not outer:
        return None
    geom = unary_union(outer)
    if inner:
        geom = geom.difference(unary_union(inner))
    return geom if not geom.is_empty else None


def normalize(name: str) -> str:
    s = name.lower().replace("carl", "karl")
    s = re.sub(r",?\s*norrköping$", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def slugify(name: str) -> str:
    s = name.lower().replace("å", "a").replace("ä", "a").replace("ö", "o").replace("é", "e")
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")


# ── Hämtning ─────────────────────────────────────────────────────────────────

AREA = f'area["ref:scb"="{KOMMUN_SCB}"]["admin_level"="7"]->.k;'


def fetch_parks():
    q = f"""[out:json][timeout:180];
{AREA}
(way["leisure"="park"]["name"](area.k); relation["leisure"="park"]["name"](area.k););
out tags geom;"""
    return overpass(q)["elements"]


def fetch_features():
    """Allt som räknas som utbud, plus hållplatser — en fråga, mittpunkter räcker."""
    filters = []
    for _, (_, tags) in FACILITIES.items():
        for k, v in tags:
            filters.append(f'nwr["{k}"="{v}"](area.k);')
    filters += [
        'nwr["highway"="bus_stop"](area.k);',
        'nwr["railway"="tram_stop"](area.k);',
        'nwr["public_transport"="platform"](area.k);',
    ]
    q = f"""[out:json][timeout:180];
{AREA}
({' '.join(filters)});
out tags center qt;"""
    return overpass(q)["elements"]


def _mw(params: dict) -> dict:
    return _request(f"{WIKIPEDIA_API}?{urllib.parse.urlencode({**params, 'format': 'json', 'formatversion': 2})}") or {}


def resolve_titles(titles: list[str]) -> dict[str, dict]:
    """
    Slår upp titlar på svenska Wikipedia (50 åt gången) och följer omdirigeringar. Svarar
    {frågad titel: {"title", "qid", "coord", "disambiguation"}} för de sidor som finns.
    """
    out: dict[str, dict] = {}
    for i in range(0, len(titles), 50):
        batch = titles[i : i + 50]
        q = _mw({
            "action": "query",
            "titles": "|".join(batch),
            "redirects": 1,
            "prop": "pageprops|coordinates",
            "ppprop": "wikibase_item|disambiguation",
        }).get("query", {})
        # Frågad titel → slutlig titel, via normalisering och omdirigering.
        hop = {n["from"]: n["to"] for n in q.get("normalized", [])}
        hop.update({r["from"]: r["to"] for r in q.get("redirects", [])})
        pages = {pg["title"]: pg for pg in q.get("pages", []) if not pg.get("missing") and not pg.get("invalid")}
        for asked in batch:
            final = asked
            for _ in range(3):
                final = hop.get(final, final)
            pg = pages.get(final)
            if not pg:
                continue
            props = pg.get("pageprops", {})
            coords = pg.get("coordinates") or []
            out[asked] = {
                "title": pg["title"],
                "qid": props.get("wikibase_item"),
                "coord": (coords[0]["lon"], coords[0]["lat"]) if coords else None,
                "disambiguation": "disambiguation" in props,
            }
    return out


def title_variants(name: str) -> list[str]:
    base = re.sub(r",?\s*norrköping$", "", name.strip(), flags=re.I)
    return [base, f"{base}, Norrköping", f"{base} (Norrköping)", f"{base} (park)"]


def wikidata_in_kommun(qids: list[str]) -> set[str]:
    """De Wikidata-objekt vars P131 (ligger i) är Norrköpings kommun, direkt eller ett steg upp."""
    inside: set[str] = set()
    parents: dict[str, set[str]] = {}
    for i in range(0, len(qids), 50):
        ents = _request(f"{WIKIDATA_API}?{urllib.parse.urlencode({'action': 'wbgetentities', 'ids': '|'.join(qids[i:i + 50]), 'props': 'claims', 'format': 'json'})}") or {}
        for qid, e in ents.get("entities", {}).items():
            vals = {c["mainsnak"].get("datavalue", {}).get("value", {}).get("id") for c in e.get("claims", {}).get("P131", [])}
            vals.discard(None)
            if NORRKOPINGS_KOMMUN_QID in vals:
                inside.add(qid)
            else:
                parents[qid] = vals
    upper = sorted({v for vs in parents.values() for v in vs})
    if upper:
        ents = _request(f"{WIKIDATA_API}?{urllib.parse.urlencode({'action': 'wbgetentities', 'ids': '|'.join(upper[:50]), 'props': 'claims', 'format': 'json'})}") or {}
        in_k = {
            q for q, e in ents.get("entities", {}).items()
            if any(c["mainsnak"].get("datavalue", {}).get("value", {}).get("id") == NORRKOPINGS_KOMMUN_QID
                   for c in e.get("claims", {}).get("P131", []))
        }
        inside |= {q for q, vs in parents.items() if vs & in_k}
    return inside


def link_wikipedia(candidates: list[dict]) -> None:
    """Sätter c["wiki_title"] och c["wikidata"] enligt reglerna i modulens dokumentation."""
    asked: list[str] = []
    for c in candidates:
        wp = c["tags"].get("wikipedia") or ""
        if wp.startswith("sv:"):
            asked.append(wp[3:])
        asked += title_variants(c["name"])
    found = resolve_titles(sorted(set(asked)))

    # OSM:s wikidata-tagg utan wikipedia-tagg: hämta artikelns titel via Wikidata.
    tagged_qids = [c["tags"]["wikidata"] for c in candidates if c["tags"].get("wikidata") and not c["tags"].get("wikipedia")]
    sitelinks: dict[str, str] = {}
    if tagged_qids:
        ents = _request(f"{WIKIDATA_API}?{urllib.parse.urlencode({'action': 'wbgetentities', 'ids': '|'.join(tagged_qids), 'props': 'sitelinks', 'sitefilter': 'svwiki', 'format': 'json'})}") or {}
        for qid, e in ents.get("entities", {}).items():
            t = e.get("sitelinks", {}).get("svwiki", {}).get("title")
            if t:
                sitelinks[qid] = t

    # Namnträffar utan koordinat avgörs av Wikidatas kommuntillhörighet.
    uncertain = sorted({f["qid"] for f in found.values() if f["qid"] and not f["coord"]})
    in_kommun = wikidata_in_kommun(uncertain) if uncertain else set()

    for c in candidates:
        c["wiki_title"], c["wikidata"] = None, c["tags"].get("wikidata") or None
        # 1. OSM:s egen koppling.
        wp = c["tags"].get("wikipedia") or ""
        if wp.startswith("sv:") and wp[3:] in found:
            c["wiki_title"], c["wikidata"] = found[wp[3:]]["title"], found[wp[3:]]["qid"] or c["wikidata"]
            continue
        if c["wikidata"] in sitelinks:
            c["wiki_title"] = sitelinks[c["wikidata"]]
            continue
        # 2. Namnet och titelformerna, i den ordningen.
        for variant in title_variants(c["name"]):
            f = found.get(variant)
            if not f or f["disambiguation"]:
                continue
            if f["coord"]:
                if c["g"].distance(Point(TO_3006(*f["coord"]))) > WIKI_MAX_DISTANCE_M:
                    continue
            elif f["qid"] not in in_kommun:
                continue
            c["wiki_title"], c["wikidata"] = f["title"], f["qid"]
            break


def pageviews_12m(title: str, today: date) -> int:
    """Sidvisningar av användare (inte robotar) under de tolv senaste hela månaderna."""
    end = today.replace(day=1) - timedelta(days=1)  # sista dagen förra månaden
    y, m = end.year, end.month - 11
    while m <= 0:
        y, m = y - 1, m + 12
    start = date(y, m, 1)
    t = urllib.parse.quote(title.replace(" ", "_"), safe="")
    data = _request(f"{PAGEVIEWS}/{t}/monthly/{start:%Y%m%d}00/{end:%Y%m%d}00")
    if not data:
        return 0
    return sum(int(item.get("views", 0)) for item in data.get("items", []))


def summary(title: str) -> dict | None:
    t = urllib.parse.quote(title.replace(" ", "_"), safe="")
    data = _request(f"{SUMMARY}/{t}")
    if not data or data.get("type") == "disambiguation":
        return None
    text = (data.get("extract") or "").strip()
    if not text:
        return None
    # Högst två meningar och 320 tecken — ett smakprov med länk, inte en kopia av artikeln.
    sentences = re.split(r"(?<=[.!?])\s+(?=[A-ZÅÄÖ0-9])", text)
    short = ""
    for s in sentences[:2]:
        if len(short) + len(s) > 320 and short:
            break
        short = f"{short} {s}".strip()
    if len(short) > 320:
        short = short[:317].rsplit(" ", 1)[0] + " …"
    return {
        "title": data.get("title", title),
        "url": data.get("content_urls", {}).get("desktop", {}).get("page", f"https://sv.wikipedia.org/wiki/{t}"),
        "extract": short,
        "license": "CC BY-SA 4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0/deed.sv",
    }


# ── Bygget ───────────────────────────────────────────────────────────────────

def load_kommun_3006():
    fc = json.loads(KOMMUNGRANS.read_text(encoding="utf8"))
    return to_3006(unary_union([shape(f["geometry"]) for f in fc["features"]]))


def build_candidates(elements, kommun, excluded: list[dict]):
    parts = []
    for el in elements:
        tags = el.get("tags", {})
        if el["type"] == "way":
            geom = way_polygon(el.get("geometry", []))
        elif el["type"] == "relation":
            geom = relation_polygon(el.get("members", []))
        else:
            continue
        if geom is None or geom.is_empty:
            continue
        g = to_3006(geom)
        if not kommun.contains(g.representative_point()):
            continue
        if EXCLUDE_NAME.search(tags["name"]) or tags.get("boundary") == "protected_area":
            excluded.append({"name": tags["name"].strip(), "osm": f"{el['type']}/{el['id']}", "reason": "naturreservat, inte anlagd park"})
            continue
        parts.append({"name": tags["name"].strip(), "tags": tags, "osm": f"{el['type']}/{el['id']}", "g": g})

    # Slå ihop delytor med samma namn som ligger intill varandra (en park ritad som flera ytor).
    merged: list[dict] = []
    for p in sorted(parts, key=lambda x: -x["g"].area):
        for m in merged:
            if normalize(m["name"]) == normalize(p["name"]) and m["g"].distance(p["g"]) <= MERGE_DISTANCE_M:
                m["g"] = unary_union([m["g"], p["g"]])
                m["osm_ids"].append(p["osm"])
                # Har en delyta en koppling som den första saknar, tar parken över den.
                for k in ("wikidata", "wikipedia"):
                    if not m["tags"].get(k) and p["tags"].get(k):
                        m["tags"][k] = p["tags"][k]
                break
        else:
            merged.append({**p, "tags": dict(p["tags"]), "osm_ids": [p["osm"]]})
    return [m for m in merged if m["g"].area >= MIN_AREA_M2]


def classify(tags: dict) -> set[str]:
    hits = set()
    for key, (_, pairs) in FACILITIES.items():
        if any(tags.get(k) == v for k, v in pairs):
            hits.add(key)
    return hits


def point_of(el) -> tuple[float, float] | None:
    if "lon" in el:
        return el["lon"], el["lat"]
    c = el.get("center")
    return (c["lon"], c["lat"]) if c else None


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    today = datetime.now(timezone.utc).date()

    log("parker: kommungräns (Lantmäteriet) …")
    kommun = load_kommun_3006()

    log("parker: Overpass — parker …")
    excluded: list[dict] = []
    candidates = build_candidates(fetch_parks(), kommun, excluded)
    for e in excluded:
        log(f"parker: utesluten — {e['name']} ({e['osm']}): {e['reason']}")
    log(f"parker: {len(candidates)} kandidater (namn, ≥ {MIN_AREA_M2 / 10_000:g} ha, i kommunen)")

    log("parker: Overpass — utbud och hållplatser …")
    facilities: list[tuple[Point, set[str]]] = []
    stops: list[tuple[Point, str, str]] = []
    for el in fetch_features():
        xy = point_of(el)
        if not xy:
            continue
        p = Point(TO_3006(*xy))
        tags = el.get("tags", {})
        kinds = classify(tags)
        if kinds:
            facilities.append((p, kinds))
        is_stop = tags.get("highway") == "bus_stop" or tags.get("railway") == "tram_stop" or tags.get("public_transport") == "platform"
        if is_stop and tags.get("name"):
            tram = tags.get("railway") == "tram_stop" or tags.get("tram") == "yes"
            stops.append((p, tags["name"], "spårvagn" if tram else "buss"))
    log(f"parker: {len(facilities)} utbudsobjekt, {len(stops)} hållplatser med namn")

    for c in candidates:
        g = c["g"]
        reach = g.buffer(10)  # det som står i parkens kant räknas till parken
        found = set()
        for p, kinds in facilities:
            if reach.contains(p):
                found |= kinds
        c["facilities"] = sorted(found, key=list(FACILITIES).index)

        best = None
        for p, name, kind in stops:
            d = g.distance(p)
            if best is None or d < best[0]:
                best = (d, name, kind)
        c["transit"] = {"name": best[1], "kind": best[2], "distanceM": int(round(best[0], -1))} if best else None

    log("parker: Wikipedia — vilka parker har en artikel …")
    link_wikipedia(candidates)
    log(f"parker: {sum(1 for c in candidates if c['wiki_title'])} av {len(candidates)} har artikel på svenska Wikipedia")

    log("parker: Wikipedia — sidvisningar och beskrivningar …")
    for c in candidates:
        c["views"] = pageviews_12m(c["wiki_title"], today) if c["wiki_title"] else 0
        c["wikipedia"] = summary(c["wiki_title"]) if c["wiki_title"] else None
        time.sleep(0.2)  # var snäll mot Wikimedia

    # ── Poäng ──
    logs = [math.log10(c["g"].area) for c in candidates]
    lo, hi = min(logs), max(logs)
    max_views = max((c["views"] for c in candidates), default=0)
    for c in candidates:
        storlek = 100 * (math.log10(c["g"].area) - lo) / (hi - lo) if hi > lo else 100
        utbud = 100 * len(c["facilities"]) / len(FACILITIES)
        kandhet = 100 * math.log10(1 + c["views"]) / math.log10(1 + max_views) if max_views > 0 else 0
        d = c["transit"]["distanceM"] if c["transit"] else None
        if d is None:
            trafik = 0.0
        else:
            trafik = 100 * min(1.0, max(0.0, (TRANSIT_ZERO_M - d) / (TRANSIT_ZERO_M - TRANSIT_FULL_M)))
        parts = {"utbud": utbud, "storlek": storlek, "kandhet": kandhet, "kollektivtrafik": trafik}
        c["parts"] = {k: round(v, 1) for k, v in parts.items()}
        c["score"] = round(sum(WEIGHTS[k] * v for k, v in parts.items()), 1)

    ranked = sorted(candidates, key=lambda c: (-c["score"], -c["g"].area))
    top, rest = ranked[:TOP_N], ranked[TOP_N:]

    review = date(today.year + (today.month + REVIEW_MONTHS - 1) // 12, (today.month + REVIEW_MONTHS - 1) % 12 + 1, 1)
    slugs: set[str] = set()
    features = []
    for rank, c in enumerate(top, start=1):
        slug = slugify(c["name"])
        while slug in slugs:
            slug += "-2"
        slugs.add(slug)
        simple = c["g"].simplify(SIMPLIFY_M, preserve_topology=True)
        center = to_4326(c["g"].representative_point())
        features.append({
            "type": "Feature",
            "id": f"park-{slug}",
            "geometry": {"type": simple.geom_type, "coordinates": round_coords(mapping(to_4326(simple))["coordinates"])},
            "properties": {
                "slug": slug,
                "rank": rank,
                "name": c["name"],
                "center": [round(center.x, 6), round(center.y, 6)],
                "areaM2": int(round(c["g"].area)),
                "facilities": c["facilities"],
                "transit": c["transit"],
                "wikipedia": c["wikipedia"],
                "pageviews12m": c["views"],
                "score": c["score"],
                "scoreParts": c["parts"],
                "links": {"osm": [f"https://www.openstreetmap.org/{i}" for i in c["osm_ids"]], "wikidata": c["wikidata"]},
                "provenance": {
                    "geometrySource": "OpenStreetMap",
                    "geometryLicense": "ODbL-1.0",
                    "positionAccuracyM": POSITION_ACCURACY_M,
                    "updated": today.isoformat(),
                    "reviewDue": review.isoformat(),
                },
            },
        })

    out = {
        "type": "FeatureCollection",
        "name": "Topp 10 parker i Norrköpings kommun",
        "license": "ODbL-1.0",
        "licenseUrl": "https://opendatacommons.org/licenses/odbl/1-0/",
        "attribution": "© OpenStreetMap-bidragsgivare (ODbL). Beskrivningar: Wikipedia (CC BY-SA 4.0). Rankning: Aren Mardian.",
        "retrieved": today.isoformat(),
        "sources": [
            {"name": "OpenStreetMap via Overpass API", "url": OVERPASS, "license": "ODbL-1.0"},
            {"name": "Wikipedia, MediaWiki API (artikelkoppling)", "url": WIKIPEDIA_API, "license": "CC BY-SA 4.0 (text)"},
            {"name": "Wikidata (kommuntillhörighet)", "url": WIKIDATA_API, "license": "CC0-1.0"},
            {"name": "Wikimedia REST API (sidvisningar, sammanfattningar)", "url": "https://wikimedia.org/api/rest_v1/", "license": "CC BY-SA 4.0 (text)"},
        ],
        "method": {
            "definition": "En park är det OpenStreetMap taggar leisure=park. Kandidat: har namn, minst 0,5 ha, mittpunkt inom kommungränsen.",
            "weights": WEIGHTS,
            "facilities": {k: v[0] for k, v in FACILITIES.items()},
            "transit": {"fullScoreM": TRANSIT_FULL_M, "zeroScoreM": TRANSIT_ZERO_M},
            "pageviewsPeriod": "12 hela månader före hämtdatum, svenska Wikipedia, användare",
            "crs": "Ytor och avstånd planärt i SWEREF 99 TM (EPSG:3006)",
            "candidates": len(candidates),
            "excluded": excluded,
        },
        "runnersUp": [{"name": c["name"], "score": c["score"]} for c in rest[:RUNNERS_UP]],
        "features": features,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf8", newline="\n")

    print(f"\nparker: Topp {TOP_N} av {len(candidates)} → {OUT.relative_to(ROOT)}")
    for f in features:
        p = f["properties"]
        print(f"  {p['rank']:>2}. {p['name']:<28} {p['score']:>5}  {p['areaM2'] / 10_000:>6.1f} ha  "
              f"utbud {len(p['facilities'])}/10  visningar {p['pageviews12m']:>6}  "
              f"{(p['transit'] or {}).get('distanceM', '–')} m")
    for r in out["runnersUp"]:
        print(f"      {r['name']:<28} {r['score']:>5}  (utanför topp {TOP_N})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
