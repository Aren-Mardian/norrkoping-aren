# ADR-20 — Verktygslägets mätning går genom sajtens egen, testade kod

**Status:** Beslutad 2026-10-18. Rättar ett påstående i [ADR-18](ADR-18-full-upplosning-och-endast-sweref.md)
("mätnoggrannhet oförändrad, −0,034 %") och gör [TK-03](../kravspecifikation.md#tk-03) meningsfullt.

## Kontext

Kravspecen ägnar mätning mer utrymme än nästan något annat. §1.2 kallar mätning i rätt
referenssystem för "exakt den typen av fel en erfaren granskare letar efter", NFK-12 förbjuder
Web Mercator, TK-03 kräver ett test mot en känd sträcka, och projektmål M5 kräver **≤ 1 m per
1 000 m**.

Genomgången 2026-10-18 visade två saker:

1. **Origos mätkontroll räknade på en sfär.** Alla fyra ställen där Origo mäter — etiketter och
   segment i `style/drawstyles.js`, `geometry/getlength.js`, `geometry/getarea.js` och urvalslistans
   aggregat i `selectionmanager.js` — anropar `ol/sphere` med kartans projektion. Koordinaterna
   räknas om till lon/lat och avståndet beräknas på en sfär med radien 6 371 008,8 m. Verifierat i
   den vendorerade bundlen (`getLength(t, {projection: …})`, radien förekommer en gång).

   | Riktning, Norrköping (58,59° N) | 1 000 m mäts som | Avvikelse |
   |---|---|---|
   | Öst–väst | 996,44 m | −0,356 % |
   | Nord–syd | 998,27 m | −0,173 % |
   | Area | | −0,53 % |
   | *Planärt i SWEREF 99 TM, som jämförelse* | *999,66 m* | *−0,034 %* |

   FK-23 (≤ 0,5 %) och FK-24 (≤ 1 %) klarades. **M5 klarades inte**: 3,56 m per km öst–väst.
2. **Testerna gällde kod som ingen körde.** TK-03 och NFK-12 testar `shared/geo/measure.ts`, men
   ingen fil i appen importerade den. Testerna var gröna för en implementation som besökaren aldrig
   använde, medan sidfoten och ADR-18 påstod att mätningen skedde i SWEREF 99 TM.

## Beslut

1. **Origo byggs med en patch** (`tools/origo-patches/0001-matning-via-appens-matfunktion.patch`).
   Origos fyra mätställen importerar `getLength`/`getArea` från en ny modul,
   `geometry/measurehook.js`, i stället för från `ol/sphere`. Modulen frågar först
   `globalThis.__ORIGO_MEASURE__`. Svarar kroken med ett ändligt tal används det; annars räknar
   Origo exakt som förut. Patchen kan alltså aldrig göra mätningen sämre än originalet, och utan
   krok är beteendet oförändrat.
2. **Appen sätter kroken** i `src/origo/measureHook.ts`, innan Origo laddas, till
   `planarLengthOf`/`planarAreaOf` i `shared/geo/planar.ts`. Det är samma funktioner som TK-03 och
   FK-24-testet prövar. Kroken svarar bara för projektioner i vitlistan (`MEASURABLE_PROJECTIONS` —
   i dag enbart EPSG:3006). Web Mercator och okända geometrier (Origos buffertcirkel) lämnas till
   Origo, så NFK-12 kan aldrig brytas genom kroken.
3. **Patchen är spårbar.** `tools/build-origo.mjs` tillämpar `tools/origo-patches/*.patch` i
   namnordning med `git apply --check` först, och skriver varje patchs SHA-256 i
   `public/vendor/origo-2.10.0/VERSION.json`. Den incheckade bundlen är därmed exakt "tagg v2.10.0
   + de listade patcharna". `.gitattributes` håller patchfilerna i LF, så att `git apply` fungerar
   även på en maskin med `core.autocrlf`.
4. **Testerna knyter ihop kedjan.** `src/origo/measureHook.test.ts` prövar kroken med
   kontrollsträckan (999,66 m, inom M5), kräver att bundlen innehåller `__ORIGO_MEASURE__`, och
   jämför SHA-256 i `VERSION.json` med patchfilen på disk. `shared/geo/planar.test.ts` prövar
   arean mot en kontrollpolygon på 1 km², där PROJ ger 1 000 685,314 m² och planärt blir −0,0685 %.

## Konsekvenser

- **M5 uppfyllt:** 1 000 m mäts som 999,66 m (0,34 m fel), area −0,07 %. Verifierat i webbläsaren
  2026-10-18: en ritad linje fick etiketten "31,33 km" = exakt den planära längden 31 325,73 m.
- **TK-03 testar det som körs.** Testerna och verktyget delar `shared/geo/planar.ts`.
- **Bundlen växte med 368 byte** (2 612 022 → 2 612 390), ombyggd med samma Node (22.13.1) och
  Origos egen låsfil. SVG-filerna som kopieras med bundlen skilde sig bara i radslut och
  återställdes, så de inte syns som ändrade i git.
- **Ett fel i byggskriptet rättades på köpet.** Sidrelativa bilder hamnade i `public/img/img/` vid
  ombygge, eftersom sökvägen ändrats i ADR-15 men inte målnamnen.
- **Uppgradering av Origo** kräver att patchen prövas mot den nya taggen. `git apply --check`
  stoppar bygget om den inte går rent, i stället för att ge en halvpatchad bundle.
- **Sidfoten, Om projektet och `docs/referenssystem.md`** beskriver nu mätningen som den faktiskt
  sker.

## Alternativ som valdes bort

- **Lappa den minifierade bundlen med sök-och-ersätt.** Deterministiskt men ogranskbart, och
  minifierade namn ändras vid varje ombygge.
- **Eget mätverktyg på OpenLayers i stället för Origos.** Kravspecens reservplan i R6. Hade gett
  full kontroll men tappat Origos segmentetiketter, buffert (FK-25) och snappning.
- **Behålla sfären och ändra M5.** Att sänka ett krav för att det inte uppfylls är fel håll —
  särskilt när rätt lösning är 36 rader.
