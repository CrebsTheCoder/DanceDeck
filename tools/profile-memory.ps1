param(
    [int]$RootProcessId = 0,
    [int]$Samples = 15,
    [int]$IntervalMilliseconds = 1000,
    [string]$OutputPath = 'reports/memory-profile.json',
    [string]$Label = 'live'
)
$ErrorActionPreference = 'Stop'
if ($Samples -lt 1 -or $IntervalMilliseconds -lt 100) { throw 'Invalid sampling interval or count.' }
if (-not ('DanceDeckMemory' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DanceDeckMemory {
    [StructLayout(LayoutKind.Sequential)] public struct Counters {
        public uint Size, PageFaults;
        public UIntPtr PeakWorkingSet, WorkingSet, PeakPagedPool, PagedPool, PeakNonPagedPool, NonPagedPool;
        public UIntPtr Pagefile, PeakPagefile, PrivateBytes, PrivateWorkingSet;
        public ulong SharedCommit;
    }
    [DllImport("psapi.dll", SetLastError=true)] static extern bool GetProcessMemoryInfo(IntPtr process, ref Counters counters, uint size);
    public static Counters Read(IntPtr handle) {
        var c = new Counters { Size = (uint)Marshal.SizeOf<Counters>() };
        if (!GetProcessMemoryInfo(handle, ref c, c.Size)) throw new System.ComponentModel.Win32Exception();
        return c;
    }
}
'@
}
$inventory = @(Get-CimInstance Win32_Process)
if (-not $RootProcessId) {
    $roots = @($inventory | Where-Object Name -eq 'Dance Deck.exe')
    if ($roots.Count -ne 1) { throw 'Specify -RootProcessId when zero or multiple Dance Deck instances exist.' }
    $RootProcessId = $roots[0].ProcessId
}
$rows = @()
for ($sample = 0; $sample -lt $Samples; $sample++) {
    if ($sample -gt 0) { Start-Sleep -Milliseconds $IntervalMilliseconds }
    $inventory = @(Get-CimInstance Win32_Process)
    $ids = [System.Collections.Generic.HashSet[int]]::new()
    [void]$ids.Add($RootProcessId)
    do {
        $changed = $false
        foreach ($entry in $inventory) {
            if ($ids.Contains([int]$entry.ParentProcessId)) { $changed = $ids.Add([int]$entry.ProcessId) -or $changed }
        }
    } while ($changed)
    $time = [DateTimeOffset]::UtcNow.ToString('o')
    foreach ($entry in $inventory | Where-Object { $ids.Contains([int]$_.ProcessId) }) {
        try {
            $process = Get-Process -Id $entry.ProcessId -ErrorAction Stop
            $c = [DanceDeckMemory]::Read($process.Handle)
            $role = switch ($entry.Name) {
                'Dance Deck.exe' { 'Desktop host' }
                'DanceDeck.Renderer.exe' { 'Native renderer' }
                'dance-deck-backend.exe' { 'Rust backend' }
                'dance-deck-media.exe' { 'Rust media worker' }
                'node.exe' { 'Unexpected Node process' }
                'ffmpeg.exe' { 'Animation decoder' }
                'msedgewebview2.exe' {
                    if ($entry.CommandLine -match '--type=([^ ]+)') { 'WebView2 ' + $Matches[1] } else { 'WebView2 browser' }
                }
                default { $entry.Name }
            }
            # Retain only the source filename, not other command-line contents.
            $source = $null
            if ($entry.Name -eq 'ffmpeg.exe' -and $entry.CommandLine -match '-i\s+(?:"([^"]+)"|(\S+))') {
                $source = Split-Path ($Matches[1] + $Matches[2]) -Leaf
            }
            $rows += [pscustomobject]@{
                sample = $sample; time = $time; pid = [int]$entry.ProcessId; parentPid = [int]$entry.ParentProcessId
                role = $role; source = $source
                privateWorkingSetMB = [Math]::Round($c.PrivateWorkingSet.ToUInt64() / 1MB, 2)
                workingSetMB = [Math]::Round($c.WorkingSet.ToUInt64() / 1MB, 2)
                privateCommitMB = [Math]::Round($c.PrivateBytes.ToUInt64() / 1MB, 2)
                cpuSeconds = $process.TotalProcessorTime.TotalSeconds
            }
            $process.Dispose()
        } catch { Write-Warning "Could not sample PID $($entry.ProcessId): $_" }
    }
}
$result = [pscustomobject]@{ label = $Label; rootPid = $RootProcessId; samples = $Samples; intervalMilliseconds = $IntervalMilliseconds; rows = $rows }
$outputFullPath = [IO.Path]::GetFullPath($OutputPath)
[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($outputFullPath))
$result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $outputFullPath
$rows | Group-Object role | ForEach-Object {
    $group = $_
    $totals = @($group.Group | Group-Object sample | ForEach-Object { ($_.Group | Measure-Object privateWorkingSetMB -Sum).Sum })
    [pscustomobject]@{ role = $group.Name; averagePrivateResidentMB = [Math]::Round(($totals | Measure-Object -Average).Average, 1); peakPrivateResidentMB = [Math]::Round(($totals | Measure-Object -Maximum).Maximum, 1) }
} | Sort-Object averagePrivateResidentMB -Descending | Format-Table
Write-Output "Saved $outputFullPath"
