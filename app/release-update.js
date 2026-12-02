const latestRelease = 'https://api.github.com/repos/CrebsTheCoder/DanceDeck/releases/latest';

function parseVersion(tag) {
  const match = typeof tag === 'string' && /^v?(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?(?:\+[-\w.]+)?$/i.exec(tag.trim());
  if (!match) throw new Error('The release version could not be read.');
  return { numbers: match.slice(1, 4).map(BigInt), prerelease: !!match[4] };
}

async function checkForUpdate(currentVersion, fetchRelease = fetch) {
  const response = await fetchRelease(latestRelease, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(10000),
  });
  if (response.status === 404) throw new Error('GitHub did not return a published release.');
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}.`);
  const { tag_name: tag, prerelease, draft } = await response.json();
  const latest = parseVersion(tag);
  const current = parseVersion(currentVersion);
  if (prerelease || draft || latest.prerelease) throw new Error('GitHub did not return a stable release.');
  const firstDifference = latest.numbers.findIndex((part, index) => part !== current.numbers[index]);
  const available = firstDifference === -1 ? current.prerelease : latest.numbers[firstDifference] > current.numbers[firstDifference];
  return { currentVersion, tag, available };
}

module.exports = { checkForUpdate };
