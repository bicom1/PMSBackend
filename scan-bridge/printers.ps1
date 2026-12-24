$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$printers = @()
try {
  $printers = @(Get-Printer | ForEach-Object {
    $status = [string]$_.PrinterStatus
    $offline = $_.PrinterStatus -in @('Offline', 'Error', 'PaperOut', 'NotAvailable') -or $_.JobCount -lt 0
    [pscustomobject]@{
      name = $_.Name
      status = $status
      type = [string]$_.Type
      port = [string]$_.PortName
      driver = [string]$_.DriverName
      shared = [bool]$_.Shared
      available = -not $offline -and $status -ne 'Offline'
      network = ([string]$_.Type -match 'Connection|Network') -or ([string]$_.PortName -match '^(WSD|IP_|TCP|http)')
    }
  })
} catch {
  Add-Type -AssemblyName System.Drawing
  $printers = @([System.Drawing.Printing.PrinterSettings]::InstalledPrinters | ForEach-Object {
    [pscustomobject]@{
      name = $_
      status = 'Unknown'
      type = 'Local'
      port = ''
      driver = ''
      shared = $false
      available = $true
      network = $false
    }
  })
}

@{ printers = $printers } | ConvertTo-Json -Compress -Depth 4
