[English](README.en.md) · **Deutsch**

# RaceTimer – FPV-Rundenzeiten mit dem ESP32-C5

Ein Rundentimer für FPV-Rennen, der komplett im Browser läuft. Ein ESP32-C5 mit
[C5MK-Firmware](https://github.com/LouisHitchcock/FPVGateC5MK) hängt per USB am
Laptop und misst die Signalstärke von bis zu acht Quads. Die Durchflug-Erkennung,
die Rundenzählung und die Oberfläche laufen im Browser. Internet braucht es nur
für die optionale Anbindung an einen Race Manager.

*powered by [FPVGate](https://fpvgate.xyz)* – ein Fork von FPVGate C5MK von Louis Hitchcock.

## Funktionen

- Training (Runden ohne Ende) und Rennen (3-2-1-GO, Holeshot, Runden bis zum Sieg) für 1–8 Piloten
- Live-Rangliste mit aktueller, letzter und bester Runde und Abstand, dazu Sprachansage der Rundenzeiten
- Rundenkorrektur im Ergebnis: falschen Durchflug entfernen oder verpasste Runde teilen
- Der letzte Lauf wird gesichert und übersteht so auch einen Neustart des Browsers
- Ergebnis als CSV (mit Holeshot)
- RSSI-Graph und einstellbare Schwellen, „Quad suchen“ findet den Kanal
- Pilotenliste zum Ziehen auf die Kanäle, Import und Export als JSON
- Anbindung an den FPVOOE Race Manager (Timing API v1): Heat abholen, Ergebnis melden
- Optional: Startrampe mit LEDs (ESP32-C5) per Bluetooth: Heat-Vorschau, Countdown, GO und Finish, verbindet sich nach einem Abbruch selbst neu
- Deutsch und Englisch
- **Eigenes Aussehen:** Beim ersten Start legt ihr Community-Name, Profilbild und
  Hintergrundfarbe fest. Ändern geht jederzeit mit einem Klick auf das Bild oben links.

## Download und Start

**Direkt herunterladen (aktuelle Version v1.1.0):**

### [⬇ Windows](https://github.com/TomElpunkt/FPV-Laptimer/releases/download/v1.1.0/RaceTimer-Windows-v1.1.0.zip) &nbsp;·&nbsp; [⬇ macOS](https://github.com/TomElpunkt/FPV-Laptimer/releases/download/v1.1.0/RaceTimer-macOS-v1.1.0.zip)

Du brauchst nur das Paket für dein System. Den grünen Button „Code“ brauchst du nicht,
der ist nur für Entwickler. Ältere Versionen stehen unter **[Releases](../../releases)**.

Unter **[Releases](../../releases)** gibt es zwei Pakete:

| Paket | Für | Starten |
|---|---|---|
| `RaceTimer-Windows-….zip` | Windows 10/11 mit Edge oder Chrome | `Start-Timer.bat` doppelklicken |
| `RaceTimer-macOS-….zip` | macOS mit Chrome oder Edge | `Start-Timer.command` doppelklicken |

1. ZIP entpacken und den ESP32-C5 per USB-Datenkabel anstecken.
2. Den Starter doppelklicken. Ein kleines Fenster mit dem lokalen Webserver geht auf,
   und der Timer öffnet sich unter `http://localhost:8765/timer/`.
3. Beim ersten Mal Name, Bild und Farbe eurer Community wählen.
4. „Empfänger verbinden“ drücken und den C5 auswählen.

Safari kann nicht mit USB-Geräten reden, deshalb braucht es Chrome oder Edge.
Mehr Details und Hilfe bei Windows-SmartScreen stehen in [LIESMICH.txt](LIESMICH.txt).

**Erster Start am Mac:** macOS blockt `Start-Timer.command` beim ersten Mal, weil die Datei
aus dem Internet kommt und nicht von Apple beglaubigt ist. Seit macOS 15 (Sequoia) hilft
Rechtsklick → Öffnen nicht mehr. Einmalig so freigeben:

1. `Start-Timer.command` doppelklicken. Die Warnung mit **Fertig** schließen (nicht „In den Papierkorb“).
2. **Systemeinstellungen → Datenschutz & Sicherheit** öffnen, ganz nach unten scrollen und bei
   `Start-Timer.command` auf **Trotzdem öffnen** klicken. Mit **Trotzdem öffnen** und dem Passwort bestätigen.
3. Dasselbe für `Start-Simulator.command`, falls du den Simulator nutzt.

Oder im Terminal für den ganzen entpackten Ordner auf einmal: `xattr -dr com.apple.quarantine `
tippen (mit Leerzeichen am Ende), den Ordner `RaceTimer-macOS` ins Fenster ziehen und Enter drücken.
Das entfernt nur die Download-Markierung dieses Ordners, der Schutz von macOS bleibt an.

### Anleitung

Schritt für Schritt als PDF: [Deutsch](docs/RaceTimer-Anleitung-DE.pdf) · [English](docs/RaceTimer-Guide-EN.pdf)

### Startrampe

Optional: LED-Startrampe mit ESP32-C5 per Bluetooth. Sketch und Anleitung liegen im Ordner [ramp/](ramp/).

### Antenne

Die 3D-Dateien der Antenne liegen im Ordner [antenna/](antenna/) (STEP).

### Ohne Hardware ausprobieren

`Start-Simulator.bat` bzw. `Start-Simulator.command` startet den Timer mit einem
simulierten Empfänger (virtuelle Quads) und einem simulierten Race Manager
unter `http://localhost:8766/timer/?sim`.

## Liveansicht am Handy

Piloten sehen ihre Zeiten am eigenen Handy, mit abschaltbarer Ansage. Laptop und
Handys müssen im selben lokalen Netz sein (Reiserouter oder WLAN), Internet ist
dafür nicht nötig.

1. Im Setup die Kachel **Liveansicht (Handy)** einschalten.
2. WLAN-Name und Passwort eintragen, dann die beiden QR-Codes scannen lassen
   (Klick vergrößert, dort auch Drucken).

- Nur **2,4-GHz-WLAN** verwenden, 5 GHz stört die Videokanäle.
- Fragt Mac oder Windows, ob eingehende Verbindungen erlaubt sind: erlauben
  (unter Windows für das Netz, in dem der Router ist, meist „Privat“).
- Wer im WLAN ist, kann die Seite öffnen: Namen und Zeiten, sonst nichts.
  Bedienen lässt sich der Timer von dort nicht.
- Port 8865 (Simulator 8866). Aus = Port geschlossen.

## Race Manager

Im Setup unter „Race Manager“ den Zugangs-Token des Zeitnahme-Providers eintragen.
Der Token bleibt im Browser dieses Rechners und gehört nie in ein Repository.
Voreingestellt ist das FPVOOE-Testsystem. Die Adresse lässt sich unter
„API-Adresse“ ändern. Der Race Manager akzeptiert nur Anfragen von
`http://localhost:8765` und `http://localhost:8766`, nicht von `127.0.0.1`.

## Aufbau

```
web/timer/index.html     Oberfläche, Ablauf, CSS
web/timer/i18n.js        alle Texte (DE/EN)
web/timer/brand.js       Community-Aussehen (Name, Bild, Farbe)
web/timer/racemanager.js Race-Manager-Anbindung (Timing API v1)
web/laps.js              Durchflug-Erkennung und Rundenzählung
web/c5mk-link.js         USB-Verbindung zum C5 (Web Serial)
web/dev/                 Simulatoren für C5 und Race Manager
Start-Timer.ps1/.bat     Windows: lokaler Webserver (PowerShell)
mac/server.pl            macOS: lokaler Webserver (Perl)
scripts/package.sh       baut die beiden ZIPs nach dist/
```

Ändern geht ohne Build-Schritt: Datei bearbeiten und im Timer F5 drücken.

## Pakete bauen

```bash
scripts/package.sh 1.0.0
```

legt `dist/RaceTimer-Windows-1.0.0.zip` und `dist/RaceTimer-macOS-1.0.0.zip` an.
Auf GitHub erledigt das der Workflow `.github/workflows/release.yml`: Ein Tag wie
`v1.0.0` pushen, dann hängen beide ZIPs am Release.

## Lizenz

CC BY-NC-SA 4.0 (nicht-kommerziell, Weitergabe unter gleichen Bedingungen), siehe
[LICENSE.txt](LICENSE.txt). Basiert auf FPVGate C5MK von Louis Hitchcock. Der Hinweis
„powered by FPVGate“ bleibt in der Oberfläche stehen. Schriften: IBM Plex, SIL Open
Font License (`web/assets/OFL.txt`).
