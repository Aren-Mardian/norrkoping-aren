# ADR-21 — Topp 10 parker, en panel med flikar och ett gemensamt urval

**Status:** Beslutad 2026-10-18 på beställarens begäran. Realiserar kravspecens Kärnfunktion A som
*Topp 10 parker*. Ersätter panelens utformning i [ADR-13](ADR-13-app-skal-och-externa-sidor.md)
(bottom sheet med peek-läge, infällning på desktop).

## Kontext

Beställaren ville tre saker:

1. Lägga till **parker — en topp 10 — hämtade via API**.
2. Att badplatserna **inte** ska vara öppna från början.
3. Att man ska kunna öppna badplatser och parker **från sidans högra kant**.

Kärnfunktion A i kravspecen ("Topp 10 mest sevärda platser") hade inte påbörjats. Den var blockerad
av att rankningen kräver redaktionellt underlag och bilder med klarlagd licens (JK-06). Parker går
att ranka på öppna, publicerbara data — så Topp 10 parker är den del av Kärnfunktion A som kan
byggas utan att gissa.

## Beslut

### Data: parker via öppna API:er, sammanställt offline

`tools/parker_osm.py` hämtar allt via API, en gång, och skriver `data/park/parker.geojson`. Sajten
serverar filen statiskt — besökaren anropar aldrig någon av tjänsterna (A1, A3, NFK-06, NFK-23).

| Källa | Via | Används till | Licens |
|---|---|---|---|
| OpenStreetMap | Overpass API | parkernas ytor (`leisure=park`), utbud i parken, hållplatser | ODbL 1.0 |
| Wikipedia (sv) | MediaWiki API | vilken artikel som handlar om parken | — |
| Wikidata | `wbgetentities` | kommuntillhörighet för artiklar utan koordinat | CC0 |
| Wikimedia REST | `pageviews`, `page/summary` | sidvisningar 12 mån (kändhet), inledning (beskrivning) | text CC BY-SA 4.0 |

**Definition.** En park är det OpenStreetMap taggar `leisure=park`. Kandidat: har namn, är minst
0,5 ha och har sin mittpunkt innanför Lantmäteriets kommungräns. Delytor med samma namn som ligger
intill varandra slås ihop. **Naturreservat utesluts** även om de är taggade som park — skyddad natur
är inte en anlagd park. (Djuröns naturreservat är taggat `leisure=park` av radioamatörprogrammet
*Parks On The Air*; det redovisas i filens `method.excluded`.) Himmelstalund är i OSM en stadsdel med
idrottsområde, inte en park, och är därför inte med. Wikidata räknar även utegym och djurparker
som park; därför används OSM:s definition, inte Wikidatas.

**Rankning (DK-05)** — fyra delbetyg 0–100, viktade:

| Del | Vikt | Mått |
|---|---|---|
| Utbud | 30 % | andel av tio kategorier i parken: lekplats, toalett, dricksvatten, utegym, grillplats, hundrastgård, servering, konst, damm/fontän, bollplan |
| Storlek | 25 % | log10(yta), skalad mellan minsta och största kandidat |
| Kändhet | 25 % | log10(1 + sidvisningar på svenska Wikipedia, 12 hela månader), mot den mest visade; ingen artikel ger 0 |
| Kollektivtrafik | 20 % | avstånd från parkens kant till närmaste buss-/spårvagnshållplats: 100 vid ≤ 100 m, 0 vid 600 m |

Ytor och avstånd räknas planärt i SWEREF 99 TM — samma metod som mätverktyget (ADR-20). Google
används inte för något (JK-05). Vikterna, kategorierna, antalet kandidater, de uteslutna och de fem
närmast utanför topp 10 står i filen, och panelen visar dem under "Så räknas rankningen".

**Koppling till Wikipedia** görs utan Wikidatas SPARQL-tjänst: den gav timeout på frågan om
kommunens parker (504 efter 60 s, 2026-10-18). Ett byggsteg ska inte hänga på en tjänst som inte
svarar. Först gäller OSM:s egen tagg. Annars prövas namnet och de vanliga titelformerna mot svenska
Wikipedia, och en träff godkänns bara om artikeln ligger inom 1 km från parken eller om Wikidata
säger att den ligger i Norrköpings kommun. Förgreningssidor räknas aldrig.

**Verktyget är hänsynsfullt mot de öppna tjänsterna.** API-svar sparas per dag i den git-ignorerade
`tools/.cache/parker/`, så att en omkörning samma dag inte belastar dem igen. `Retry-After` respekteras
vid 429 och 502–504 — Overpass huvudinstans var fullbelastad under bygget.

### Gränssnitt: en panel, två flikar, stängd från början

- **Panelen är stängd när sidan öppnas**, så kartan får hela ytan.
- **En flikrad vid kartans högra kant** — Badplatser (19) och Parker (10) — öppnar panelen på rätt
  flik. Samma knapp stänger den igen. Desktop: uppe till höger under Verktyg. Mobil: nere till
  höger ovanför "återställ vy", inom tummens räckvidd (UX-02).
- **Desktop:** öppen panel är en kolumn till höger, och kartan krymper. Mobil: panelen är en
  bottom sheet (UX-03) i två storlekar, halv och hel. Peek-läget behövs inte längre.
- **Flikarna följer WAI-ARIA:s mönster:** piltangenter och Home/End byter flik, och bara den valda
  fliken ligger i tabbordningen. Escape stänger först en öppen detaljvy och sedan panelen, var
  fokus än är (utom i sökrutan och i öppna dialoger). Fokus går tillbaka till flikraden när
  panelen stängs.
- `src/ui/panelTabs.ts` ersätter `sheet.ts` och `panelCollapse.ts`. Ett fel från den gamla sheeten
  rättades på köpet: efter ett drag skickade webbläsaren ett klick som bytte storlek en gång till.

### Kartan: ett klick, ett urval

Badplatslagret lyssnade tidigare själv på klick. Med ett parklager som gjorde likadant hade ett
klick på en park gett två svar — "park X" och "ingen badplats" — och det senare nollställde
badplatsen och kunde stänga panelen. `src/map/picker.ts` har därför **en** klicklyssnare per
karta, som frågar lagren i ritordning (badplatser överst) och svarar med ett enda urval
`{ kind: 'bad' | 'park', id } | null`. Lagren ritar bara; de lyssnar inte. Samma modell används i
båda kartmotorerna (vår OpenLayers och Origos).

- **Parkernas symbol** är en numrerad fyrkant i grönt — skild från badplatsernas runda statussymboler
  i både form och färg (UX-06). Ytan ritas bara för vald eller hovrad park.
- **Symbolerna dekluttras**: åtta av tio parker ligger i centralorten och skulle annars staplas vid
  startzoom (FK-08). Högst rankad och vald park har företräde. Badplatserna dekluttras inte — deras
  varningar får aldrig döljas (FK-17).
- **En vald park passas in efter sin egen yta** (`fitTo`) i stället för en fast zoomnivå, och
  aldrig närmare än 0,5 m/px. Kartans storlek mäts synkront när panelen öppnas, annars räknade
  `fitTo` med den gamla, bredare ytan och parken hamnade delvis bakom panelen.
- **Attributionen** "Parker: © OpenStreetMap-bidragsgivare, ODbL" visas i kartan när parklagret
  syns (JK-02, JK-03). Wikipedia-texter bär källa och licens i varje textstycke (Bilaga C).
- **Vädret** (SMHI via `/api/vader`) visas för parker också. Det bröts ut ur badplatspanelen till
  `src/ui/weather.ts` i stället för att kopieras.

## Konsekvenser

- **Utfall 2026-10-18:** 20 kandidater, topp 10: Folkparken, Åbackarna, Klingsbergsparken,
  Strömparken, Karl Johans park, Vasaparken, Krusenhov, Ljuraparken, Enebyparken, Strömsholmen.
  Åtta av tjugo har artikel på svenska Wikipedia.
- **Storlek:** `parker.geojson` är 28,7 kB, 5,2 kB gzip — inom NFK-02:s 40 kB för Topp 10-data.
  Kritisk JS ökade med 4,5 kB gzip (160,3 → 164,8 kB av 180): symbolerna och panelen behövs från
  start, eftersom parkerna syns på kartan direkt.
- **Krav som nu uppfylls:** FK-08 (numrerade symboler utan kollision), FK-09 (lista och karta
  synkroniserade, även med tangentbord), FK-10 (detaljvy — utan bild, se nedan), FK-12 (motivering
  och belägg), DK-03 (lägesosäkerhet), DK-05 (metoden redovisad på plats), JK-03 (ODbL med
  `data/park/LICENSE-ODbL`), UX-02 och UX-03.
- **Kvar i Kärnfunktion A:** bilder (FK-10, JK-06 — kräver manuell granskning av rättigheter och
  identifierbara personer), djuplänk per park (FK-11), temafilter (FK-13). Topp 10 *sevärdheter*
  enligt §6.2 är inte gjord; parkerna är en avgränsad del av den.
- **Datakvalitet följer OSM.** En park utan registrerat utbud får 0 i utbud — det är OSM:s
  täckning, inte nödvändigtvis parken. Felaktigheter rättas i OpenStreetMap, och syns här vid nästa
  körning av verktyget.
- **Testat:** `src/map/picker.test.ts` (ett klick, ett svar; ritordning; träffytor) och
  `src/park/parker.data.test.ts` (rangordning, betyget = publicerad viktning, DK-02, DK-03, JK-03,
  licens på Wikipedia-text, inga naturreservat, budget). 112 tester gröna.
