**English** · [Deutsch](README.md)

# RaceTimer – FPV lap times with the ESP32-C5

A lap timer for FPV racing that runs entirely in the browser. An ESP32-C5 with
[C5MK firmware](https://github.com/LouisHitchcock/FPVGateC5MK) is plugged into a
laptop over USB and measures the signal strength of up to eight quads. Gate-pass
detection, lap counting and the interface all run in the browser. An internet
connection is only needed for the optional Race Manager link.

*powered by [FPVGate](https://fpvgate.xyz)* – a fork of FPVGate C5MK by Louis Hitchcock.

## Features

- Practice (open-ended laps) and race (3-2-1-GO, holeshot, first to N laps) for 1–8 pilots
- Live leaderboard with current, last and best lap and gaps, plus spoken lap times
- Lap corrections on the results: remove a false pass or split a lap where a pass was missed
- The last run is saved and survives a browser restart
- Results as CSV (including the holeshot)
- RSSI graph with adjustable thresholds; "Find my quad" finds the channel
- Pilot roster you drag onto the channels, import and export as JSON
- Link to the FPVOOE Race Manager (Timing API v1): fetch the heat, report the result
- Optional: start ramp with LEDs (ESP32-C5) over Bluetooth: heat preview, countdown, GO and finish, reconnects by itself after a dropout
- German and English interface
- **Your own look:** on first start you set your community name, profile picture and
  background colour. Change it any time by clicking the picture at the top left.

## Download and start

**Download directly (current version v1.1.0):**

### [⬇ Windows](https://github.com/TomElpunkt/FPV-Laptimer/releases/download/v1.1.0/RaceTimer-Windows-v1.1.0.zip) &nbsp;·&nbsp; [⬇ macOS](https://github.com/TomElpunkt/FPV-Laptimer/releases/download/v1.1.0/RaceTimer-macOS-v1.1.0.zip)

You only need the package for your system. You don't need the green "Code" button,
it is only for developers. Older versions are under **[Releases](../../releases)**.

Two packages are available under **[Releases](../../releases)**:

| Package | For | Start |
|---|---|---|
| `RaceTimer-Windows-….zip` | Windows 10/11 with Edge or Chrome | double-click `Start-Timer.bat` |
| `RaceTimer-macOS-….zip` | macOS with Chrome or Edge | double-click `Start-Timer.command` |

1. Unzip the package and connect the ESP32-C5 with a USB data cable.
2. Double-click the starter. A small window with the local web server opens, and the
   timer opens at `http://localhost:8765/timer/`.
3. On first start, choose your community's name, picture and colour.
4. Click "Connect receiver" and select the C5.

Safari can't talk to USB devices, so you need Chrome or Edge.
More details, and help with Windows SmartScreen or macOS Gatekeeper, are in
[LIESMICH.txt](LIESMICH.txt) (German).

**First start on Windows:** if SmartScreen says "Windows protected your PC", click
"More info" → "Run anyway". For spoken lap times in German, Windows needs a German
voice (Settings → Time & language → Language → add German).

**First start on macOS:** macOS blocks `Start-Timer.command` the first time, because it
was downloaded and isn't notarized by Apple. Since macOS 15 (Sequoia), right-click → Open
no longer helps. Do this once:

1. Double-click `Start-Timer.command`. When the warning appears, click **Done** (not "Move to Trash").
2. Open **System Settings → Privacy & Security**, scroll to the bottom and click **Open Anyway**
   next to `Start-Timer.command`. Confirm with **Open Anyway** and your password.
3. Do the same for `Start-Simulator.command` if you use it.

Or in Terminal, for the whole unzipped folder at once: type `xattr -dr com.apple.quarantine `
(with a space at the end), drag the `RaceTimer-macOS` folder into the window and press Enter.
This only removes the download mark from this folder; Gatekeeper stays on.

### User guide

Step by step as PDF: [English](docs/RaceTimer-Guide-EN.pdf) · [Deutsch](docs/RaceTimer-Anleitung-DE.pdf)

### Start ramp

Optional: LED start ramp with an ESP32-C5 over Bluetooth. Sketch and guide are in the [ramp/](ramp/) folder.

### Antenna

The antenna's 3D files are in [antenna/](antenna/) (STEP).

### Try it without hardware

`Start-Simulator.bat` or `Start-Simulator.command` starts the timer with a simulated
receiver (virtual quads) and a simulated Race Manager at
`http://localhost:8766/timer/?sim`.

## Live view on the phone

Pilots see their times on their own phone, with an optional voice. Laptop and
phones have to be on the same local network (travel router or Wi-Fi); no
internet is needed for this.

1. In the setup, switch on the **Live view (phone)** tile.
2. Enter the Wi-Fi name and password, then let the pilots scan the two QR codes
   (click to enlarge, with a print button).

- Use **2.4 GHz Wi-Fi only**: 5 GHz disturbs the video channels.
- If macOS or Windows asks whether to allow incoming connections: allow it (on
  Windows for the network the router is, usually "Private").
- Anyone on that Wi-Fi can open the page: names and times, nothing else. The
  timer can't be operated from there.
- Port 8865 (simulator 8866). Off = port closed.

## Race Manager

Enter the timing provider's access token in the setup under "Race Manager". The token
stays in this computer's browser and never belongs in a repository. The FPVOOE test
system is preset; change it under "API address". The Race Manager only accepts
requests from `http://localhost:8765` and `http://localhost:8766`, not from `127.0.0.1`.

## Project layout

```
web/timer/index.html     interface, flow, CSS
web/timer/i18n.js        all texts (German/English)
web/timer/brand.js       community look (name, picture, colour)
web/timer/racemanager.js Race Manager link (Timing API v1)
web/laps.js              gate-pass detection and lap counting
web/c5mk-link.js         USB connection to the C5 (Web Serial)
web/dev/                 simulators for the C5 and the Race Manager
Start-Timer.ps1/.bat     Windows: local web server (PowerShell)
mac/server.pl            macOS: local web server (Perl)
scripts/package.sh       builds both ZIPs into dist/
```

No build step: edit a file and press F5 in the timer.

## Building the packages

```bash
scripts/package.sh 1.0.0
```

creates `dist/RaceTimer-Windows-1.0.0.zip` and `dist/RaceTimer-macOS-1.0.0.zip`, plus the
same contents unzipped in `dist/RaceTimer-Windows/` and `dist/RaceTimer-macOS/`.
On GitHub the workflow `.github/workflows/release.yml` does this: push a tag such as
`v1.0.0` and both ZIPs are attached to the release.

## Licence

CC BY-NC-SA 4.0 (non-commercial, share alike); see [LICENSE.txt](LICENSE.txt). Based on
FPVGate C5MK by Louis Hitchcock. The "powered by FPVGate" notice stays in the interface.
Fonts: IBM Plex, SIL Open Font License (`web/assets/OFL.txt`).
