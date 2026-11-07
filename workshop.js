function parseWorkshopPage(html) {
  const normalized = html.replace(/\\\//g, '/').replace(/\\"/g, '"');
  const ids = [...new Set([...normalized.matchAll(/sharedfiles\/filedetails\/\?id=(\d+)/g)].map(m => m[1]))];
  const count = normalized.match(/"total_count"\s*:\s*(\d+)/) || normalized.match(/of\s*<b[^>]*>\s*([\d,]+)/i) || normalized.match(/of\s+([\d,]+)\s+(?:entries|results)/i);
  return { ids, total: count ? Number(count[1].replace(/,/g, '')) : null };
}
module.exports = { parseWorkshopPage };
