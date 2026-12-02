const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const exec = promisify(execFile);
const reg = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
async function query(key, name) {
  try { return (await exec(reg, ['query', key, '/v', name], { windowsHide: true })).stdout; }
  catch (error) { if (error.code === 1) return ''; throw new Error('Windows startup settings could not be read.'); }
}
async function readStartup({ name, path: executable, args }) {
  const task = JSON.parse((await taskOperation('Read', { name, path: executable })).stdout);
  if (task.exists) return task.enabled;
  const entry = await query('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', name);
  const command = entry.match(/REG_SZ\s+([^\r\n]+)/)?.[1]?.trim() || '';
  if (!command.toLowerCase().startsWith(`"${executable.toLowerCase()}"`) || !args.every(arg => command.includes(arg))) return false;
  const approved = await query('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run', name);
  const state = approved.match(/REG_BINARY\s+([0-9a-f]+)/i)?.[1]?.slice(0, 2);
  return state !== '03' && state !== '07';
}
function taskOperation(mode, options) {
  return exec(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'startup-task.ps1'), '-Mode', mode, '-Executable', options.path, '-Name', options.name],
    { windowsHide: true, timeout: 15000 });
}
async function setStartup(options, enabled) {
  try { await taskOperation(enabled ? 'Enable' : 'Disable', options); }
  catch { throw new Error('Windows could not update the sign-in task. Please try again.'); }
}
module.exports = { readStartup, setStartup };
