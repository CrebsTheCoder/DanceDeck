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
  const entry = await query('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', name);
  const command = entry.match(/REG_SZ\s+([^\r\n]+)/)?.[1]?.trim() || '';
  if (!command.toLowerCase().startsWith(`"${executable.toLowerCase()}"`) || !args.every(arg => command.includes(arg))) return false;
  const approved = await query('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run', name);
  const state = approved.match(/REG_BINARY\s+([0-9a-f]+)/i)?.[1]?.slice(0, 2);
  return state !== '03' && state !== '07';
}
module.exports = { readStartup };
