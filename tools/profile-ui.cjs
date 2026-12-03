const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn, execFileSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');

const root = path.resolve(__dirname, '..');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'dance-deck-ui-profile-'));
const assets = path.join(temporary, 'assets');
fs.mkdirSync(assets);
const first = path.join(assets, 'animation-01.gif');
execFileSync(require('ffmpeg-static'), ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=240x180:rate=24:duration=4', first], { windowsHide: true });
const fixtures = [];
for (let index = 1; index <= 18; index++) {
  const name = `animation-${String(index).padStart(2, '0')}`;
  const file = path.join(assets, name + '.gif');
  if (file !== first) fs.copyFileSync(first, file);
  fixtures.push({ id: String(index), title: name, preview: pathToFileURL(file).href, subscribers: 10 });
}
const workshop = path.join(temporary, 'workshop.json');
fs.writeFileSync(workshop, JSON.stringify(fixtures));

function snapshot(rootPid) {
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $entries = @(Get-CimInstance Win32_Process)
    $ids = [System.Collections.Generic.HashSet[int]]::new()
    [void]$ids.Add(${rootPid})
    do {
      $added = $false
      foreach ($entry in $entries) { if ($ids.Contains([int]$entry.ParentProcessId)) { $added = $ids.Add([int]$entry.ProcessId) -or $added } }
    } while ($added)
    $rows = @(foreach ($id in $ids) {
      $process = Get-Process -Id $id -ErrorAction SilentlyContinue
      if ($process) { [pscustomobject]@{id=$id; name=$process.Name; cpu=$process.TotalProcessorTime.TotalSeconds; privateMB=$process.PrivateMemorySize64 / 1MB; workingMB=$process.WorkingSet64 / 1MB} }
    })
    [pscustomobject]@{time=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); rows=$rows} | ConvertTo-Json -Depth 4 -Compress
  `], { windowsHide: true, encoding: 'utf8', timeout: 20000 });
  return JSON.parse(output);
}

async function sample(pid, count = 5) {
  const samples = [];
  for (let index = 0; index < count; index++) {
    if (index > 0) await wait(950);
    samples.push(snapshot(pid));
  }
  const totals = samples.map(sample => sample.rows.reduce((sum, row) => sum + row.privateMB, 0));
  const initial = samples[0], last = samples.at(-1);
  const prior = new Map(initial.rows.map(row => [row.id, row.cpu]));
  const elapsed = (last.time - initial.time) / 1000;
  const cpu = last.rows.reduce((sum, row) => sum + Math.max(0, row.cpu - (prior.get(row.id) ?? row.cpu)), 0);
  return {
    meanPrivateMB: Math.round(totals.reduce((sum, value) => sum + value) / totals.length),
    maxPrivateMB: Math.round(Math.max(...totals)),
    cpuPercentOfOneCore: Math.round(cpu / elapsed * 1000) / 10,
    sampleSeconds: Math.round(elapsed * 10) / 10,
    webViewProcesses: last.rows.filter(row => row.name === 'msedgewebview2').length,
    processes: last.rows.map(row => ({
      name: row.name, privateMB: Math.round(row.privateMB), workingMB: Math.round(row.workingMB),
      cpuPercentOfOneCore: Math.round(Math.max(0, row.cpu - (prior.get(row.id) ?? row.cpu)) / elapsed * 1000) / 10,
    })),
  };
}

function minimize(pid) {
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    Add-Type 'using System; using System.Runtime.InteropServices; public static class BenchWindow { [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr handle, int command); }'
    $window = (Get-Process -Id ${pid}).MainWindowHandle
    if (!$window -or ![BenchWindow]::ShowWindowAsync($window, 6)) { throw 'Could not minimize the benchmark window.' }
  `], { windowsHide: true, timeout: 20000 });
}

async function waitForJson(file, process) {
  for (let attempts = 0; attempts < 420; attempts++) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    if (process.exitCode !== null) {
      const details = path.join(path.dirname(file), 'self-test.json');
      throw new Error(fs.existsSync(details) ? fs.readFileSync(details, 'utf8') : `Dance Deck exited with code ${process.exitCode}.`);
    }
    await wait(200);
  }
  throw new Error(`Dance Deck did not finish ${path.basename(file)}.`);
}

async function run(kind, bundle, profileStage = false) {
  const data = path.join(temporary, kind);
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ folders: [assets], beatSyncEnabled: false, hideUpdatePrompt: true }));
  const args = ['--self-test', '--benchmark'];
  if (profileStage) args.push('--profile-stage');
  const child = spawn(path.join(bundle, 'Dance Deck.exe'), args, {
    windowsHide: true, stdio: 'ignore',
    env: { ...process.env, DANCEDECK_DATA: data, DANCEDECK_TEST_LIBRARY_ONLY: '1', DANCEDECK_WORKSHOP_FIXTURE: workshop,
      WEBVIEW2_USER_DATA_FOLDER: path.join(data, 'webview') },
  });
  const exited = new Promise(resolve => child.once('exit', resolve));
  try {
    const results = {};
    const phases = profileStage ? ['library', 'workshop', 'stage'] : ['library', 'workshop'];
    for (const phase of phases) {
      const counts = await waitForJson(path.join(data, phase + '.json'), child);
      await wait(1100);
      results[phase] = { ...counts, ...(await sample(child.pid)) };
      if (kind === 'native' && phase === 'workshop') {
        minimize(child.pid);
        await wait(3300);
        results.minimized = await sample(child.pid);
      }
      fs.writeFileSync(path.join(data, phase + '.sampled'), '');
    }
    const final = await waitForJson(path.join(data, 'self-test.json'), child);
    assert.equal(final.ok, true, JSON.stringify(final));
    await exited;
    return results;
  } finally {
    if (child.exitCode === null) child.kill();
  }
}

async function main() {
  const nativeOnly = process.argv.includes('--native-only');
  const profileStage = process.argv.includes('--with-stage');
  const paths = process.argv.slice(2).filter(argument => argument !== '--native-only' && argument !== '--with-stage');
  const prior = path.resolve(paths[0] || path.join(root, 'build-webview2'));
  const current = path.resolve(paths[nativeOnly ? 0 : 1] || path.join(root, 'build-native'));
  const result = {
    fixture: '18 distinct file paths containing the same 240×180, four-second, 24 FPS GIF; used for library and Workshop',
    method: 'Windows process tree, five snapshots per scenario. Only the optional stage scenario has a desktop character. Beat Sync is off. Per-process working sets include shared pages.',
    ...(!nativeOnly && { webview2: await run('webview2', prior) }),
    native: await run('native', current, profileStage),
  };
  console.log(JSON.stringify(result, null, 2));
}

main().catch(error => { console.error(`${error.message}\nProfiles: ${temporary}`); process.exitCode = 1; });
