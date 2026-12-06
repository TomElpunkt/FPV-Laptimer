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

## Offen
- GitHub: https://github.com/TomElpunkt/FPV-Laptimer (privat, kein Fork, Branch main). Commits als TomElpunkt mit noreply-Adresse (nur in diesem Repo konfiguriert). `gh` ist angemeldet. Windows-Test erfolgreich (06.12.2026). Vorabversionen `v1.0.0-beta.1`, `v1.0.0-beta.2` (Sicherheits-Härtung: Host-Prüfung, Pfadprüfung, Header, HTTPS-Pflicht, CSV) veröffentlicht; Windows-Server von beta.2 noch auf echtem Windows testen (Tags mit „-“ = Pre-release). Später: ggf. öffentlich stellen und Tag `v1.0.0`.
- Altes Offline-ZIP `../FPVGate-Timer-offline.zip` ist überholt – ersetzt durch `scripts/package.sh`.
