$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (-not (Test-Path -LiteralPath 'build-webview2/Dance Deck.exe')) {
    throw 'Build the application first with npm run build:desktop.'
}

$compiler = Get-Command makensis.exe -ErrorAction SilentlyContinue
$compilerPath = if ($compiler) { $compiler.Source } else { Join-Path ${env:ProgramFiles(x86)} 'NSIS/makensis.exe' }
if (-not (Test-Path -LiteralPath $compilerPath)) {
    throw 'Install NSIS 3 and add its directory to PATH, then retry.'
}

$bootstrapper = Join-Path $PSScriptRoot 'installer/MicrosoftEdgeWebview2Setup.exe'
if (-not (Test-Path -LiteralPath $bootstrapper)) {
    Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $bootstrapper
}
$signature = Get-AuthenticodeSignature -LiteralPath $bootstrapper
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation(?:,|$)') {
    throw 'The WebView2 bootstrapper must have a valid Microsoft signature. Remove it and retry the download.'
}
New-Item -ItemType Directory -Force -Path 'releases' | Out-Null
& $compilerPath /V2 'installer/DanceDeck.nsi'
if ($LASTEXITCODE -ne 0) { throw 'Installer compilation failed.' }
Write-Host 'Built releases/Dance Deck Setup.exe'
