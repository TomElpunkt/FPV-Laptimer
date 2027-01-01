# Community-Variante mit WLAN (ungetestet)

> **Untested, provided by [LouisHitchcock](https://github.com/LouisHitchcock).**
> Diese Fassung des Rampen-Sketches stammt von Louis Hitchcock (Pull Request #1). Sie fügt eine
> optionale WLAN-HTTP-API und FPVGate-Webhooks hinzu. Sie wurde vom Repo-Betreiber **nicht auf
> Hardware getestet**. Bluetooth und WLAN teilen sich im ESP32-C5 dieselbe 2,4-GHz-Funkeinheit,
> Aussetzer sind möglich. Die Sicherheit ist minimal: keine Anmeldung, CORS offen.
> Für den Laptimer per Bluetooth empfohlen bleibt der getestete Sketch in [`../`](../README.md).
>
> *Untested, provided by LouisHitchcock. Not tested on hardware by the repo owner. Use the tested
> sketch in [`../`](../README.md) unless you need Wi-Fi / FPVGate.*

Sketch: [`RaceTimerRampe/RaceTimerRampe.ino`](RaceTimerRampe/RaceTimerRampe.ino)

---

# Startrampe / Start ramp

LED-Steuerung für eine Startrampe mit vier Pads. Der RaceTimer verbindet sich per Web Bluetooth
und schickt Vorschau, Countdown, GO und Finish. Der Timer läuft auch ohne Rampe.

Optional kann die Rampe zusätzlich eine **HTTP-API im WLAN** (inkl. mDNS und
FPVGate-Webhook-Kompatibilität) bereitstellen. Ohne WLAN-Zugangsdaten bleibt WLAN komplett aus
und nur Bluetooth läuft.

*English summary below.*

## Hardware

- Seeed Studio XIAO ESP32-C5. **Die beiliegende 2,4-GHz-Antenne muss angesteckt sein**, sonst bricht Bluetooth/WLAN ab.
- 64 LEDs WS2812B in einer Kette: 4 Pads mit je 2 Sticks zu 8 LEDs
- Daten: GPIO5 (Pad „MTDO“) → 74AHCT125 → 330 Ω → DIN der ersten LED
- Eigene 5-V-Versorgung für die LEDs, gemeinsame Masse mit dem ESP32, 1000 µF an der Einspeisung
- USB und die 5-V-Versorgung der Rampe nie gleichzeitig anschließen

## Flashen (Arduino IDE)

1. Boardpaket „esp32“ von Espressif installieren (getestet mit 4.0.0).
2. Bibliotheken NimBLE-Arduino (getestet mit 2.6.0) und Adafruit NeoPixel (1.16.0) installieren.
3. `RaceTimerRampe/RaceTimerRampe.ino` öffnen, Board „ESP32C5 Dev Module“, Standardeinstellungen, hochladen.

**Achtung:** Der Empfänger des RaceTimers ist auch ein ESP32-C5. Vor dem Flashen abstecken, sonst
wird seine Firmware überschrieben.

## Benutzen

Rampe einschalten. Nach etwa 2 Sekunden leuchten die Pads violett. Im Timer „Rampe verbinden“ klicken
und „RaceTimer-Rampe“ wählen. Nach einem ungewollten Neustart zeigt Pad 1 fünf Sekunden Rot
(Spannungseinbruch) oder Gelb (Absturz).

## Bluetooth-Protokoll (Version 1)

Kurze Schreibzugriffe auf eine Characteristic:

| Bytes (hex) | Bedeutung | Wirkung |
|---|---|---|
| `01` | IDLE | gedimmtes Violett |
| `02` + 4 × `r g b` | PREVIEW | Pad 1 bis 4 in den übergebenen Farben |
| `03 n` | COUNT | roter Puls, n = 3, 2, 1 |
| `04` | GO | Grün, 3 s voll, dann gedimmt |
| `05` | FINISH | Weiß blinkt 5 s, dann IDLE |
| `06 max` | BRIGHTNESS | Obergrenze der Helligkeit, 0 bis 255 |

| | UUID |
|---|---|
| Service | `65976425-fdb7-4b39-b9c0-42daa0923faf` |
| Befehle | `bb6aef24-0945-4273-97b1-bd889c5e7591` |
| Status | `535a5ff0-5993-4383-88cd-ed3633dd71c7` |
| WLAN (optional) | `8f1c7e3a-2b4d-4c9a-9e01-7d5f3a6b8c20` |

Die Finish-Dauer im Sketch muss zu `FINISH_MS` in `web/timer/ramp.js` passen.

## WLAN & HTTP-API (optional, z. B. für FPVGate)

Standardmäßig bleibt WLAN aus. Zum Aktivieren gibt es zwei Wege:

1. **Im Sketch:** `WIFI_SSID` und `WIFI_PASS` in `RaceTimerRampe.ino` eintragen.
2. **Zur Laufzeit per Bluetooth (ohne Neuflashen):** UTF-8-String `SSID\nPASSWORT` auf die
   Characteristic `WIFI_UUID` schreiben (leer schreiben deaktiviert WLAN wieder). Die Daten werden
   im NVS gespeichert; beim Lesen/Notify liefert `WIFI_UUID` den Status als JSON inkl. IP-Adresse.

Nach der Verbindung ist die Rampe per mDNS unter `http://racetimer-rampe.local` (`_http._tcp`,
TXT `type=fpvgate-ramp`) erreichbar und setzt CORS-Header (`Access-Control-Allow-Origin: *`).

### REST-API (`/api/v1/*`)

| Methode | Pfad | Body / Parameter | Wirkung |
|---|---|---|---|
| `GET` | `/api/v1/state` (oder `/status`) | — | JSON mit `protocol`, `fw`, `scene`, `brightness`, `pads`, `bleConnected`, `ip`, `host` |
| `POST` | `/api/v1/idle` | — | IDLE |
| `POST` | `/api/v1/preview` | optional `{"pads":[[r,g,b],...]}` oder `{"color":[r,g,b]}` / `?color=RRGGBB` | PREVIEW (ohne Angabe: alle Pads gelb) |
| `POST` | `/api/v1/count` | `?n=3` oder `{"n":3}` (`1..3`) | COUNT |
| `POST` | `/api/v1/go` | — | GO |
| `POST` | `/api/v1/finish` | — | FINISH |
| `POST` | `/api/v1/brightness` | `?value=80` oder `{"value":80}` (`0..255`) | BRIGHTNESS |
| `POST` | `/api/v1/wifi` | `{"ssid":"...","password":"..."}` (leere `ssid` deaktiviert WLAN) | WLAN-Zugangsdaten speichern |

### FPVGate-Webhook-Kompatibilität

Die Rampe kann direkt als LED-Controller in FPVGate eingetragen werden (IP oder über die
Gerätesuche):

| Pfad (`GET`/`POST`) | Wirkung |
|---|---|
| `/RaceStart` | GO |
| `/RaceStop` | FINISH |
| `/off` | IDLE |
| `/flash` | COUNT (roter Puls) |
| `/RaceColor?color=RRGGBB` | PREVIEW (alle Pads in der Farbe) |
| `/Lap`, `/GhostLap` | `200 OK` (lässt die GO-Anzeige ungestört) |
| `POST /webhook` | JSON `{effect, color, brightness}` |

## English

LED controller for a start ramp with four pads. RaceTimer connects over Web Bluetooth and sends
preview, countdown, GO and finish. Optionally, the ramp can also expose a Wi-Fi HTTP API (with
mDNS and FPVGate webhook compatibility) so Wi-Fi-based timers like FPVGate can control it too.

- **Hardware:** Seeed Studio XIAO ESP32-C5 with its 2.4 GHz antenna attached (Bluetooth/Wi-Fi drops
  out without it), 64 WS2812B LEDs in one chain, data from GPIO5 through a 74AHCT125 and 330 Ω. The
  LEDs need their own 5 V supply with common ground and 1000 µF. Never connect USB and the ramp's
  5 V supply at the same time.
- **Flashing:** Arduino IDE, Espressif "esp32" boards (tested with 4.0.0), NimBLE-Arduino (2.6.0),
  Adafruit NeoPixel (1.16.0), board "ESP32C5 Dev Module", default settings.
  Unplug the RaceTimer receiver first: it is an ESP32-C5 too, and its firmware would be overwritten.
- **Use (Bluetooth):** power the ramp, wait for the purple light, click "Connect ramp" and pick
  "RaceTimer-Rampe".
- **Use (Wi-Fi / HTTP API):** Wi-Fi is off by default (zero impact on BLE-only setups). Configure
  credentials either via `WIFI_SSID`/`WIFI_PASS` in the sketch or at runtime by writing
  `SSID\nPASSWORD` to BLE characteristic `WIFI_UUID` (`8f1c7e3a-2b4d-4c9a-9e01-7d5f3a6b8c20`; write
  an empty value to disable Wi-Fi). Once connected, the ramp advertises `racetimer-rampe.local`
  over mDNS (`_http._tcp`, `type=fpvgate-ramp`) and serves both the `/api/v1/*` REST API and
  FPVGate webhook endpoints (`/RaceStart`, `/RaceStop`, `/off`, `/flash`, `/RaceColor`, `/webhook`).
