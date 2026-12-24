param(
  [Parameter(Mandatory = $true)][string]$PrinterName,
  [Parameter(Mandatory = $true)][string]$FilePath,
  [ValidateSet('portrait', 'landscape')][string]$Orientation = 'portrait',
  [switch]$Grayscale,
  [int]$Copies = 1,
  [string]$Pages = ''
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

$settings = New-Object System.Drawing.Printing.PrinterSettings
$settings.PrinterName = $PrinterName
if (-not $settings.IsValid) { throw "Printer unavailable: $PrinterName" }
$settings.Copies = [int16][Math]::Max(1, [Math]::Min(20, $Copies))

$ext = [IO.Path]::GetExtension($FilePath).ToLowerInvariant()
if ($ext -eq '.pdf') {
  $edge = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
  ) | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($edge) {
    $args = @(
      '--disable-gpu',
      '--kiosk-printing',
      "--print-to-printer=$PrinterName",
      $FilePath
    )
    $proc = Start-Process -FilePath $edge -ArgumentList $args -PassThru -WindowStyle Hidden
    if (-not $proc.WaitForExit(45000)) {
      try { $proc.Kill() } catch { }
      throw 'The printer did not finish the PDF job in time'
    }
    if ($proc.ExitCode -and $proc.ExitCode -ne 0) { throw "PDF printing failed with code $($proc.ExitCode)" }
    @{ printed = $true; printer = $PrinterName; mode = 'pdf' } | ConvertTo-Json -Compress
    exit 0
  }
  Start-Process -FilePath $FilePath -Verb PrintTo -ArgumentList "`"$PrinterName`"" -Wait
  @{ printed = $true; printer = $PrinterName; mode = 'shell' } | ConvertTo-Json -Compress
  exit 0
}

$image = [System.Drawing.Image]::FromFile($FilePath)
try {
  $document = New-Object System.Drawing.Printing.PrintDocument
  $document.PrinterSettings = $settings
  $document.DefaultPageSettings.Landscape = ($Orientation -eq 'landscape')
  $document.DefaultPageSettings.Color = -not $Grayscale
  $a4 = $document.PrinterSettings.PaperSizes | Where-Object { $_.PaperName -match 'A4' -or $_.Kind -eq [System.Drawing.Printing.PaperKind]::A4 } | Select-Object -First 1
  if ($a4) { $document.DefaultPageSettings.PaperSize = $a4 }
  $document.add_PrintPage({
    param($sender, $event)
    $bounds = $event.MarginBounds
    $ratio = [Math]::Min($bounds.Width / $image.Width, $bounds.Height / $image.Height)
    $width = [int]($image.Width * $ratio)
    $height = [int]($image.Height * $ratio)
    $x = $bounds.X + [int](($bounds.Width - $width) / 2)
    $y = $bounds.Y + [int](($bounds.Height - $height) / 2)
    if ($Grayscale) {
      $matrix = New-Object System.Drawing.Imaging.ColorMatrix
      $matrix.Matrix00 = 0.299; $matrix.Matrix01 = 0.299; $matrix.Matrix02 = 0.299
      $matrix.Matrix10 = 0.587; $matrix.Matrix11 = 0.587; $matrix.Matrix12 = 0.587
      $matrix.Matrix20 = 0.114; $matrix.Matrix21 = 0.114; $matrix.Matrix22 = 0.114
      $attrs = New-Object System.Drawing.Imaging.ImageAttributes
      $attrs.SetColorMatrix($matrix)
      $event.Graphics.DrawImage($image, (New-Object System.Drawing.Rectangle $x, $y, $width, $height), 0, 0, $image.Width, $image.Height, [System.Drawing.GraphicsUnit]::Pixel, $attrs)
    } else {
      $event.Graphics.DrawImage($image, $x, $y, $width, $height)
    }
    $event.HasMorePages = $false
  })
  $document.Print()
} finally {
  $image.Dispose()
}

@{ printed = $true; printer = $PrinterName; mode = 'image' } | ConvertTo-Json -Compress
