$ErrorActionPreference = 'Stop'
$root = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..')).FullName
Set-Location -LiteralPath $root
$stage = Join-Path $root ('.build-native-' + [Guid]::NewGuid().ToString('N'))
$output = Join-Path $root 'build-native'
$backup = "$stage.previous"
$app = Join-Path $stage 'app'
$nodeModules = Join-Path $root 'node_modules'
$rust = Join-Path $root 'target/release'
$manifest = Get-Content -Raw -LiteralPath 'package.json' | ConvertFrom-Json

function Invoke-BuildCommand([string]$executable, [string[]]$arguments) {
    & $executable @arguments
    if ($LASTEXITCODE -ne 0) { throw "$executable failed with exit code $LASTEXITCODE." }
}

function Confirm-BundlePath([string]$directory) {
    $absolute = [IO.Path]::GetFullPath($directory)
    if (![IO.Path]::GetDirectoryName($absolute).Equals($root, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Build directory must be inside the repository: $absolute"
    }
    if (Test-Path -LiteralPath $absolute) {
        $item = Get-Item -LiteralPath $absolute -Force
        if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Build directory must be a regular directory: $absolute"
        }
    }
}

function Remove-Bundle([string]$directory) {
    Confirm-BundlePath $directory
    if (Test-Path -LiteralPath $directory) {
        Remove-Item -LiteralPath $directory -Recurse -Force
    }
}

Confirm-BundlePath $stage
Confirm-BundlePath $output
Confirm-BundlePath $backup
try {
    Invoke-BuildCommand 'cargo' @('build', '--workspace', '--release', '--locked', '--target-dir', (Join-Path $root 'target'))
    Invoke-BuildCommand 'dotnet' @('publish', 'native/DanceDeck.Renderer.csproj', '-c', 'Release', '-r', 'win-x64',
        '--self-contained', 'true', '-o', 'native/publish', '--no-restore', '-p:NuGetAudit=false')
    Invoke-BuildCommand 'dotnet' @('publish', 'desktop/NativeUi/DanceDeck.NativeUi.csproj', '-c', 'Release', '-r', 'win-x64',
        '--self-contained', 'true', '-o', $stage, '-p:NuGetAudit=false', "-p:Version=$($manifest.version)")

    foreach ($directory in @($app, "$app/media-bin", "$app/onnxruntime")) {
        New-Item -ItemType Directory -Force -Path $directory | Out-Null
    }
    Copy-Item -LiteralPath "$rust/beat_analysis.dll" -Destination "$stage/beat-analysis.dll"
    Copy-Item -LiteralPath "$rust/dance-deck-media.exe" -Destination $app
    Copy-Item -LiteralPath "$rust/dance-deck-backend.exe" -Destination $app
    Get-ChildItem -LiteralPath 'app' -File |
        Where-Object { $_.Extension -notin @('.js', '.cjs', '.mjs') } |
        Copy-Item -Destination $app
    $version = @{ version = $manifest.version } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText((Join-Path $app 'version.json'), $version, [Text.UTF8Encoding]::new($false))
    Copy-Item -LiteralPath 'assets' -Destination "$app/assets" -Recurse
    Copy-Item -LiteralPath 'native/publish' -Destination "$stage/native" -Recurse
    Copy-Item -LiteralPath "$nodeModules/ffmpeg-static/ffmpeg.exe" -Destination "$app/media-bin"
    Copy-Item -LiteralPath "$nodeModules/@ffprobe-installer/win32-x64/ffprobe.exe" -Destination "$app/media-bin"
    foreach ($dll in @('onnxruntime.dll', 'DirectML.dll', 'dxcompiler.dll')) {
        Copy-Item -LiteralPath "$nodeModules/onnxruntime-node/bin/napi-v6/win32/x64/$dll" -Destination "$app/onnxruntime"
    }
    Copy-Item -LiteralPath 'docs/DESKTOP.md' -Destination "$stage/README.txt"

    if (Test-Path -LiteralPath $output) {
        Move-Item -LiteralPath $output -Destination $backup
    }
    try {
        Move-Item -LiteralPath $stage -Destination $output
    } catch {
        if (Test-Path -LiteralPath $backup) {
            Move-Item -LiteralPath $backup -Destination $output
        }
        throw
    }
    Remove-Bundle $backup
    Write-Output "Built $output/Dance Deck.exe"
} finally {
    Remove-Bundle $stage
}
