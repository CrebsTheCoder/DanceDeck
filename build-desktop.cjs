const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = __dirname, output = path.join(root, 'build-webview2');
function run(exe, args) { execFileSync(exe, args, { cwd: root, stdio: 'inherit', windowsHide: true }); }
run('dotnet', ['publish', 'native/DanceDeck.Renderer.csproj', '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true', '-o', 'native/publish', '--no-restore', '-p:NuGetAudit=false']);
run('dotnet', ['publish', 'desktop/DanceDeck.Desktop.csproj', '-c', 'Release', '-o', output, '--no-restore']);
fs.mkdirSync(path.join(output, 'app'), { recursive: true }); fs.mkdirSync(path.join(output, 'runtime'), { recursive: true });
// Only ship application files used by the WebView2 host and native renderer.
const appFiles = [
  'desktop-entry.cjs', 'desktop-host.js', 'desktop-bridge.js', 'main.js',
  'index.html', 'style.css', 'renderer.js', 'controls.html', 'controls.css', 'controls.js',
  'animation-sync.js', 'beat-motion.js', 'beat-clock.js', 'beat-worklet.js', 'gpu-presenter.js',
  'media-cache.js', 'native-renderer.js', 'stage-bounds.js', 'player.js', 'rhythm-drive.js',
  'smart-audio.js', 'startup-registry.js', 'startup-task.ps1', 'steam-client.js', 'workshop.js',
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
for (const name of ['ffmpeg-static', 'koffi', '@koromix/koffi-win32-x64']) {
  fs.cpSync(path.join(root, 'node_modules', name), path.join(output, 'app', 'node_modules', name), { recursive: true });
}
// ffmpeg-static's entry point only needs these two tiny packages at runtime.
for (const name of ['env-paths', 'os-homedir']) if (fs.existsSync(path.join(root, 'node_modules', name))) fs.cpSync(path.join(root, 'node_modules', name), path.join(output, 'app', 'node_modules', name), { recursive: true });
fs.copyFileSync(path.join(root, 'DESKTOP.md'), path.join(output, 'README.txt'));
console.log(`Built ${path.join(output, 'Dance Deck.exe')}`);
