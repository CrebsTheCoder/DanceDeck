param(
    [Parameter(Mandatory = $true)][string]$WebViewDirectory,
    [string]$NativeDirectory,
    [string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
$NativeDirectory = if ($NativeDirectory) { $NativeDirectory } else { Join-Path $PSScriptRoot '..\build-native' }
$OutputDirectory = if ($OutputDirectory) { $OutputDirectory } else { Join-Path $env:TEMP ("DanceDeck-ui-parity-" + [guid]::NewGuid().ToString('N')) }
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$fixture = Join-Path $root 'test-desktop-assets\fixture.apng'
$WebViewDirectory = (Resolve-Path -LiteralPath $WebViewDirectory).Path
$NativeDirectory = (Resolve-Path -LiteralPath $NativeDirectory).Path
New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
$assets = Join-Path $OutputDirectory 'assets'
New-Item -ItemType Directory -Force -Path $assets | Out-Null
if (-not (Test-Path -LiteralPath $fixture)) {
    $fixture = Join-Path $OutputDirectory 'fixture.apng'
    $ffmpeg = & node -p "require(require.resolve('ffmpeg-static', { paths: [process.argv[1]] }))" $root
    & $ffmpeg -hide_banner -loglevel error -y -f lavfi -i 'testsrc2=size=96x96:rate=12:duration=2' -plays 0 $fixture
    if ($LASTEXITCODE -ne 0) { throw 'Could not generate the visual comparison fixture.' }
}

$utf8NoBom = [Text.UTF8Encoding]::new($false)
for ($i = 1; $i -le 18; $i++) {
    Copy-Item -LiteralPath $fixture -Destination (Join-Path $assets ('character-{0:D2}.apng' -f $i)) -Force
}

$sha = [Security.Cryptography.SHA256]::Create()
$workshopItems = @()
for ($i = 1; $i -le 18; $i++) {
    $file = (Resolve-Path (Join-Path $assets ('character-{0:D2}.apng' -f $i))).Path
    $id = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($file.ToLowerInvariant()))).Replace('-', '').ToLowerInvariant()
    $workshopItems += [ordered]@{
        id = "$i"; title = "Workshop preview $('{0:D2}' -f $i)"; subscribers = 141 + $i
        format = 'APNG'; preview = "dance-asset://media/$id"
    }
}
$workshopFixture = Join-Path $OutputDirectory 'workshop.json'
[IO.File]::WriteAllText($workshopFixture, ($workshopItems | ConvertTo-Json -Depth 5 -Compress), $utf8NoBom)

foreach ($kind in @('webview2', 'avalonia')) {
    $profile = Join-Path $OutputDirectory $kind
    New-Item -ItemType Directory -Force -Path $profile | Out-Null
    $settings = [ordered]@{
        folders = @($assets); animations = @{}; hiddenAssets = @(); stage = @()
        beatSyncEnabled = $false; beatMotion = @{ curve = 'auto'; intensity = .9; offset = 0 }
        hideUpdatePrompt = $true; workshopCache = @{}; snapAlignment = $true
    }
    [IO.File]::WriteAllText((Join-Path $profile 'settings.json'), ($settings | ConvertTo-Json -Depth 8 -Compress), $utf8NoBom)
}

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class DeckParityWindows {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  public sealed class Info { public IntPtr Handle; public string Title; public Rect Bounds; }
  public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc callback, IntPtr state);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int length);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll", SetLastError=true)] static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int w, int h, uint flags);
  [DllImport("dwmapi.dll")] public static extern int DwmFlush();
  public static bool Raise(IntPtr hwnd) { return SetWindowPos(hwnd, new IntPtr(-1), 0, 0, 0, 0, 3); }
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int command);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hwnd);
  public static bool Resize(IntPtr hwnd, int x, int y, int width, int height) {
    return SetWindowPos(hwnd, IntPtr.Zero, x, y, width, height, 0x14);
  }
  public static Info[] WindowsForProcess(int processId) {
    var result = new List<Info>();
    EnumWindows((hwnd, _) => {
      uint owner; GetWindowThreadProcessId(hwnd, out owner);
      if (owner == processId && IsWindowVisible(hwnd)) {
        var text = new StringBuilder(256); GetWindowText(hwnd, text, text.Capacity);
        Rect bounds; GetWindowRect(hwnd, out bounds);
        result.Add(new Info { Handle=hwnd, Title=text.ToString(), Bounds=bounds });
      }
      return true;
    }, IntPtr.Zero);
    return result.ToArray();
  }
}
"@
[void][DeckParityWindows]::SetThreadDpiAwarenessContext([IntPtr](-4))

function Capture-NativeWindow([IntPtr]$handle, [string]$path) {
    $rect = New-Object DeckParityWindows+Rect
    [void][DeckParityWindows]::GetWindowRect($handle, [ref]$rect)
    $screen = [System.Windows.Forms.Screen]::FromHandle($handle).Bounds
    $left = [Math]::Max($screen.Left, $rect.Left); $top = [Math]::Max($screen.Top, $rect.Top)
    $right = [Math]::Min($screen.Right, $rect.Right); $bottom = [Math]::Min($screen.Bottom, $rect.Bottom)
    $width = $right - $left; $height = $bottom - $top
    if ($width -le 0 -or $height -le 0) { throw "Invalid native window bounds: $left,$top $width x $height" }
    $bitmap = [System.Drawing.Bitmap]::new($width, $height)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    [void][DeckParityWindows]::DwmFlush()
    $graphics.CopyFromScreen($left, $top, 0, 0, $bitmap.Size)
    $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose(); $bitmap.Dispose()
    return [ordered]@{
        file = [IO.Path]::GetFileName($path); bounds = @{ left=$left; top=$top; width=$width; height=$height }
        dpi = [DeckParityWindows]::GetDpiForWindow($handle)
    }
}

function Wait-Window([int]$processId, [string]$title, [DateTime]$deadline) {
    while ((Get-Date) -lt $deadline) {
        $matches = @([DeckParityWindows]::WindowsForProcess($processId) | Where-Object { $_.Title -eq $title })
        if ($matches.Count) { return $matches[0] }
        Start-Sleep -Milliseconds 50
    }
    throw "Window '$title' did not appear for PID $processId."
}

function Send-VisualState([string]$profile, [string]$state) {
    [IO.File]::WriteAllText((Join-Path $profile 'visual-state.txt'), $state, $utf8NoBom)
}

function Capture-App([string]$kind, [string]$directory) {
    $profile = Join-Path $OutputDirectory $kind
    foreach ($name in @('visual-library-ready.json','visual-character-ready.json','visual-workshop-ready.json','visual-tools-ready.json','visual-settings-ready.json','visual-ready.json','visual-error.json','visual-state.txt')) {
        $marker = Join-Path $profile $name
        if (Test-Path -LiteralPath $marker) { Remove-Item -LiteralPath $marker -Force }
    }
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = Join-Path $directory 'Dance Deck.exe'
    $start.WorkingDirectory = $directory
    $start.UseShellExecute = $false
    $start.Arguments = '--self-test --visual-test'
    $start.EnvironmentVariables['DANCEDECK_DATA'] = $profile
    $start.EnvironmentVariables['DANCEDECK_TEST_LIBRARY_ONLY'] = '1'
    $start.EnvironmentVariables['DANCEDECK_WORKSHOP_FIXTURE'] = $workshopFixture
    $start.EnvironmentVariables['DANCEDECK_VISUAL_COMPARE'] = '1'
    $process = [Diagnostics.Process]::Start($start)
    try {
    $deadline = (Get-Date).AddSeconds(90)
    $main = Wait-Window $process.Id 'Dance Deck' (Get-Date).AddSeconds(25)
    if (-not [DeckParityWindows]::Raise($main.Handle)) { throw "Could not raise $kind above other windows." }
    [void][DeckParityWindows]::SetForegroundWindow($main.Handle)
    $libraryReady = Join-Path $profile 'visual-library-ready.json'
    while (!(Test-Path -LiteralPath $libraryReady)) {
        $process.Refresh()
        if ($process.HasExited) { throw "$kind visual app exited early ($($process.ExitCode)). See $profile." }
        if ((Get-Date) -gt $deadline) { throw "$kind did not reach the library state. See $profile." }
        Start-Sleep -Milliseconds 75
    }
    $captures = [System.Collections.Generic.List[object]]::new()
    $main = Wait-Window $process.Id 'Dance Deck' (Get-Date).AddSeconds(10)
    [void][DeckParityWindows]::SetForegroundWindow($main.Handle); Start-Sleep -Milliseconds 250
    $captures.Add((Capture-NativeWindow $main.Handle (Join-Path $OutputDirectory "$kind-library.png")))

    [void][DeckParityWindows]::ShowWindow($main.Handle, 6)
    Start-Sleep -Milliseconds 200
    if (![DeckParityWindows]::IsIconic($main.Handle)) { throw "$kind did not minimize." }
    [void][DeckParityWindows]::ShowWindow($main.Handle, 9)
    Start-Sleep -Milliseconds 200
    if ([DeckParityWindows]::IsZoomed($main.Handle)) { [void][DeckParityWindows]::ShowWindow($main.Handle, 9) }
    $screen = [System.Windows.Forms.Screen]::FromHandle($main.Handle).WorkingArea
    if (![DeckParityWindows]::Resize($main.Handle, ($screen.Left + 100), ($screen.Top + 100), 1220, 850)) {
        throw "Could not resize $kind for the restored-window capture."
    }
    Start-Sleep -Milliseconds 1100
    $captures.Add((Capture-NativeWindow $main.Handle (Join-Path $OutputDirectory "$kind-library-restored.png")))
    [void][DeckParityWindows]::ShowWindow($main.Handle, 3)
    Start-Sleep -Milliseconds 350
    if (![DeckParityWindows]::IsZoomed($main.Handle)) { throw "$kind did not maximize." }

    Send-VisualState $profile 'character'
    $charReady = Join-Path $profile 'visual-character-ready.json'
    while (!(Test-Path -LiteralPath $charReady)) {
        $process.Refresh()
        if ($process.HasExited) { throw "$kind exited before Character Controls were ready." }
        if ((Get-Date) -gt $deadline) { throw "$kind did not open Character Controls." }
        Start-Sleep -Milliseconds 75
    }
    Start-Sleep -Milliseconds 200
    $windows = @([DeckParityWindows]::WindowsForProcess($process.Id))
    $character = $windows | Where-Object { $_.Title -like '*Character controls*' } | Select-Object -First 1
    if ($character) {
        $captures.Add((Capture-NativeWindow $main.Handle (Join-Path $OutputDirectory "$kind-library-controls.png")))
        $captures.Add((Capture-NativeWindow $character.Handle (Join-Path $OutputDirectory "$kind-character-controls.png")))
    }
    Start-Sleep -Milliseconds 250
    Send-VisualState $profile 'workshop'
    $workshopReady = Join-Path $profile 'visual-workshop-ready.json'
    while (!(Test-Path -LiteralPath $workshopReady)) {
        $process.Refresh()
        if ($process.HasExited) { throw "$kind exited before Workshop was ready." }
        if ((Get-Date) -gt $deadline) { throw "$kind did not reach the Workshop state." }
        Start-Sleep -Milliseconds 75
    }
    $main = Wait-Window $process.Id 'Dance Deck' (Get-Date).AddSeconds(5)
    $captures.Add((Capture-NativeWindow $main.Handle (Join-Path $OutputDirectory "$kind-workshop.png")))

    Send-VisualState $profile 'tools'
    $toolsReady = Join-Path $profile 'visual-tools-ready.json'
    while (!(Test-Path -LiteralPath $toolsReady)) {
        $process.Refresh()
        if ($process.HasExited) { throw "$kind exited before Tools were ready." }
        if ((Get-Date) -gt $deadline) { throw "$kind did not reach the Tools state." }
        Start-Sleep -Milliseconds 75
    }
    $main = Wait-Window $process.Id 'Dance Deck' (Get-Date).AddSeconds(5)
    $captures.Add((Capture-NativeWindow $main.Handle (Join-Path $OutputDirectory "$kind-tools.png")))

    Send-VisualState $profile 'settings'
    $settingsReady = Join-Path $profile 'visual-settings-ready.json'
    while (!(Test-Path -LiteralPath $settingsReady)) {
        $process.Refresh()
        if ($process.HasExited) { throw "$kind exited before Settings were ready." }
        if ((Get-Date) -gt $deadline) { throw "$kind did not reach the Settings state." }
        Start-Sleep -Milliseconds 75
    }
    $main = Wait-Window $process.Id 'Dance Deck' (Get-Date).AddSeconds(5)
    $captures.Add((Capture-NativeWindow $main.Handle (Join-Path $OutputDirectory "$kind-settings.png")))

    $quit = $null
    try { $quit = [Threading.EventWaitHandle]::OpenExisting('Local\DanceDeck.WebView2.Quit.Test'); $null = $quit.Set() } catch {}
    finally { if ($quit) { $quit.Dispose() } }
    $process.WaitForExit(12000) | Out-Null
    [IO.File]::WriteAllText((Join-Path $OutputDirectory "$kind-manifest.json"), ($captures | ConvertTo-Json -Depth 6), $utf8NoBom)
    return [pscustomobject]@{ Kind=$kind; PID=$process.Id; Exited=$process.HasExited; Captures=$captures.Count }
    } finally {
        if (!$process.HasExited) { $process.Kill(); $process.WaitForExit() }
        $process.Dispose()
    }
}

$reference = $WebViewDirectory
$native = $NativeDirectory
$results = @(
    (Capture-App 'webview2' $reference),
    (Capture-App 'avalonia' $native)
)
$results
Write-Host "Native screenshots saved under $OutputDirectory"
