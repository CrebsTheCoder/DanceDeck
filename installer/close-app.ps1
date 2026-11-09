param(
    [Parameter(Mandatory = $true)][string]$InstallDir,
    [string]$ShutdownEvent = 'Local\DanceDeck.WebView2.Quit'
)
$ErrorActionPreference = 'Stop'
try {
    $root = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\') + '\'
    $executable = $root + 'Dance Deck.exe'
    $session = (Get-Process -Id $PID).SessionId
    $all = @(Get-CimInstance Win32_Process)
    $hosts = @($all | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.Equals($executable, [StringComparison]::OrdinalIgnoreCase) -and $_.SessionId -eq $session })
    if (!$hosts.Count) { exit 0 }
    # Remember descendants before the parent exits so orphaned decoders can be cleaned up.
    $owned = @{}; foreach ($p in $hosts) { $owned[[int]$p.ProcessId] = $p }
    do {
        $added = $false
        foreach ($p in $all) {
            if (!$owned.ContainsKey([int]$p.ProcessId) -and $owned.ContainsKey([int]$p.ParentProcessId) -and $p.CreationDate -ge $owned[[int]$p.ParentProcessId].CreationDate) {
                $owned[[int]$p.ProcessId] = $p; $added = $true
            }
        }
    } while ($added)
    $signal = $null
    try { $signal = [Threading.EventWaitHandle]::OpenExisting($ShutdownEvent); $null = $signal.Set() }
    catch [Threading.WaitHandleCannotBeOpenedException] { } # Older releases have no shutdown signal.
    finally { if ($signal) { $signal.Dispose() } }
    $deadline = [DateTime]::UtcNow.AddSeconds(8)
    do {
        $remaining = @($owned.Values | Where-Object {
            $live = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.ProcessId)"
            $live -and $live.CreationDate -eq $_.CreationDate
        })
        if (!$remaining.Count) { exit 0 }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $deadline)
    # Old or unresponsive releases: stop only this installation's captured process tree.
    foreach ($p in $remaining) {
        $live = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ProcessId)"
        if ($live -and $live.CreationDate -eq $p.CreationDate) {
            try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop }
            catch {
                $live = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ProcessId)"
                if ($live -and $live.CreationDate -eq $p.CreationDate) { throw }
            }
        }
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    do {
        $remaining = @($owned.Values | Where-Object {
            $live = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.ProcessId)"
            $live -and $live.CreationDate -eq $_.CreationDate
        })
        if (!$remaining.Count) { exit 0 }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'Dance Deck is still running.'
} catch {
    Write-Error "Could not close Dance Deck: $($_.Exception.Message)" -ErrorAction Continue
    exit 1
}
