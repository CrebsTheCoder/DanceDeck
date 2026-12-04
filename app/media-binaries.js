const { existsSync } = require('node:fs');
const path = require('node:path');

function binary(name, developmentDirectory) {
  if (process.platform !== 'win32') return name;
  const filename = name + '.exe';
  const packaged = path.join(__dirname, 'media-bin', filename);
  return existsSync(packaged) ? packaged : path.join(__dirname, '..', 'node_modules', developmentDirectory, filename);
}

const ffmpeg = binary('ffmpeg', 'ffmpeg-static');
const ffprobe = binary('ffprobe', '@ffprobe-installer/win32-x64');
const bundledWorker = path.join(__dirname, 'dance-deck-media.exe');
const mediaWorker = existsSync(bundledWorker) ? bundledWorker : path.join(__dirname, '..', 'build-native', 'app', 'dance-deck-media.exe');

module.exports = { ffmpeg, ffprobe, mediaWorker };
