# FPVGate Lap Timer - offline starter for Windows.
# Serves the "web" folder on http://localhost (this computer only, no internet
# needed) and opens the timer in Edge or Chrome. Web Serial (USB) needs
# localhost or https, so double-clicking the HTML file alone isn't enough.
# Stop: "Beenden" in the timer (ends this script, so the window closes), or close this window.
param(
  [int]$Port = 8765,
  [switch]$Sim          # simulated receiver for GUI work without hardware
)

$ErrorActionPreference = 'Stop'
$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'web')).TrimEnd('\')
$rootPrefix = $root + '\'
# Only requests addressed to this computer by name (protects against DNS rebinding).
$allowedHosts = @("localhost:$Port", "127.0.0.1:$Port")
$url = "http://localhost:$Port/timer/" + $(if ($Sim) { '?sim' } else { '' })

$types = @{
  '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8'; '.mjs' = 'text/javascript; charset=utf-8'
  '.css' = 'text/css; charset=utf-8'; '.json' = 'application/json'; '.svg' = 'image/svg+xml'; '.png' = 'image/png'
  '.ico' = 'image/x-icon'; '.woff2' = 'font/woff2'; '.txt' = 'text/plain; charset=utf-8'; '.xml' = 'text/xml'
}

function Open-Timer {
  # An app window in Edge or Chrome (no tabs, no address bar); else the default browser.
  foreach ($b in @('msedge', 'chrome')) {
    try { Start-Process $b -ArgumentList "--app=$url"; return } catch { }
  }
  Start-Process $url
}

function Send-Response($stream, [int]$code, [string]$status, [string]$type, [byte[]]$body, [string]$extra = '') {
  $head = "HTTP/1.1 $code $status`r`nContent-Type: $type`r`nContent-Length: $($body.Length)`r`nCache-Control: no-cache`r`nX-Content-Type-Options: nosniff`r`nX-Frame-Options: SAMEORIGIN`r`nReferrer-Policy: no-referrer`r`nConnection: close`r`n$extra`r`n"
  $h = [System.Text.Encoding]::ASCII.GetBytes($head)
  $stream.Write($h, 0, $h.Length)
  if ($body.Length) { $stream.Write($body, 0, $body.Length) }
}

$listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
try { $listener.Start() }
catch {
  Write-Host "Port $Port ist belegt - der Timer laeuft vermutlich schon. Oeffne ihn nur."
  Open-Timer
  Start-Sleep -Seconds 3
  exit
}

Write-Host ''
Write-Host '  FPVGate Lap Timer laeuft (offline).'
Write-Host "  Adresse: $url"
Write-Host '  Beenden: im Timer oben auf "Beenden" - oder dieses Fenster schliessen.'
Write-Host ''
Open-Timer

function Handle-Client($client) {
  try {
    $client.ReceiveTimeout = 3000
    $stream = $client.GetStream()
    $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::ASCII, $false, 4096, $true)
    $line = $reader.ReadLine()
    $hostName = ''; $origin = ''; $quitHeader = $false
    for ($n = 0; $n -lt 100; $n++) {
      $hdr = $reader.ReadLine(); if ($null -eq $hdr -or $hdr -eq '') { break }
      if ($hdr -match '^Host:\s*(\S+)\s*$') { $hostName = $Matches[1].ToLowerInvariant() }
      elseif ($hdr -match '^Origin:\s*(\S+)\s*$') { $origin = $Matches[1].ToLowerInvariant() }
      elseif ($hdr -match '^X-Timer-Quit:\s*1\s*$') { $quitHeader = $true }
    }
    if (-not $line) { return }

    $parts = $line.Split(' ')
    $method = $parts[0]
    $target = $parts[1]
    $path = [System.Uri]::UnescapeDataString(($target -split '\?')[0])
    $query = if ($target.Contains('?')) { $target.Substring($target.IndexOf('?')) } else { '' }
    if ($allowedHosts -notcontains $hostName) {
      Send-Response $stream 403 'Forbidden' 'text/plain' ([byte[]]@()); return
    }
    # Quit: only from the timer page itself (a custom header can't be sent cross-site
    # without a preflight, which this server refuses).
    if ($method -eq 'POST' -and $path -eq '/__quit') {
      if (-not $quitHeader -or ($origin -ne '' -and $origin -ne "http://$hostName")) {
        Send-Response $stream 403 'Forbidden' 'text/plain' ([byte[]]@()); return
      }
      Send-Response $stream 200 'OK' 'text/plain' ([System.Text.Encoding]::ASCII.GetBytes('bye'))
      $script:quit = $true
      return
    }
    if ($method -ne 'GET' -and $method -ne 'HEAD') {
      Send-Response $stream 405 'Method Not Allowed' 'text/plain' ([byte[]]@()); return
    }

    # No control characters, drive letters, alternate streams or ".." segments.
    if ($path -match '[\x00-\x1f:]' -or $path -match '(^|[\\/])\.\.([\\/]|$)') {
      Send-Response $stream 403 'Forbidden' 'text/plain' ([byte[]]@()); return
    }
    $rel = $path.TrimStart('/').Replace('/', '\')
    $full = if ($rel) { [System.IO.Path]::GetFullPath((Join-Path $root $rel)) } else { $root }
    if ($full -ne $root -and -not $full.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
      Send-Response $stream 403 'Forbidden' 'text/plain' ([byte[]]@()); return
    }
    if (Test-Path -LiteralPath $full -PathType Container) {
      if (-not $path.EndsWith('/')) {
        # /timer -> /timer/ so the page's relative imports resolve
        Send-Response $stream 301 'Moved Permanently' 'text/plain' ([byte[]]@()) "Location: $path/$query`r`n"; return
      }
      $full = Join-Path $full 'index.html'
    }
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
      Send-Response $stream 404 'Not Found' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Nicht gefunden')); return
    }

    $ext = [System.IO.Path]::GetExtension($full).ToLowerInvariant()
    $type = if ($types.ContainsKey($ext)) { $types[$ext] } else { 'application/octet-stream' }
    $body = if ($method -eq 'HEAD') { [byte[]]@() } else { [System.IO.File]::ReadAllBytes($full) }
    Send-Response $stream 200 'OK' $type $body
  }
  catch { }
  finally { $client.Close() }
}

# Browsers open spare connections that send nothing for a while. Accept
# everything, and serve each connection only once its request has arrived,
# so an idle one never holds up the others.
$waiting = New-Object System.Collections.ArrayList
$script:quit = $false
while (-not $script:quit) {
  while ($listener.Pending()) {
    [void]$waiting.Add([pscustomobject]@{ Client = $listener.AcceptTcpClient(); Since = [DateTime]::UtcNow })
  }
  foreach ($w in @($waiting)) {
    $ready = $false
    try { $ready = $w.Client.Available -gt 0 } catch { }
    if ($ready) { [void]$waiting.Remove($w); Handle-Client $w.Client }
    elseif (([DateTime]::UtcNow - $w.Since).TotalSeconds -gt 10) { [void]$waiting.Remove($w); $w.Client.Close() }
  }
  Start-Sleep -Milliseconds 5
}
# "Beenden" in the timer: stop serving; the window closes when this script ends.
foreach ($w in @($waiting)) { try { $w.Client.Close() } catch { } }
$listener.Stop()
Write-Host '  Timer beendet.'
exit
