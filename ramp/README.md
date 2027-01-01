# Startrampe / Start ramp

LED-Steuerung für eine Startrampe mit vier Pads. Der RaceTimer verbindet sich per Web Bluetooth
und schickt Vorschau, Countdown, GO und Finish. Der Timer läuft auch ohne Rampe.

*English summary below.*

## Hardware

- Seeed Studio XIAO ESP32-C5. **Die beiliegende 2,4-GHz-Antenne muss angesteckt sein**, sonst bricht Bluetooth ab.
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

## Protokoll (Version 1)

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

Die Finish-Dauer im Sketch muss zu `FINISH_MS` in `web/timer/ramp.js` passen.

## Community-Variante mit WLAN

Ungetestet, von LouisHitchcock: Sketch mit optionaler WLAN-HTTP-API und FPVGate-Webhooks in [community-wifi/](community-wifi/README.md).

## English

LED controller for a start ramp with four pads. RaceTimer connects over Web Bluetooth and sends
preview, countdown, GO and finish.

- **Hardware:** Seeed Studio XIAO ESP32-C5 with its 2.4 GHz antenna attached (Bluetooth drops out without it),
  64 WS2812B LEDs in one chain, data from GPIO5 through a 74AHCT125 and 330 Ω. The LEDs need their own
  5 V supply with common ground and 1000 µF. Never connect USB and the ramp's 5 V supply at the same time.
- **Flashing:** Arduino IDE, Espressif "esp32" boards (tested with 4.0.0), NimBLE-Arduino (2.6.0),
  Adafruit NeoPixel (1.16.0), board "ESP32C5 Dev Module", default settings.
  Unplug the RaceTimer receiver first: it is an ESP32-C5 too, and its firmware would be overwritten.
- **Use:** power the ramp, wait for the purple light, click "Connect ramp" and pick "RaceTimer-Rampe".
- **Community variant with Wi-Fi:** untested, provided by LouisHitchcock, see [community-wifi/](community-wifi/README.md).
