function restoreBounds(saved, size, displays) {
  if (!saved || !Number.isFinite(saved.x) || !Number.isFinite(saved.y)) return null;
  const bounds = { x: Math.round(saved.x), y: Math.round(saved.y), width: size, height: size };
  const screens = displays.map(display => display.bounds);
  // Transparent padding may intentionally extend beyond a screen edge.
  if (screens.some(screen => bounds.x < screen.x + screen.width && bounds.x + size > screen.x && bounds.y < screen.y + screen.height && bounds.y + size > screen.y)) return bounds;
  // Recover windows left on a disconnected monitor, using the nearest screen.
  const distance = screen => Math.max(screen.x - (bounds.x + size / 2), 0, bounds.x + size / 2 - screen.x - screen.width) ** 2 + Math.max(screen.y - (bounds.y + size / 2), 0, bounds.y + size / 2 - screen.y - screen.height) ** 2;
  const screen = screens.reduce((best, candidate) => distance(candidate) < distance(best) ? candidate : best);
  return { ...bounds, x: Math.max(screen.x, Math.min(screen.x + Math.max(0, screen.width - size), bounds.x)), y: Math.max(screen.y, Math.min(screen.y + Math.max(0, screen.height - size), bounds.y)) };
}
module.exports = { restoreBounds };
