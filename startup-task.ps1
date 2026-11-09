param(
    [ValidateSet('Read', 'Enable', 'Disable', 'Migrate')][string]$Mode = 'Read',
    [Parameter(Mandatory = $true)][string]$Executable,
    [string]$Name = 'Dance Deck'
)
$ErrorActionPreference = 'Stop'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$taskName = "$Name Startup-$sid"
$service = New-Object -ComObject 'Schedule.Service'
$service.Connect()
$folder = $service.GetFolder('\')
$task = $null
try { $task = $folder.GetTask($taskName) }
catch { if ($_.Exception.HResult -ne -2147024894) { throw } }
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$approvedKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
$runValues = Get-ItemProperty -LiteralPath $runKey -ErrorAction SilentlyContinue
$approvedValues = Get-ItemProperty -LiteralPath $approvedKey -ErrorAction SilentlyContinue
$legacy = if ($runValues) { $runValues.PSObject.Properties[$Name].Value } else { $null }
$approval = if ($approvedValues) { $approvedValues.PSObject.Properties[$Name].Value } else { $null }
$legacyOn = $legacy -and $legacy.StartsWith(('"' + $Executable + '"'), [StringComparison]::OrdinalIgnoreCase) -and $legacy.Contains('--startup') -and (!$approval -or $approval[0] -notin @(3, 7))
if ($Mode -eq 'Read') {
    $matches = $false
    if ($task) {
        $action = $task.Definition.Actions.Item(1)
        $matches = $task.Enabled -and $action.Path -eq $Executable -and $action.Arguments -eq '--startup'
    }
    @{ enabled = [bool]$matches; exists = [bool]$task } | ConvertTo-Json -Compress
    exit
}
if ($Mode -eq 'Migrate' -and !$legacyOn -and !$task) { exit }
if ($Mode -eq 'Disable') {
    if ($task) { $folder.DeleteTask($taskName, 0) }
} else {
    # Preserve a task explicitly disabled in Task Scheduler during an upgrade.
    $enabled = $Mode -eq 'Enable' -or !$task -or $task.Enabled
    $definition = $service.NewTask(0)
    $definition.RegistrationInfo.Description = 'Start Dance Deck in the tray when this user signs in, without a configured delay.'
    $definition.Principal.UserId = $sid
    $definition.Principal.LogonType = 3 # InteractiveToken: current user, no stored password.
    $definition.Principal.RunLevel = 0 # Ordinary user privileges.
    $trigger = $definition.Triggers.Create(9) # Logon, restricted to this user.
    $trigger.UserId = $sid
    $trigger.Delay = 'PT0S'
    $definition.Settings.Enabled = $enabled
    $definition.Settings.StartWhenAvailable = $true
    $definition.Settings.DisallowStartIfOnBatteries = $false
    $definition.Settings.StopIfGoingOnBatteries = $false
    $definition.Settings.RunOnlyIfIdle = $false
    $definition.Settings.RunOnlyIfNetworkAvailable = $false
    $definition.Settings.ExecutionTimeLimit = 'PT0S'
    $definition.Settings.MultipleInstances = 2 # IgnoreNew.
    $definition.Settings.Priority = 6 # Normal CPU priority.
    $action = $definition.Actions.Create(0)
    $action.Path = $Executable
    $action.Arguments = '--startup'
    $action.WorkingDirectory = Split-Path -Parent $Executable
    $null = $folder.RegisterTaskDefinition($taskName, $definition, 6, $sid, $null, 3)
}
# Remove the old entry only after registration succeeds, avoiding duplicate launches.
if ($legacy) { Remove-ItemProperty -LiteralPath $runKey -Name $Name -ErrorAction Stop }
if ($approval) { Remove-ItemProperty -LiteralPath $approvedKey -Name $Name -ErrorAction SilentlyContinue }
