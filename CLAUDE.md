# RaceTimer (FPVSBG) – Projektnotizen für Claude

Bitte auf Deutsch antworten. Entwickelt und getestet wird auf einem Mac (Chrome); der Timer soll auch auf Windows laufen.

## Was das ist
Fork von FPVGate C5MK (github.com/LouisHitchcock/FPVGateC5MK, Lizenz CC BY-NC-SA 4.0 – Hinweis „powered by FPVGate“ muss bleiben).
Ein ESP32-C5 hängt per USB (Web Serial) am Laptop, der Timer läuft im Browser. Die Firmware bleibt unverändert, alle Änderungen betreffen nur `web/`.
Der Timer muss über localhost laufen (ES-Module, Web Serial):
- `Start-Timer.command` (Mac) / `Start-Timer.bat` (Windows) → http://localhost:8765/timer/
- `Start-Simulator.command` / `.bat` → http://localhost:8766/timer/?sim (simulierter C5 + Race Manager)

## Wichtige Dateien
- `web/timer/index.html` – Oberfläche, CSS und Ablauf
- `web/timer/i18n.js` – alle Texte DE/EN (Standard DE)
- `web/timer/racemanager.js` – Anbindung an Jakobs FPVOOE Race Manager (Timing API v1)
- `web/laps.js` – Durchflug-Erkennung und Rundenzählung
- `web/dev/fake-c5.js`, `web/dev/fake-rm.js` – Simulatoren (Token mit „bad“ = ungültig, „reject“ = Ablehnung, „refly“ = erneut fliegen)
- `web/timer/brand.js` – Community-Aussehen (Name, Profilbild, Farbe), localStorage `racetimer.brand`; fehlt es, kommt beim Start das Willkommensfenster
- `web/assets/fpvsbg-avatar.png` – FPVSBG-Bild, nur lokal (gitignored, nicht in den ZIPs); im Timer über das Willkommensfenster setzen
- `scripts/package.sh [version]` – baut `dist/RaceTimer-Windows-….zip` und `dist/RaceTimer-macOS-….zip` (staged in mktemp, weil exFAT keine Rechte kennt)
- `.github/workflows/release.yml` – Tag `v*` pushen → beide ZIPs am GitHub-Release
- `.gitattributes` – .bat/.ps1 CRLF, .command/.pl/.sh LF
- `_backup-2026-12-06/` – Stand vor dem Umbau am 06.12.2026

## Design
- Name „<Community> RaceTimer“, rundes Profilbild links oben (ohne Bild: Initialen). Klick darauf öffnet das Aussehen-Fenster. Für FPVSBG: Name „FPVSBG“, Farbe #b82d1e.
- Dunkle Kacheln auf Hintergrund-Verlauf `--brand` → Schwarz (links oben nach rechts unten), ohne Höchstbreite. Kein festes FPVSBG-Branding im Code – das Projekt ist für andere Communities gedacht.
- Setup-Kacheln (Piloten, Race Manager, Optionen, RSSI) per Griff verschiebbar, zwei Spalten, Anordnung in localStorage `fpvsbg.layout`; Doppelklick auf Griff = Standard.
- Kanal-Farben hängen am Kanal-Platz (blau, orange, grün, gelb).
- Bedienung durch den Race Director am Laptop; Piloten sehen die Oberfläche normalerweise nicht.
- Start-Button (grün) fest ganz oben in der rechten Spalte, nicht verschiebbar. Modus-Knöpfe: Training blau, Rennen rot.
- Start bleibt 3-2-1-GO, kein zufällig verzögerter Start (bewusst so entschieden).

## Race Manager (Timing API v1, Leitfaden vom 06.12.2026)
- Testsystem: https://test-racemanager.fpvooe.com/api/timing/v1 (im Setup voreingestellt).
- Pro Rennen legt der Admin einen Zeitnahme-Provider an; dessen Token wird im Timer eingetragen. Token nie in Logs, Commits oder Chats.
- `GET /assignments/next` alle 3 s ohne Query-Parameter (204 = kein Heat).
- Meldung `POST /assignments/{id}/evidence`: je Pilot genau eine Zeile mit `slot`, `lapTimesMs` (ohne Holeshot), `holeshotMs`, `totalTimeMs` = Holeshot + Σ Runden, `declaredPosition`, `declaredStatus` (nur `finished` bei Zieldurchflug). Nie `null`, nie `0`, keine unbekannten Felder.
- Body-String + Idempotency-Key werden gespeichert und byte-gleich wiederholt; nach „Ablehnen“ neuer Key.
- Origins nur exakt http://localhost:8765 und :8766 (nicht 127.0.0.1).
- 401/403/429 kommen im Browser ohne CORS-Header als „Failed to fetch“ an.
- Limits: 120 Anfragen und 10 Uploads pro Minute; Assignment gilt 2 h.

## Stand (06.12.2026)
- Anbindung an das Testsystem funktioniert, Flugtest mit echtem C5 erfolgreich.
- Rundenkorrektur im Ergebnis (× Durchflug entfernen, ✂ Runde teilen): Alle Durchflüge nach GO stehen in `allPasses`, die Session wird daraus neu aufgebaut (`rebuildSession`). Nach dem Senden gesperrt, nach „Ablehnen“ wieder frei.
- Ergebnis nutzt eine eigene Kopie des Laufs (`run`: Piloten, Modus, Runden), nicht `cfg` – ein neuer Heat im Setup ändert ein angezeigtes Ergebnis nicht mehr.
- Letzter Lauf wird in localStorage `fpvsbg.lastRun` gesichert (bei jedem Durchflug, Ende, Korrektur, Senden); im Setup „Letztes Ergebnis … Anzeigen“. Holeshot steht in Ergebnistabelle und CSV (lap 0, type holeshot).
- Testpiepser bei Durchflug nur im Setup, abschaltbar (Checkbox unter „Rundenzeiten ansagen“, `cfg.setupBeep`).
- STOP nur mit Rückfrage (zweimal drücken / Esc zweimal), Leertaste startet im Setup, Esc im Countdown bricht ab (dann kein Ergebnis, nichts zu senden).

## Stand (12.12.2026)
- Ablauf: Setup → „Start“ → Heat-Vorschau (Zeilen mit Live-RSSI, „Heat starten“ = Leertaste, „Zurück“ = Esc) → Lauf → Ergebnis.
- Lauf: jede Pilotenzeile hat einen kompakten RSSI-Graphen (`rssi-graph.js`, `compact`/`history`) mit Entry/Exit-Griffen pro Pilot; erstes Ziehen schaltet auf eigene Werte.
- Ergebnis: DNF/DNS pro Pilot (`run.status`) → ans Ende gereiht; Meldung mit Zeiten + `declaredStatus` + `declaredPosition` als Vorschlag (bei Status vergibt der RM laut Leitfaden §4.6 keine Ränge, die Rennleitung bestätigt). DNS-Zeile nur Status + Position.
- Signal-Log des ganzen Heats (`web/timer/heatlog.js`, localStorage `fpvsbg.lastRunLog`, beim Ende gespeichert): Durchflug-Striche verschiebbar (`moved`/`orig`), Runden werden neu berechnet; Klick zoomt, ←/→ 0,01 s.
- Audio-Test-Knopf in der Kachel „Session-Einstellungen“ (früher Modus/Optionen); Stopp-Knopf mit Hinweis „2× Esc“.
- Pegel-Speicher je Session (localStorage `fpvsbg.session`: remember, startedAt, levels): Entry/Exit pro Pilot, gespeichert unter RM-`pilotProfileId` UND Name (Suche: ID, dann Name – so wirken Trainingspegel auch im RM-Heat; „Pilot N“ nie; Name von Hand ändern löscht die ID) werden beim Einpegeln gemerkt und bei jedem neuen Line-up übernommen (`applySessionLevels` in `applyChannels`). Schalter und „Neue Session“ in den Session-Einstellungen. Eigene Werte jetzt pro Pilot (`p.custom`), nicht mehr nur global.
- Ergebnis: Signal-Log klein unter jeder Pilotenzeile, Klick vergrößert (bearbeitbar).
- Session-Einstellungen: Modus oben mit eigenem Feld (Rennen: Runden, Mindestrundenzeit; Training: fest 5 s), dann „Erkennung“, „Ton & Ansagen“.
- „⏻ Beenden“ oben rechts (nicht im Lauf): POST `/__quit` mit Header `X-Timer-Quit: 1` an `mac/server.pl` bzw. `Start-Timer.ps1`; der Mac-Starter schließt danach sein Terminal-Fenster per osascript, unter Windows endet die .bat von selbst. Beenden löscht die Session (`wipeSession`: Aufstellung, `fpvsbg.session`, lastRun/-Log, RM-Outbox, RM-Token + „verbinden“ aus – Token ist pro Event neu); bleiben: `c5mk.roster`, RM-Adresse, Sprache, Branding, Layout, Ton-Einstellungen.
- Training: „↺ Runden zurücksetzen“ je Pilot (löscht Runden und Durchflüge, RSSI bleibt); „Session-Best“ je Pilot wie RotorHazard (schnellste Runde `bestLap`, schnellste 3 am Stück `best3`, nie über ein Zurücksetzen hinweg) in `fpvsbg.session.records` (bleibt bis „Neue Session“).

## Offen
- GitHub: https://github.com/TomElpunkt/FPV-Laptimer (öffentlich seit Dez. 2026, kein Fork, Branch main). Commits als TomElpunkt mit noreply-Adresse (nur in diesem Repo konfiguriert). `gh` ist angemeldet. Windows-Test erfolgreich (06.12.2026). Vorabversionen `v1.0.0-beta.1`, `v1.0.0-beta.2` (Sicherheits-Härtung: Host-Prüfung, Pfadprüfung, Header, HTTPS-Pflicht, CSV) veröffentlicht; Windows-Server von beta.2 noch auf echtem Windows testen (Tags mit „-“ = Pre-release). Später: ggf. öffentlich stellen und Tag `v1.0.0`.
- Direkte Download-Links in README.md und README.en.md zeigen auf eine feste Version – bei jedem neuen Release dort die Versionsnummer anpassen (Pre-releases zählen nicht als „latest“).
- Jeder veröffentlichte Build bekommt ein eigenes neues Release. Seit 19.12.2026 ohne „Beta“: v1.0.0, danach v1.0.1, v1.1.0 …
- Altes Offline-ZIP `../FPVGate-Timer-offline.zip` ist überholt – ersetzt durch `scripts/package.sh`.

## Stand (19.12.2026)
- Bis zu 8 Piloten (`MAX_PILOTS`): 5.–8. Platz auf R2 R4 R5 R7, Farben rot, türkis, pink, weiß. Nur im Simulator geprüft – Flugtest mit 8 VTX steht aus (Nachbarkanäle auf Raceband liegen nur 37 MHz auseinander).
- Mindestrundenzeit je Modus: `cfg.minLapS` (Rennen, 3 s) und `cfg.practiceMinLapS` (Training, 5 s), beide in den Session-Einstellungen.
- Training: unter der Rangliste „Alle Runden“ je Pilot (`renderLiveTimes`, wie im Ergebnis) bis „Runden zurücksetzen“; ab 5 Piloten ist der Zurücksetzen-Knopf nur „↺“.
- Liveansicht am Handy übers lokale Netz (Reiserouter GL.iNet): Kachel „Liveansicht“ (`timer/live.js`, eigener QR-Encoder `timer/qr.js`), Handy-Seite `web/live/index.html` (eine Datei; zwei Schalter „Piepser“ und „Zeitansage“, anfangs aus, nur im Training; im Rennen kein Handy-Ton, dort sagt die Anlage an). Der Timer postet jede Sekunde an `/__live` (nur localhost, Header `X-Timer-Live`, reines ASCII); `mac/server.pl` und `Start-Timer.ps1` öffnen nur solange eingeschaltet einen zweiten, nur lesenden Port (8865 / Sim 8866) mit genau `/`, `/state` und `/say` (Ansage als WAV vom Laptop: Mac `say`, Windows System.Speech, Text nur aus Zahlen). Kein `speechSynthesis` am Handy – am iPhone legt es den übrigen Ton lahm.
- Getestet: Mac-Timer (Simulator) + iPhone mit Firefox, Piepser und Ansage gehen. Offen: Windows (`Start-Timer.ps1`, Sprachdateien über System.Speech – Test beim nächsten Meetup), echter C5, Drucken der QR-Codes.
- Zuhause Mac, Rennen mit Windows-Laptop.

## Startrampe (20.12.2026)
- LED-Rampe mit eigenem ESP32-C5, Verbindung per Web Bluetooth (`web/timer/ramp.js`, Kachel „Startrampe“); Sketch: Arbeitsstand außerhalb des Repos in `../../Tinywhoop Start/rampe/RaceTimerRampe/`, die veröffentlichte Fassung liegt in `ramp/` (mit `ramp/README.md`), Änderungen dort nachziehen. C5 in der Antenne unverändert, kein zweiter ESP32, kein WLAN. Das Rampen-Board ist ein Seeed XIAO ESP32-C5; die beiliegende 2,4-GHz-Antenne muss am UFL-Anschluss stecken, ohne sie bricht die Bluetooth-Verbindung ab.
- Befehle: idle (Setup, Violett), preview (alle Pads gelb, bewusst keine Pilotenfarben), count 3/2/1, go (auch beim Trainingsstart), finish (weiß blinkt 5 s im 200-ms-Takt, dann Idle; `FINISH_MS` in ramp.js muss zum Sketch passen). Der Timer wartet nie auf die Rampe; nach Verbindungsverlust verbindet er sich selbst neu, nach Neuladen der Seite ist ein Klick nötig.
- Simulator: `web/dev/fake-ramp.js` (`window.__rampDrop()`). Offen: Test mit echter Hardware.
