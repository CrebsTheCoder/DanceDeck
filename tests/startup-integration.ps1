$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot '../app/startup-task.ps1'
$exe = Join-Path $PSScriptRoot '../build-webview2/Dance Deck.exe'
$name = "Dance Deck Startup Check-$PID"
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$taskName = "$name Startup-$sid"
$service = New-Object -ComObject 'Schedule.Service'; $service.Connect()
$folder = $service.GetFolder('\')
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$approvalKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
function Assert($condition, $message) { if (!$condition) { throw $message } }
function State { (& $script -Mode Read -Executable $exe -Name $name | ConvertFrom-Json) }
try {
    & $script -Mode Migrate -Executable $exe -Name $name
    Assert (!(State).exists) 'Upgrade enabled startup without an existing choice'
    New-ItemProperty -LiteralPath $runKey -Name $name -Value ('"' + $exe + '" --startup') -PropertyType String -Force | Out-Null
    & $script -Mode Migrate -Executable $exe -Name $name
    Assert ((State).enabled) 'Legacy enabled startup did not migrate'
    $task = $folder.GetTask($taskName); $definition = $task.Definition
    Assert ([string]$definition.Triggers.Item(1).Delay -in @('', 'PT0S')) 'Configured startup delay remains'
    $triggerUser = $definition.Triggers.Item(1).UserId
    $account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    Assert ($triggerUser -in @($sid, $account)) 'Trigger is not user-scoped'
    Assert ($definition.Principal.RunLevel -eq 0) 'Task requests administrator privileges'
    Assert ($definition.Principal.LogonType -eq 3) 'Task requires stored credentials'
    Assert ($definition.Settings.Priority -eq 6) 'Task does not use normal priority'
    Assert (!$definition.Settings.DisallowStartIfOnBatteries) 'Task waits for AC power'
    Assert (!$definition.Settings.RunOnlyIfIdle) 'Task waits for idle'
    $task.Enabled = $false
    & $script -Mode Migrate -Executable $exe -Name $name
    Assert (!(State).enabled) 'Upgrade re-enabled a manually disabled task'
    & $script -Mode Enable -Executable $exe -Name $name
    Assert ((State).enabled) 'Startup toggle did not enable task'
    & $script -Mode Disable -Executable $exe -Name $name
    Assert (!(State).exists) 'Startup toggle did not remove task'
    New-ItemProperty -LiteralPath $runKey -Name $name -Value ('"' + $exe + '" --startup') -PropertyType String -Force | Out-Null
    New-ItemProperty -LiteralPath $approvalKey -Name $name -Value ([byte[]](3,0,0,0)) -PropertyType Binary -Force | Out-Null
    & $script -Mode Migrate -Executable $exe -Name $name
    Assert (!(State).exists) 'Upgrade re-enabled a legacy disabled startup entry'
    Write-Output 'Startup registration, migration, disabled choices, and removal passed; no application launched.'
} finally {
    & $script -Mode Disable -Executable $exe -Name $name
}
