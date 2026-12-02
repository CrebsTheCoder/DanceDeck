$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
if (-not (Test-Path -LiteralPath 'build-webview2/Dance Deck.exe')) {
    throw 'Build the application first with npm run build:desktop.'
}

$compiler = Get-Command makensis.exe -ErrorAction SilentlyContinue
$compilerPath = if ($compiler) { $compiler.Source } else { Join-Path ${env:ProgramFiles(x86)} 'NSIS/makensis.exe' }
if (-not (Test-Path -LiteralPath $compilerPath)) {
    $localCompiler = @(
        Get-Item -LiteralPath (Join-Path $projectRoot 'tools/nsis/makensis.exe') -ErrorAction SilentlyContinue
        Get-ChildItem -Path (Join-Path $projectRoot 'releases/compiler/nsis-*/makensis.exe') -File -ErrorAction SilentlyContinue
    ) | Select-Object -First 1
    if (-not $localCompiler) { throw 'Install NSIS 3 and add its directory to PATH, then retry.' }
    $compilerPath = $localCompiler.FullName
}

$bootstrapper = Join-Path $projectRoot 'installer/MicrosoftEdgeWebview2Setup.exe'
if (-not (Test-Path -LiteralPath $bootstrapper)) {
    Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $bootstrapper
}
# npm may inherit PowerShell 7's module search paths when invoking Windows PowerShell.
# Load the security module belonging to the running shell before signature checks.
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
$signature = Get-AuthenticodeSignature -LiteralPath $bootstrapper
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation(?:,|$)') {
    throw 'The WebView2 bootstrapper must have a valid Microsoft signature. Remove it and retry the download.'
}
New-Item -ItemType Directory -Force -Path 'releases' | Out-Null
$manifest = Get-Content -Raw -LiteralPath 'build-webview2/app/package.json' | ConvertFrom-Json
$version = $manifest.version
if ($version -notmatch '^\d+\.\d+\.\d+$') {
    throw 'The desktop build must provide a three-part app version.'
}
& $compilerPath /V2 "/DAPP_VERSION=$version" 'installer/DanceDeck.nsi'
if ($LASTEXITCODE -ne 0) { throw 'Installer compilation failed.' }
Write-Host 'Built releases/Dance Deck Setup.exe'
