const assert = require('node:assert/strict');
const test = require('node:test');
const { checkForUpdate } = require('../app/release-update');
const { closeRust } = require('../app/rust-services');

test.after(closeRust);

test('compares GitHub release tags numerically against the installed version', async () => {
  const github = async url => {
    assert.equal(url, 'https://api.github.com/repos/CrebsTheCoder/DanceDeck/releases/latest');
    return Response.json({ tag_name: 'v1.10.0' });
  };
  for (const [version, available] of [
    ['1.9.9', true], ['1.10.0-beta.1', true], ['1.10.0', false], ['2.0.0', false],
  ]) {
    assert.deepEqual(await checkForUpdate(version, github), { currentVersion: version, tag: 'v1.10.0', available });
  }
});

test('reports missing releases and invalid tags as update check errors', async () => {
  await assert.rejects(checkForUpdate('1.1.0', async () => new Response(null, { status: 404 })), /published release/);
  await assert.rejects(checkForUpdate('1.1.0', async () => Response.json({ tag_name: 'nightly' })), /version could not be read/);
});
