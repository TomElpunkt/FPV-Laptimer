@echo off
rem Lap Timer mit simuliertem Empfaenger - zum Testen der Oberflaeche ohne Hardware
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-Timer.ps1" -Sim -Port 8766
