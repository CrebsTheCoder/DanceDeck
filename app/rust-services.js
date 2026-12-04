const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { createInterface } = require('node:readline');

let child, next = 0;
const pending = new Map();

function start() {
  const name = process.platform === 'win32' ? 'dance-deck-backend.exe' : 'dance-deck-backend';
  const installed = path.join(__dirname, name);
  const executable = existsSync(installed) ? installed : path.join(__dirname, '..', 'target', 'release', name);
  const working = spawn(executable, ['--service'], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, SteamAppId: '3474900', SteamGameId: '3474900' },
  });
  child = working;
  const fail = error => {
    if (child !== working) return;
    child = null;
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  };
  working.on('error', fail);
  working.stdin.on('error', fail);
  working.on('close', () => fail(new Error('The Dance Deck backend stopped.')));
  createInterface({ input: working.stdout }).on('line', line => {
    if (working !== child) return;
    let response;
    try { response = JSON.parse(line); }
    catch (error) { fail(error); working.kill(); return; }
    const request = pending.get(response.id);
    if (!request) return;
    if (response.type === 'progress') { request.progress?.(response.value); return; }
    pending.delete(response.id);
    if (response.error) request.reject(new Error(response.error));
    else request.resolve(response.value);
  });
  return working;
}

function callRust(channel, ...args) {
  return callRustWithProgress(channel, null, ...args);
}

function callRustWithProgress(channel, progress, ...args) {
  const worker = child || start(), id = ++next;
  const message = JSON.stringify({ id, channel, args }) + '\n';
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, progress });
    worker.stdin.write(message, error => {
      if (!error) return;
      pending.delete(id);
      reject(error);
    });
  });
}

function closeRust() {
  child?.stdin.end();
}

module.exports = { callRust, callRustWithProgress, closeRust };
