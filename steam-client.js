const path = require('node:path');
let client;
function connect() {
  if (client) return client;
  process.env.SteamAppId = '3474900'; process.env.SteamGameId = '3474900';
  const koffi = require('koffi');
  const dll = path.join('C:\\Program Files (x86)\\Steam\\steamapps\\common\\AnimaEngine', 'steam_api64.dll');
  const lib = koffi.load(dll);
  const init = lib.func('bool SteamAPI_Init()');
  if (!init()) throw new Error('Open Steam and sign into the account that owns AnimaEngine, then try Download again.');
  const ugc = lib.func('void *SteamAPI_SteamUGC_v015()')();
  if (!ugc) throw new Error('Steam Workshop is unavailable. Restart Steam and try again.');
  client = {
    ugc,
    run: lib.func('void SteamAPI_RunCallbacks()'),
    download: lib.func('bool SteamAPI_ISteamUGC_DownloadItem(void *self, uint64_t id, bool highPriority)'),
    state: lib.func('uint32_t SteamAPI_ISteamUGC_GetItemState(void *self, uint64_t id)'),
    info: lib.func('bool SteamAPI_ISteamUGC_GetItemInstallInfo(void *self, uint64_t id, _Out_ uint64_t *size, void *folder, uint32_t folderSize, _Out_ uint32_t *timestamp)'),
    progress: lib.func('bool SteamAPI_ISteamUGC_GetItemDownloadInfo(void *self, uint64_t id, _Out_ uint64_t *downloaded, _Out_ uint64_t *total)')
  };
  return client;
}
async function downloadWithSteam(id, onProgress, timeout = 600000) {
  if (!/^\d{1,20}$/.test(String(id))) throw new Error('Invalid Workshop item.');
  const c = connect(), item = BigInt(id);
  if (!c.download(c.ugc, item, false)) throw new Error('Steam rejected the download. Check that your account has access to AnimaEngine.');
  const started = Date.now(); let last = '';
  while (Date.now() - started < timeout) {
    c.run();
    const state = c.state(c.ugc, item);
    if ((state & 4) && !(state & (8 | 16 | 32))) {
      const size = [0n], timestamp = [0], buffer = Buffer.alloc(4096);
      if (c.info(c.ugc, item, size, buffer, buffer.length, timestamp)) {
        const folder = buffer.toString('utf8').split('\0')[0];
        if (folder) return folder;
      }
    }
    const downloaded = [0n], total = [0n];
    let message = 'Downloading with Steam…';
    if (c.progress(c.ugc, item, downloaded, total) && Number(total[0]) > 0) {
      message = `Downloading ${Math.min(100, Math.floor(Number(downloaded[0]) / Number(total[0]) * 100))}% · ${(Number(downloaded[0]) / 1048576).toFixed(1)} / ${(Number(total[0]) / 1048576).toFixed(1)} MB`;
    }
    if (message !== last) { onProgress(message); last = message; }
    if (Date.now() - started > 20000 && !(state & (4 | 8 | 16 | 32))) throw new Error('Steam could not download this item. Check Steam is online and your account has app access.');
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  throw new Error('Steam download timed out. Check the Downloads page in Steam and try again.');
}
module.exports = { connect, downloadWithSteam };
