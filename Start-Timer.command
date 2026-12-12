#!/bin/bash
# FPVGate Lap Timer - offline starter for macOS. Double-click to start.
# Serves the "web" folder on http://localhost (this Mac only, no internet
# needed) and opens the timer in Chrome or Edge (Safari can't do USB serial).
# Stop: "Beenden" in the timer (closes this window too), or close this Terminal window.
cd "$(dirname "$0")" || exit 1

PORT=8765; SIM=""
if [ "$1" = "--sim" ]; then PORT=8766; SIM="?sim"; fi
URL="http://localhost:$PORT/timer/$SIM"

open_timer() {
  for app in "Google Chrome" "Microsoft Edge" "Chromium"; do
    if [ -d "/Applications/$app.app" ] || [ -d "$HOME/Applications/$app.app" ]; then
      open -na "$app" --args --app="$URL"
      return
    fi
  done
  echo "  Chrome oder Edge nicht gefunden - Safari kann nicht mit dem USB-Empfaenger reden."
  echo "  Bitte Google Chrome installieren und $URL darin oeffnen."
  open "$URL"
}

echo ""
echo "  FPVGate Lap Timer laeuft (offline)."
echo "  Adresse: $URL"
echo "  Beenden: im Timer oben auf \"Beenden\" - oder dieses Fenster schliessen."
echo ""

# Start the server; once it's listening, open the browser.
perl mac/server.pl web "$PORT" | while read -r line; do
  [ "$line" = "READY" ] && open_timer
done
STATUS=${PIPESTATUS[0]}
if [ "$STATUS" = "2" ]; then
  echo "  Port $PORT ist belegt - der Timer laeuft vermutlich schon. Oeffne ihn nur."
  open_timer
fi
if [ "$STATUS" = "3" ]; then
  # Quit from the timer: close this Terminal window once this script has ended.
  echo "  Timer beendet."
  if [ "$TERM_PROGRAM" = "Apple_Terminal" ]; then
    TTY=$(tty)
    nohup osascript -e 'delay 0.4' \
      -e "tell application \"Terminal\" to close (every window whose tty of selected tab is \"$TTY\")" \
      >/dev/null 2>&1 </dev/null &
    disown
  fi
  exit 0
fi
