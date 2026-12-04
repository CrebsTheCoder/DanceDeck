const { callRust } = require('./rust-services');
const latestRelease = 'https://api.github.com/repos/CrebsTheCoder/DanceDeck/releases/latest';

async function checkForUpdate(currentVersion, fetchRelease = fetch) {
  const response = await fetchRelease(latestRelease, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(10000),
  });
  if (response.status === 404) throw new Error('GitHub did not return a published release.');
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}.`);
  return callRust('release-compare', currentVersion, await response.json());
}

module.exports = { checkForUpdate };
