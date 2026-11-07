const { spawnSync } = require('node:child_process');
const path = require('node:path');
const executable = path.join(__dirname, 'publish', 'DanceDeck.Renderer.exe');
for (const args of [['--self-test'], ['--input-test', require('ffmpeg-static')]]) {
  const result = spawnSync(executable, args, { windowsHide: true, stdio: 'inherit', timeout: 30000 });
  if (result.error) { console.error(result.error.message); process.exit(1); }
  if (result.status !== 0) process.exit(result.status || 1);
}
