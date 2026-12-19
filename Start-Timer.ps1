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

# Live view (switched on in the timer): a second, read-only listener for the local
# network. It serves the live page and the current times, nothing else.
$livePort = $Port + 100
$script:liveListener = $null
$script:liveState = [byte[]]@()

# This computer's addresses in the local network: the travel router's usual range
# first, then adapters with a gateway (virtual adapters have none).
function Get-LanIps {
  $list = @()
  foreach ($nic in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
    if ($nic.OperationalStatus -ne 'Up' -or $nic.NetworkInterfaceType -eq 'Loopback') { continue }
    $props = $nic.GetIPProperties()
    foreach ($a in $props.UnicastAddresses) {
      if ($a.Address.AddressFamily -ne 'InterNetwork') { continue }
      $ip = $a.Address.ToString()
      if ($ip.StartsWith('127.') -or $ip.StartsWith('169.254.')) { continue }
      $rank = if ($ip.StartsWith('192.168.8.')) { 0 } elseif ($props.GatewayAddresses.Count -gt 0) { 1 } else { 2 }
      $list += [pscustomobject]@{ Ip = $ip; Rank = $rank }
    }
  }
  @($list | Sort-Object Rank | ForEach-Object { $_.Ip })
}

# A lap announcement as a sound file, spoken by Windows: the phones only play it
# (an iPhone's own speech output silences the rest of the page's sound). The text
# is built here from numbers only.
function Get-SayWav([string]$query) {
  if ($query -cnotmatch '^l=(de|en)&n=([0-9]{1,3})&t=([0-9]{1,7})&b=([01])$') { return $null }
  $de = $Matches[1] -eq 'de'; $n = [int]$Matches[2]; $best = $Matches[4] -eq '1'
  $time = ([double]$Matches[3] / 100).ToString('0.00', [System.Globalization.CultureInfo]::InvariantCulture)
  if ($de) { $time = $time.Replace('.', ',') }
  $text = if (-not $n) { if ($de) { 'Ansage an' } else { 'Voice on' } }
          elseif ($de) { "Runde $n, $time" + $(if ($best) { ', Bestzeit' } else { '' }) }
          else { "Lap $n, $time" + $(if ($best) { ', best' } else { '' }) }
  Add-Type -AssemblyName System.Speech
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $wav = New-Object System.IO.MemoryStream
  try {
    $culture = [System.Globalization.CultureInfo]$(if ($de) { 'de-DE' } else { 'en-GB' })
    try { $synth.SelectVoiceByHints('NotSet', 'NotSet', 0, $culture) } catch { }
    $synth.SetOutputToWaveStream($wav)
    $synth.Speak($text)
    $synth.SetOutputToNull()
    return ,($wav.ToArray())
  }
  finally { $synth.Dispose(); $wav.Dispose() }
}

function Handle-Live($client) {
  try {
    $client.ReceiveTimeout = 1000
    $client.SendTimeout = 2000
    $stream = $client.GetStream()
    $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::ASCII, $false, 4096, $true)
    $line = $reader.ReadLine()
    for ($n = 0; $n -lt 100; $n++) { $hdr = $reader.ReadLine(); if ($null -eq $hdr -or $hdr -eq '') { break } }
    if (-not $line) { return }
    $parts = $line.Split(' ')
    $path = ($parts[1] -split '\?')[0]
    $query = if ($parts[1].Contains('?')) { $parts[1].Substring($parts[1].IndexOf('?') + 1) } else { '' }
    if ($parts[0] -ne 'GET') { Send-Response $stream 405 'Method Not Allowed' 'text/plain' ([byte[]]@()); return }
    # three fixed addresses, no file lookup from the request
    if ($path -eq '/') { Send-Response $stream 200 'OK' $types['.html'] ([System.IO.File]::ReadAllBytes((Join-Path $root 'live\index.html'))) }
    elseif ($path -eq '/state' -and $script:liveState.Length) { Send-Response $stream 200 'OK' $types['.json'] $script:liveState }
    elseif ($path -eq '/say' -and ($wav = Get-SayWav $query)) { Send-Response $stream 200 'OK' 'audio/wav' $wav }
    else { Send-Response $stream 404 'Not Found' 'text/plain' ([byte[]]@()) }
  }
  catch { }
  finally { $client.Close() }
}

function Set-Live([bool]$on) {
  if ($on -and -not $script:liveListener) {
    try {
      $l = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any, $livePort)
      $l.Start()
      $script:liveListener = $l
    } catch { }
  }
  if (-not $on) {
    if ($script:liveListener) { $script:liveListener.Stop(); $script:liveListener = $null }
    $script:liveState = [byte[]]@()
  }
}

function Handle-Client($client) {
  try {
    $client.ReceiveTimeout = 3000
    $stream = $client.GetStream()
    $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::ASCII, $false, 4096, $true)
    $line = $reader.ReadLine()
    $hostName = ''; $origin = ''; $quitHeader = $false; $liveHeader = ''; $length = 0
    for ($n = 0; $n -lt 100; $n++) {
      $hdr = $reader.ReadLine(); if ($null -eq $hdr -or $hdr -eq '') { break }
      if ($hdr -match '^Host:\s*(\S+)\s*$') { $hostName = $Matches[1].ToLowerInvariant() }
      elseif ($hdr -match '^Origin:\s*(\S+)\s*$') { $origin = $Matches[1].ToLowerInvariant() }
      elseif ($hdr -match '^X-Timer-Quit:\s*1\s*$') { $quitHeader = $true }
      elseif ($hdr -match '^X-Timer-Live:\s*([01])\s*$') { $liveHeader = $Matches[1] }
      elseif ($hdr -match '^Content-Length:\s*(\d{1,7})\s*$') { $length = [int]$Matches[1] }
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
    # Live view: the timer page sends the current times (1) or switches it off (0).
    # The page sends plain ASCII (other characters as \uXXXX).
    if ($method -eq 'POST' -and $path -eq '/__live') {
      if ($liveHeader -eq '' -or ($origin -ne '' -and $origin -ne "http://$hostName") -or $length -gt 262144) {
        Send-Response $stream 403 'Forbidden' 'text/plain' ([byte[]]@()); return
      }
      $chars = New-Object char[] $length
      $got = 0
      while ($got -lt $length) { $k = $reader.Read($chars, $got, $length - $got); if ($k -le 0) { break }; $got += $k }
      if ($liveHeader -eq '0') {
        Set-Live $false
        Send-Response $stream 200 'OK' $types['.json'] ([System.Text.Encoding]::ASCII.GetBytes('{}')); return
      }
      if ($got -eq $length) { $script:liveState = [System.Text.Encoding]::ASCII.GetBytes($chars) }
      Set-Live $true
      $ips = @(Get-LanIps | ForEach-Object { '"' + $_ + '"' }) -join ','
      $busy = if ($script:liveListener) { 'false' } else { 'true' }
      $json = "{`"port`":$livePort,`"ips`":[$ips],`"busy`":$busy}"
      Send-Response $stream 200 'OK' $types['.json'] ([System.Text.Encoding]::ASCII.GetBytes($json)); return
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
    [void]$waiting.Add([pscustomobject]@{ Client = $listener.AcceptTcpClient(); Since = [DateTime]::UtcNow; Live = $false })
  }
  while ($script:liveListener -and $script:liveListener.Pending()) {
    [void]$waiting.Add([pscustomobject]@{ Client = $script:liveListener.AcceptTcpClient(); Since = [DateTime]::UtcNow; Live = $true })
  }
  foreach ($w in @($waiting)) {
    $ready = $false
    try { $ready = $w.Client.Available -gt 0 } catch { }
    if ($ready) { [void]$waiting.Remove($w); if ($w.Live) { Handle-Live $w.Client } else { Handle-Client $w.Client } }
    elseif (([DateTime]::UtcNow - $w.Since).TotalSeconds -gt 10) { [void]$waiting.Remove($w); $w.Client.Close() }
  }
  Start-Sleep -Milliseconds 5
}
# "Beenden" in the timer: stop serving; the window closes when this script ends.
foreach ($w in @($waiting)) { try { $w.Client.Close() } catch { } }
$listener.Stop()
Set-Live $false
Write-Host '  Timer beendet.'
exit
