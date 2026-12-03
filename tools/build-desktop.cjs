const fs = require('node:fs');
const appPackage = require('../package.json');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'app');
const output = path.join(root, 'build-native');
function run(exe, args) { execFileSync(exe, args, { cwd: root, stdio: 'inherit', windowsHide: true }); }
run('dotnet', ['publish', 'native/DanceDeck.Renderer.csproj', '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true', '-o', 'native/publish', '--no-restore', '-p:NuGetAudit=false']);
fs.mkdirSync(output, { recursive: true });
// Publishing over a different desktop host can leave a stale .deps.json in place.
// Remove the host outputs first so a locked file fails the build instead of shipping a mixed app.
for (const file of ['Dance Deck.exe', 'Dance Deck.dll', 'Dance Deck.deps.json', 'Dance Deck.runtimeconfig.json',
  'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll'])
  fs.rmSync(path.join(output, file), { force: true });
run('dotnet', ['publish', 'desktop/NativeUi/DanceDeck.NativeUi.csproj', '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true', '-o', output, '-p:NuGetAudit=false', `-p:Version=${appPackage.version}`]);
fs.mkdirSync(path.join(output, 'app'), { recursive: true }); fs.mkdirSync(path.join(output, 'runtime'), { recursive: true });
run('rustc', ['--edition', '2024', '--crate-type', 'cdylib', '-O',
  'native/edge-matte.rs', '-o', path.join(output, 'app', 'edge-matte.dll')]);
// Keep the installed paths used by the host and installer.
const browserOnly = new Set(['index.html', 'controls.html', 'design.css', 'style.css', 'controls.css', 'controls.js', 'renderer.js', 'tools-panel.js',
  'desktop-bridge.js', 'player.js', 'gpu-presenter.js', 'smart-audio.js', 'beat-worklet.js', 'dancer.js', 'dancer.html', 'dancer.css', 'preload.js']);
for (const file of browserOnly) {
  fs.rmSync(path.join(output, 'app', file), { force: true });
}
fs.cpSync(source, path.join(output, 'app'), { recursive: true, filter: file => !browserOnly.has(path.basename(file)) });
appPackage.main = 'desktop-entry.cjs';
fs.writeFileSync(path.join(output, 'app', 'package.json'), JSON.stringify(appPackage, null, 2) + '\n');
const legacyAssets = new Set(['bpm', 'WebView2-LICENSE.txt', 'WebView2-NOTICE.txt']);
for (const notice of ['WebView2-LICENSE.txt', 'WebView2-NOTICE.txt']) {
  fs.rmSync(path.join(output, 'app', 'assets', 'licenses', notice), { force: true });
}
fs.cpSync(path.join(root, 'assets'), path.join(output, 'app', 'assets'), { recursive: true, filter: file => !legacyAssets.has(path.basename(file)) });
fs.cpSync(path.join(root, 'native', 'publish'), path.join(output, 'native'), { recursive: true });
fs.copyFileSync(process.execPath, path.join(output, 'runtime', 'node.exe'));
for (const name of ['ffmpeg-static', 'koffi', '@koromix/koffi-win32-x64', '@ffprobe-installer/win32-x64']) {
  fs.cpSync(path.join(root, 'node_modules', name), path.join(output, 'app', 'node_modules', name), { recursive: true });
}
// Ship the Node inference binding and GPU runtimes for the Windows x64 target.
// DirectML.dll powers the GPU execution provider; dxcompiler.dll compiles the
// WebGPU fallback shaders.
for (const [name, files] of Object.entries({
  'onnxruntime-node': ['package.json', 'dist',
    'bin/napi-v6/win32/x64/onnxruntime_binding.node',
    'bin/napi-v6/win32/x64/onnxruntime.dll',
    'bin/napi-v6/win32/x64/DirectML.dll',
    'bin/napi-v6/win32/x64/dxcompiler.dll'],
  'onnxruntime-common': ['package.json', 'dist'],
})) {
  for (const file of files) {
    const target = path.join(output, 'app', 'node_modules', name, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(path.join(root, 'node_modules', name, file), target, { recursive: true });
  }
}
// ffmpeg-static's entry point only needs these two tiny packages at runtime.
for (const name of ['env-paths', 'os-homedir']) if (fs.existsSync(path.join(root, 'node_modules', name))) fs.cpSync(path.join(root, 'node_modules', name), path.join(output, 'app', 'node_modules', name), { recursive: true });
fs.copyFileSync(path.join(root, 'docs', 'DESKTOP.md'), path.join(output, 'README.txt'));
console.log(`Built ${path.join(output, 'Dance Deck.exe')}`);
