# Repository map

| Area | Where to start |
| --- | --- |
| Desktop lifecycle and tray | `desktop/NativeUi/DesktopHost.cs` starts `app/desktop-entry.cjs`. The Node adapter lives in `app/desktop-host.js`. |
| Library, settings, and stage | `app/main.js` owns app state and IPC handlers. `app/desktop-bridge.js` exposes the browser API. |
| Library and character controls | `desktop/NativeUi/LibraryWindow.cs`, `CardGrid.cs`, and `CharacterWindow.cs` contain the Windows UI. `DeckDesign.cs` contains the native equivalents of the original CSS styles. |
| Playback, overlays, and beat sync | `app/native-renderer.js` communicates with `native/Program.cs`. Start with `app/smart-audio.js` for beat detection and `app/beat-motion.js` for beat curves. |
| Steam Workshop and media tools | See `app/workshop.js`, `app/steam-client.js`, and `app/media-tools.js`. |
| Build and installer | `tools/build-desktop.cjs` stages the desktop bundle. `installer/build-installer.ps1` compiles the NSIS installer using `installer/DanceDeck.nsi`. |
| Checks and profiling | `tests/` covers app logic and Windows integration. Native checks sit alongside the renderer in `native/`. Profiling scripts live in `tools/` and historical captures in `reports/`. |

The staged Windows bundle lives in `build-native/`. The host starts the JavaScript services from the bundle's `app/` directory, which also receives the assets. The previous `build-webview2/` bundle can be used for the matched Windows benchmark. [Desktop guide](DESKTOP.md)

This checkout and its upstream `main` branch do not contain a Tauri configuration or Rust UI/backend. The available visual reference is the HTML/CSS frontend in `app/` with the legacy WinForms/WebView2 host in `desktop/Host.cs`.

## Cleanup checklist

- [x] Move the JavaScript and WebView source into `app/` so the project root is easier to scan.
- [x] Put build scripts next to developer tools and installer sources.
- [x] Keep the desktop and performance guides in `docs/` and link them from the README.
- [x] Discover JavaScript syntax-check targets by folder so adding a module requires no npm script edit.
- [x] Create new desktop and installer test fixtures in the system temp directory.
- [x] Update tests and release automation for the new paths.
