$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) ('dance-deck-shutdown-' + [Guid]::NewGuid().ToString('N'))
$target = Join-Path $root 'target'
$other = Join-Path $root 'unrelated'
New-Item -ItemType Directory -Path $target, $other | Out-Null
$exe = Join-Path $target 'Dance Deck.exe'
$marker = Join-Path $target 'saved.txt'
$event = 'Local\DanceDeck.ShutdownTest.' + [Guid]::NewGuid().ToString('N')
$script = Join-Path $PSScriptRoot '../installer/close-app.ps1'
Add-Type -OutputAssembly $exe -OutputType ConsoleApplication -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
public class ShutdownFixture {
    public static void Main(string[] args) {
        using(var file = File.Open(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "locked.dll"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None)) {
            if(args[0] == "graceful") {
                using(var signal = new EventWaitHandle(false, EventResetMode.AutoReset, args[1])) {
                    File.WriteAllText(args[2] + ".ready", "ready");
                    signal.WaitOne(); File.WriteAllText(args[2], "saved");
                }
            } else {
                var child = Process.Start(new ProcessStartInfo("cmd.exe", "/c ping -n 120 127.0.0.1 >nul") { CreateNoWindow = true, UseShellExecute = false });
                File.WriteAllText(args[1], child.Id.ToString());
                Thread.Sleep(Timeout.Infinite);
            }
        }
    }
}
'@
Copy-Item -LiteralPath $exe -Destination (Join-Path $other 'Dance Deck.exe')
$processes = @()
function WaitFile([string]$file) {
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while (!(Test-Path -LiteralPath $file)) { if ([DateTime]::UtcNow -gt $deadline) { throw "Fixture did not start: $file" }; Start-Sleep -Milliseconds 100 }
}
function CloseFixture {
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $script -InstallDir $target -ShutdownEvent $event
    if ($LASTEXITCODE -ne 0) { throw 'Shutdown helper failed' }
}
try {
    CloseFixture # No app running is a successful no-op.
    $p = Start-Process -FilePath $exe -ArgumentList @('graceful', $event, ('"' + $marker + '"')) -PassThru -WindowStyle Hidden
    $processes += $p
    WaitFile ($marker + '.ready')
    CloseFixture
    if (!(Test-Path -LiteralPath $marker) -or !$p.WaitForExit(3000)) { throw 'Graceful shutdown did not save and exit' }
    $otherMarker = Join-Path $other 'child.txt'
    $unrelated = Start-Process -FilePath (Join-Path $other 'Dance Deck.exe') -ArgumentList @('hang', ('"' + $otherMarker + '"')) -PassThru -WindowStyle Hidden
    $processes += $unrelated; WaitFile $otherMarker
    $childMarker = Join-Path $target 'child.txt'
    $hung = Start-Process -FilePath $exe -ArgumentList @('hang', ('"' + $childMarker + '"')) -PassThru -WindowStyle Hidden
    $processes += $hung; WaitFile $childMarker
    $childId = [int](Get-Content -LiteralPath $childMarker)
    CloseFixture
    if (!$hung.WaitForExit(3000)) { throw 'Unresponsive host was not stopped' }
    if (Get-Process -Id $childId -ErrorAction SilentlyContinue) { throw 'Child process is still running' }
    if ($unrelated.HasExited) { throw 'A separate installation was stopped' }
    $lock = [IO.File]::Open((Join-Path $target 'locked.dll'), 'Open', 'ReadWrite', 'None'); $lock.Dispose()
    Write-Output 'No-op, graceful save/exit, forced tree cleanup, unlocked files, and separate-install isolation passed.'
} finally {
    foreach ($p in $processes) { if (!$p.HasExited) { & taskkill.exe /PID $p.Id /T /F | Out-Null } }
}
