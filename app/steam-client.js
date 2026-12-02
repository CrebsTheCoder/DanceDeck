const path = require('node:path');
let client;
function connect() {
  if (client) return client;
  process.env.SteamAppId = '3474900'; process.env.SteamGameId = '3474900';
  const koffi = require('koffi');
  const dll = path.join('C:\\Program Files (x86)\\Steam\\steamapps\\common\\AnimaEngine', 'steam_api64.dll');
  const lib = koffi.load(dll);
  const init = lib.func('bool SteamAPI_Init()');
  if (!init()) throw new Error('Open Steam and sign into the account that owns AnimaEngine, then try again.');
  const ugc = lib.func('void *SteamAPI_SteamUGC_v015()')();
  if (!ugc) throw new Error('Steam Workshop is unavailable. Restart Steam and try again.');
  client = {
    ugc, lib,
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
async function waitForSteamResult(utils, completed, readResult, call, callback, size) {
  if (!call) throw new Error('Steam could not start the Workshop request.');
  const deadline = Date.now() + 600000;
  while (Date.now() < deadline) {
    const failed = [false];
    if (completed(utils, call, failed)) {
      const result = Buffer.alloc(size);
      if (failed[0] || !readResult(utils, call, result, size, callback, failed) || failed[0]) {
        throw new Error('Steam lost the Workshop request. Check your Steam connection.');
      }
      const code = result.readInt32LE(0);
      if (code !== 1) throw new Error(`Steam rejected the Workshop request (result ${code}). Check your Steam account and Workshop permissions.`);
      return result;
    }
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  throw new Error('Steam timed out. Check your Workshop files in Steam before trying again.');
}

async function uploadWithSteam({ folder, preview, title, description, visibility }, draft) {
  const { ugc, lib } = connect();
  const utils = lib.func('void *SteamAPI_SteamUtils_v010()')();
  if (!utils) throw new Error('Steam Workshop is unavailable. Restart Steam and try again.');
  const completed = lib.func('bool SteamAPI_ISteamUtils_IsAPICallCompleted(void *self, uint64_t call, _Out_ bool *failed)');
  const readResult = lib.func('bool SteamAPI_ISteamUtils_GetAPICallResult(void *self, uint64_t call, void *result, int size, int callback, _Out_ bool *failed)');
  const create = lib.func('uint64_t SteamAPI_ISteamUGC_CreateItem(void *self, uint32_t appId, int fileType)');
  const start = lib.func('uint64_t SteamAPI_ISteamUGC_StartItemUpdate(void *self, uint32_t appId, uint64_t item)');
  const submit = lib.func('uint64_t SteamAPI_ISteamUGC_SubmitItemUpdate(void *self, uint64_t update, const char *notes)');
  const fields = [
    ['Title', 'const char *', title],
    ['Description', 'const char *', description],
    ['Visibility', 'int', visibility],
    ['Content', 'const char *', folder],
    ['Preview', 'const char *', preview],
  ].filter(([, , value]) => value != null).map(([name, type, value]) => ({ name, value, set: lib.func(`bool SteamAPI_ISteamUGC_SetItem${name}(void *self, uint64_t update, ${type} value)`) }));
  // Steam's Windows callbacks use 8-byte packing. IDs must stay 64-bit.
  if (!draft.id) {
    const created = await waitForSteamResult(utils, completed, readResult, create(ugc, 3474900, 0), 3403, 24);
    draft.id = created.readBigUInt64LE(8);
    draft.needsAgreement = created[16] !== 0;
  }
  const update = start(ugc, 3474900, draft.id);
  if (BigInt(update) === 0xffffffffffffffffn) throw new Error('Steam could not open the Workshop item for upload.');
  for (const { name, value, set } of fields) {
    if (!set(ugc, update, value)) throw new Error(`Steam rejected the Workshop field: ${name}.`);
  }
  const submitted = await waitForSteamResult(utils, completed, readResult, submit(ugc, update, null), 3404, 16);
  return { id: String(draft.id), needsAgreement: draft.needsAgreement || submitted[4] !== 0 };
}
module.exports = { connect, downloadWithSteam, uploadWithSteam };
