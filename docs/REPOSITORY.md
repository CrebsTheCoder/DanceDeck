# Repository map

| Area | Where to start |
| --- | --- |
| Desktop lifecycle, tray, and WebView2 | `desktop/Host.cs` starts `app/desktop-entry.cjs`. The Node adapter lives in `app/desktop-host.js`. |
| Library, settings, and stage | `app/main.js` owns app state and IPC handlers. `app/desktop-bridge.js` exposes the browser API. |
| Library and character controls | `app/index.html` loads `app/renderer.js`. `app/controls.html` loads `app/controls.js`. |
| Playback, overlays, and beat sync | `app/native-renderer.js` communicates with `native/Program.cs`. Start with `app/smart-audio.js` for beat detection and `app/beat-motion.js` for beat curves. |
| Steam Workshop and media tools | See `app/workshop.js`, `app/steam-client.js`, and `app/media-tools.js`. |
| Build and installer | `tools/build-desktop.cjs` stages the desktop bundle. `installer/build-installer.ps1` compiles the NSIS installer using `installer/DanceDeck.nsi`. |
| Checks and profiling | `tests/` covers app logic and Windows integration. Native checks sit alongside the renderer in `native/`. Profiling scripts live in `tools/` and historical captures in `reports/`. |

The staged bundle lives in `build-webview2/`. The host loads its JavaScript and UI from the bundle's `app/` directory, which also receives the repository's `assets/`. Follow the desktop guide for prerequisites and build commands. [Desktop guide](DESKTOP.md)

## Cleanup checklist

- [x] Move the JavaScript and WebView source into `app/` so the project root is easier to scan.
- [x] Put build scripts next to developer tools and installer sources.
- [x] Keep the desktop and performance guides in `docs/` and link them from the README.
- [x] Discover JavaScript syntax-check targets by folder so adding a module requires no npm script edit.
- [x] Create new desktop and installer test fixtures in the system temp directory.
- [x] Update tests and release automation for the new paths.
