const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = __dirname, output = path.join(root, 'build-webview2');
function run(exe, args) { execFileSync(exe, args, { cwd: root, stdio: 'inherit', windowsHide: true }); }
run('dotnet', ['publish', 'native/DanceDeck.Renderer.csproj', '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true', '-o', 'native/publish', '--no-restore', '-p:NuGetAudit=false']);
run('dotnet', ['publish', 'desktop/DanceDeck.Desktop.csproj', '-c', 'Release', '-o', output, '--no-restore']);
fs.mkdirSync(path.join(output, 'app'), { recursive: true }); fs.mkdirSync(path.join(output, 'runtime'), { recursive: true });
run('rustc', ['--edition', '2024', '--crate-type', 'cdylib', '-O',
  'native/edge-matte.rs', '-o', path.join(output, 'app', 'edge-matte.dll')]);
// Only ship application files used by the WebView2 host and native renderer.
const appFiles = [
  'desktop-entry.cjs', 'desktop-host.js', 'desktop-bridge.js', 'main.js',
  'index.html', 'style.css', 'renderer.js', 'controls.html', 'controls.css', 'controls.js',
  'animation-sync.js', 'beat-motion.js', 'beat-clock.js', 'beat-worklet.js', 'gpu-presenter.js',
  'media-cache.js', 'native-renderer.js', 'stage-bounds.js', 'player.js', 'rhythm-drive.js',
  'smart-audio.js', 'startup-registry.js', 'startup-task.ps1', 'steam-client.js', 'workshop.js',
  'media-tools.js', 'video-background.js', 'stripe-cleanup.js', 'tools-panel.js',
];
// Remove obsolete files from earlier builds without deleting unrelated output.
for (const file of ['dancer.js', 'dancer.html', 'dancer.css', 'preload.js']) {
  fs.rmSync(path.join(output, 'app', file), { force: true });
}
for (const file of appFiles) fs.copyFileSync(path.join(root, file), path.join(output, 'app', file));
fs.copyFileSync(path.join(root, 'package.json'), path.join(output, 'app', 'package.json'));
fs.cpSync(path.join(root, 'assets'), path.join(output, 'app', 'assets'), { recursive: true });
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
fs.copyFileSync(path.join(root, 'DESKTOP.md'), path.join(output, 'README.txt'));
console.log(`Built ${path.join(output, 'Dance Deck.exe')}`);
