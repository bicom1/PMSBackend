param(
  [ValidateSet('list', 'scan')]
  [string]$Action = 'list',
  [string]$DeviceId = '',
  [string]$OutDir = '',
  [int]$Dpi = 300,
  [switch]$Color,
  [switch]$Feeder
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Get-WiaManager {
  try {
    return New-Object -ComObject WIA.DeviceManager
  } catch {
    throw "Windows Image Acquisition is not available: $($_.Exception.Message)"
  }
}

function Get-WiaDevices {
  $manager = Get-WiaManager
  $devices = @()
  foreach ($info in @($manager.DeviceInfos)) {
    $type = 0
    try { $type = [int]$info.Type } catch { $type = 0 }
    if ($type -ne 1) { continue }
    $name = ''
    try { $name = [string]$info.Properties.Item('Name').Value } catch { $name = [string]$info.DeviceID }
    $devices += [pscustomobject]@{
      id = [string]$info.DeviceID
      name = $name
      driver = 'WIA'
      kind = 'scanner'
    }
  }
  return $devices
}

function Find-Naps2 {
  $candidates = @(
    "$env:ProgramFiles\NAPS2\NAPS2.Console.exe",
    "${env:ProgramFiles(x86)}\NAPS2\NAPS2.Console.exe",
    "$env:LOCALAPPDATA\NAPS2\NAPS2.Console.exe"
  )
  foreach ($path in $candidates) {
    if ($path -and (Test-Path $path)) { return $path }
  }
  $cmd = Get-Command 'NAPS2.Console.exe' -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return $null
}

function Get-Naps2Devices {
  $exe = Find-Naps2
  if (-not $exe) { return @() }
  $devices = @()
  foreach ($driver in @('wia', 'twain')) {
    try {
      $output = & $exe --listdevices --driver $driver 2>$null
      foreach ($line in @($output)) {
        $name = ([string]$line).Trim()
        if (-not $name) { continue }
        $devices += [pscustomobject]@{
          id = "naps2:${driver}:${name}"
          name = $name
          driver = $driver.ToUpper()
          kind = 'scanner'
        }
      }
    } catch {
      # Driver stack may be missing; WIA listing still applies.
    }
  }
  return $devices
}

if ($Action -eq 'list') {
  $all = @()
  $all += Get-WiaDevices
  $all += Get-Naps2Devices
  $unique = @{}
  $result = @()
  foreach ($device in $all) {
    $key = "$($device.driver)|$($device.name)|$($device.id)"
    if ($unique.ContainsKey($key)) { continue }
    $unique[$key] = $true
    $result += $device
  }
  @{ devices = @($result) } | ConvertTo-Json -Compress -Depth 4
  exit 0
}

if (-not $OutDir) { throw 'OutDir is required' }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

function Save-WiaScan {
  $manager = Get-WiaManager
  $info = $null
  foreach ($item in @($manager.DeviceInfos)) {
    if ([string]$item.DeviceID -eq $DeviceId) { $info = $item; break }
  }
  if (-not $info) { throw 'The selected scanner is not connected' }
  $device = $info.Connect()
  try {
    if ($Feeder) {
      try { $device.Properties.Item('Document Handling Select').Value = 1 } catch { }
    }
    try { $device.Properties.Item('Pages').Value = 1 } catch { }
  } catch { }
  $wiaItem = $device.Items.Item(1)
  try { $wiaItem.Properties.Item('Horizontal Resolution').Value = $Dpi } catch { }
  try { $wiaItem.Properties.Item('Vertical Resolution').Value = $Dpi } catch { }
  try { $wiaItem.Properties.Item('Current Intent').Value = $(if ($Color) { 1 } else { 2 }) } catch { }
  $jpeg = '{B96B3CAE-0728-11D3-9D7B-0000F81EF32E}'
  $files = @()
  $index = 1
  do {
    $image = $wiaItem.Transfer($jpeg)
    $path = Join-Path $OutDir ("page-{0:D2}.jpg" -f $index)
    if (Test-Path $path) { Remove-Item $path -Force }
    $image.SaveFile($path)
    $files += $path
    $index += 1
    $more = $false
    if ($Feeder) {
      try {
        $status = [int]$device.Properties.Item('Document Handling Status').Value
        $more = (($status -band 1) -eq 1) -and $index -le 20
      } catch { $more = $false }
    }
  } while ($more)
  return $files
}

function Save-Naps2Scan {
  $exe = Find-Naps2
  if (-not $exe) { throw 'NAPS2 is not installed on this computer' }
  $parts = $DeviceId.Split(':', 3)
  $driver = $parts[1]
  $name = $parts[2]
  $pattern = Join-Path $OutDir 'page-$(nn).jpg'
  $args = @('-o', $pattern, '--driver', $driver, '--device', $name, '--dpi', "$Dpi", '--source', $(if ($Feeder) { 'feeder' } else { 'glass' }))
  if (-not $Color) { $args += @('--bitdepth', 'gray') }
  & $exe @args
  if ($LASTEXITCODE -ne 0) { throw "NAPS2 scan failed with code $LASTEXITCODE" }
  return @(Get-ChildItem $OutDir -Filter 'page-*.jpg' | Sort-Object Name | ForEach-Object { $_.FullName })
}

$saved = @()
if ($DeviceId.StartsWith('naps2:')) {
  $saved = Save-Naps2Scan
} else {
  $saved = Save-WiaScan
}

if (-not $saved -or $saved.Count -eq 0) { throw 'The scanner did not return a page' }
@{ files = @($saved) } | ConvertTo-Json -Compress
