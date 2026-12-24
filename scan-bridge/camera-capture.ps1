param(
  [string]$OutFile = "$env:TEMP\erc-camera.jpg"
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Capture.MediaCapture, Windows.Media.Capture, ContentType = WindowsRuntime]
$null = [Windows.Media.MediaProperties.ImageEncodingProperties, Windows.Media.MediaProperties, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Devices.Enumeration.DeviceInformation, Windows.Devices.Enumeration, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]

function Await($WinRtTask, $ResultType) {
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() |
    Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } |
    Select-Object -First 1
  $netTask = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}

function AwaitAction($WinRtTask) {
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() |
    Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } |
    Select-Object -First 1
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
}

$devices = Await ([Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync([Windows.Devices.Enumeration.DeviceClass]::VideoCapture)) ([Windows.Devices.Enumeration.DeviceInformationCollection])
if (-not $devices -or $devices.Count -eq 0) { throw 'No camera is connected' }
$preferred = if ($env:ERC_CAMERA_NAME) { $env:ERC_CAMERA_NAME } else { 'HD Camera' }
$camera = $devices | Where-Object { $_.Name -match [regex]::Escape($preferred) } | Select-Object -First 1
if (-not $camera) { $camera = $devices | Where-Object { $_.Name -match 'HD Camera' } | Select-Object -First 1 }
if (-not $camera) { $camera = $devices[0] }

$capture = [Windows.Media.Capture.MediaCapture]::new()
$settings = [Windows.Media.Capture.MediaCaptureInitializationSettings]::new()
$settings.VideoDeviceId = $camera.Id
$settings.StreamingCaptureMode = [Windows.Media.Capture.StreamingCaptureMode]::Video
AwaitAction ($capture.InitializeAsync($settings))
try { AwaitAction ($capture.StartPreviewAsync()) } catch { }
Start-Sleep -Seconds 3
$encoding = [Windows.Media.MediaProperties.ImageEncodingProperties]::CreateJpeg()
$warmup = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
AwaitAction ($capture.CapturePhotoToStreamAsync($encoding, $warmup))
$stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
AwaitAction ($capture.CapturePhotoToStreamAsync($encoding, $stream))
try { AwaitAction ($capture.StopPreviewAsync()) } catch { }
$stream.Seek(0)
$reader = [Windows.Storage.Streams.DataReader]::new($stream.GetInputStreamAt(0))
Await ($reader.LoadAsync([uint32]$stream.Size)) ([uint32]) | Out-Null
$bytes = New-Object byte[] $stream.Size
$reader.ReadBytes($bytes)
[IO.File]::WriteAllBytes($OutFile, $bytes)
$capture.Dispose()
@{ camera = $camera.Name; file = $OutFile; bytes = $bytes.Length } | ConvertTo-Json -Compress
