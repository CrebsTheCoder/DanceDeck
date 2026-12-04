$ErrorActionPreference = 'Stop'
$root = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..')).FullName
$installer = Join-Path $root 'releases/Dance Deck Setup.exe'
if (!(Test-Path -LiteralPath $installer)) { throw 'Build the installer before running installer integration tests.' }

$testRoot = Join-Path ([IO.Path]::GetTempPath()) ('DanceDeckInstallerTest-' + [Guid]::NewGuid().ToString('N'))
$installDir = Join-Path $testRoot 'Programs/DanceDeck'
$profile = Join-Path $testRoot 'Profile'
$backup = Join-Path $testRoot 'backup'
$systemRoot = if ($env:SystemRoot) { $env:SystemRoot } else { 'C:\Windows' }
$tasksExe = Join-Path $systemRoot 'System32/schtasks.exe'
$uninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\DanceDeck-WebView2'
$uninstallPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\DanceDeck-WebView2'
$runPath = 'Software\Microsoft\Windows\CurrentVersion\Run'
$approvedPath = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
$startupName = 'Dance Deck'
$registryViews = @(
    [Microsoft.Win32.RegistryView]::Registry32,
    [Microsoft.Win32.RegistryView]::Registry64
)
$taskName = 'Dance Deck Startup-' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$oldTestRoot = $env:DANCEDECK_TEST_APP_ROOT
$oldData = $env:DANCEDECK_DATA
$testPassed = $false

New-Item -ItemType Directory -Force -Path $backup | Out-Null

function Save-RegistryKey([string]$keyPath, [Microsoft.Win32.RegistryView]$view) {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, $view)
    $key = $base.OpenSubKey($keyPath, $false)
    if (!$key) { $base.Dispose(); return @{ Exists = $false; Entries = @{} } }
    try {
        $entries = @{}
        foreach ($name in $key.GetValueNames()) {
            $entries[$name] = @{
                Data = $key.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
                Kind = $key.GetValueKind($name)
            }
        }
        return @{ Exists = $true; Entries = $entries }
    } finally { $key.Dispose(); $base.Dispose() }
}

function Restore-RegistryKey([string]$keyPath, [Microsoft.Win32.RegistryView]$view, $saved) {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, $view)
    if (!$saved.Exists) {
        try { $base.DeleteSubKeyTree($keyPath, $false) } finally { $base.Dispose() }
        return
    }
    $key = $base.CreateSubKey($keyPath)
    try {
        foreach ($name in $key.GetValueNames()) {
            if (!$saved.Entries.ContainsKey($name)) { $key.DeleteValue($name, $false) }
        }
        foreach ($name in $saved.Entries.Keys) {
            $value = $saved.Entries[$name]
            $key.SetValue($name, $value.Data, $value.Kind)
        }
    } finally { $key.Dispose(); $base.Dispose() }
}

function Save-RegistryValue([string]$keyPath, [string]$name, [Microsoft.Win32.RegistryView]$view) {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, $view)
    $key = $base.OpenSubKey($keyPath, $false)
    if (!$key) { $base.Dispose(); return @{ KeyExists = $false; Present = $false } }
    try {
        if ($key.GetValueNames() -notcontains $name) { return @{ KeyExists = $true; Present = $false } }
        return @{
            KeyExists = $true
            Present = $true
            Value = $key.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            Kind = $key.GetValueKind($name)
        }
    } finally { $key.Dispose(); $base.Dispose() }
}

function Restore-RegistryValue([string]$keyPath, [string]$name, [Microsoft.Win32.RegistryView]$view, $saved) {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, $view)
    $key = $base.OpenSubKey($keyPath, $true)
    if ($saved.Present) {
        if (!$key) { $key = $base.CreateSubKey($keyPath) }
        $key.SetValue($name, $saved.Value, $saved.Kind)
    } elseif ($key) {
        $key.DeleteValue($name, $false)
    }
    if ($key) { $key.Dispose() }
    $base.Dispose()
}

function Invoke-Installer {
    $process = Start-Process -FilePath $installer -ArgumentList "/S /D=$installDir" -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "Installer failed with exit code $($process.ExitCode)." }
    if (!(Test-Path -LiteralPath (Join-Path $installDir 'Dance Deck.exe'))) {
        throw 'Installer did not create the isolated install directory.'
    }
}

function Assert-NodeFreeInstall {
    $files = Get-ChildItem -LiteralPath $installDir -File -Recurse
    if ($files.Name -contains 'node.exe') { throw 'The installed app contains node.exe.' }
    if ($files | Where-Object { $_.Extension -in @('.js', '.cjs', '.mjs') }) {
        throw 'The installed app contains runtime JavaScript files.'
    }
    if ($files.FullName | Where-Object { $_ -match '(?i)[\\/]node_modules[\\/]' }) {
        throw 'The installed app contains node_modules.'
    }
    foreach ($required in @(
        'app/dance-deck-backend.exe',
        'app/dance-deck-media.exe',
        'native/DanceDeck.Renderer.exe'
    )) {
        if (!(Test-Path -LiteralPath (Join-Path $installDir $required))) {
            throw "Required app component is missing: $required"
        }
    }
}

function Test-InstalledDesktop {
    $env:DANCEDECK_TEST_APP_ROOT = $installDir
    npm run test:desktop
    if ($LASTEXITCODE -ne 0) { throw "Installed desktop test failed with exit code $LASTEXITCODE." }
}

function Get-SignInTaskXml {
    # A missing task is expected on a fresh profile. Windows PowerShell 5
    # treats schtasks stderr as an error even when it is redirected.
    $ErrorActionPreference = 'Continue'
    $xml = & $tasksExe /Query /TN $taskName /XML 2>$null
    if ($LASTEXITCODE -eq 0) { return $xml }
}

$uninstallSnapshots = @{}
$runSnapshots = @{}
$approvedSnapshots = @{}
$uninstallValues = @{}
$hadUninstallKey = Test-Path -LiteralPath $uninstallPath
if ($hadUninstallKey) {
    $previous = Get-ItemProperty -LiteralPath $uninstallPath
    foreach ($name in @('DisplayName', 'UninstallString', 'DisplayIcon', 'DisplayVersion')) {
        $property = $previous.PSObject.Properties[$name]
        if ($property) { $uninstallValues[$name] = $property.Value }
    }
}
foreach ($view in $registryViews) {
    $viewName = $view.ToString()
    $uninstallSnapshots[$viewName] = Save-RegistryKey $uninstallKey $view
    $runSnapshots[$viewName] = Save-RegistryValue $runPath $startupName $view
    $approvedSnapshots[$viewName] = Save-RegistryValue $approvedPath $startupName $view
}
$hadTask = $false
$taskBackup = Join-Path $backup 'startup-task.xml'
$shortcuts = @(
    (Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)) 'Dance Deck.lnk'),
    (Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::Programs)) 'Dance Deck/Dance Deck.lnk')
)
$shortcutBackups = @()
$profileSettings = Join-Path $profile 'settings.json'
$savedSettings = $null

try {
    $taskXml = Get-SignInTaskXml
    $hadTask = $null -ne $taskXml
    if ($hadTask) { [IO.File]::WriteAllText($taskBackup, ($taskXml -join "`r`n"), [Text.Encoding]::Unicode) }
    for ($index = 0; $index -lt $shortcuts.Count; $index++) {
        $shortcut = $shortcuts[$index]
        $copy = Join-Path $backup "shortcut-$index.lnk"
        $exists = Test-Path -LiteralPath $shortcut
        if ($exists) { Copy-Item -LiteralPath $shortcut -Destination $copy }
        $shortcutBackups += @{ Path = $shortcut; Backup = $copy; Existed = $exists }
    }

    Invoke-Installer
    Assert-NodeFreeInstall
    Test-InstalledDesktop

    $legacy = Join-Path $installDir 'app'
    New-Item -ItemType Directory -Force -Path (Join-Path $installDir 'runtime'), (Join-Path $legacy 'node_modules/koffi') | Out-Null
    Set-Content -LiteralPath (Join-Path $installDir 'runtime/node.exe') -Value 'legacy runtime' -NoNewline
    Set-Content -LiteralPath (Join-Path $legacy 'main.js') -Value 'legacy app' -NoNewline
    Set-Content -LiteralPath (Join-Path $legacy 'desktop-entry.cjs') -Value 'legacy entry' -NoNewline
    Set-Content -LiteralPath (Join-Path $legacy 'node_modules/koffi/index.js') -Value 'legacy dependency' -NoNewline

    New-Item -ItemType Directory -Force -Path $profile | Out-Null
    $savedProfile = @{
        folders = @('C:\DanceDeckTest\Characters')
        stage = @(@{
            id = 'saved-stage'
            file = 'C:\DanceDeckTest\Characters\saved.gif'
            bounds = @{ x = 25; y = 40; width = 260; height = 260 }
            size = 260
            fps = 0
        })
        installerTestMarker = 'preserve-profile'
    } | ConvertTo-Json -Depth 10
    [IO.File]::WriteAllText($profileSettings, $savedProfile, [Text.UTF8Encoding]::new($false))
    $savedSettings = [IO.File]::ReadAllBytes($profileSettings)

    Invoke-Installer
    Assert-NodeFreeInstall
    foreach ($stale in @(
        'runtime/node.exe',
        'app/main.js',
        'app/desktop-entry.cjs',
        'app/node_modules/koffi/index.js'
    )) {
        if (Test-Path -LiteralPath (Join-Path $installDir $stale)) {
            throw "Upgrade left obsolete runtime content behind: $stale"
        }
    }
    if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($profileSettings)) -ne [Convert]::ToBase64String($savedSettings)) {
        throw 'Upgrade changed the profile settings or saved stage.'
    }
    Test-InstalledDesktop
    Write-Output 'Fresh install and in-place upgrade passed with Node removed from the app PATH.'
    $testPassed = $true
} finally {
    $env:DANCEDECK_TEST_APP_ROOT = $oldTestRoot
    $env:DANCEDECK_DATA = $oldData
    foreach ($view in $registryViews) {
        $viewName = $view.ToString()
        Restore-RegistryKey $uninstallKey $view $uninstallSnapshots[$viewName]
        Restore-RegistryValue $runPath $startupName $view $runSnapshots[$viewName]
        Restore-RegistryValue $approvedPath $startupName $view $approvedSnapshots[$viewName]
    }
    if ($hadUninstallKey) {
        New-Item -Path $uninstallPath -Force | Out-Null
        foreach ($name in $uninstallValues.Keys) {
            New-ItemProperty -LiteralPath $uninstallPath -Name $name -PropertyType String -Value $uninstallValues[$name] -Force | Out-Null
        }
    } elseif (Test-Path -LiteralPath $uninstallPath) {
        Remove-Item -LiteralPath $uninstallPath -Recurse -Force
    }
    if ($hadTask) {
        & $tasksExe /Create /TN $taskName /XML $taskBackup /F | Out-Null
        if ($LASTEXITCODE -ne 0) { Write-Warning 'Could not restore the previous sign-in task.' }
    } elseif (Get-SignInTaskXml) {
        & $tasksExe /Delete /TN $taskName /F | Out-Null
        if ($LASTEXITCODE -ne 0) { Write-Warning "Could not remove the test sign-in task." }
    }
    foreach ($entry in $shortcutBackups) {
        if ($entry.Existed) {
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $entry.Path) | Out-Null
            Copy-Item -LiteralPath $entry.Backup -Destination $entry.Path -Force
        } elseif (Test-Path -LiteralPath $entry.Path) {
            Remove-Item -LiteralPath $entry.Path -Force
        }
    }
    if ($testPassed -and (Test-Path -LiteralPath $testRoot)) {
        Remove-Item -LiteralPath $testRoot -Recurse -Force
    } elseif (Test-Path -LiteralPath $testRoot) {
        Write-Warning "Installer test data was preserved for diagnosis: $testRoot"
    }
}
