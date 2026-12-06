#!/bin/bash
# Lap timer with a simulated receiver: for working on the GUI without hardware.
cd "$(dirname "$0")" || exit 1
exec ./Start-Timer.command --sim
