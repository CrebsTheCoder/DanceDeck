# Repository map

| Area | Where to start |
| --- | --- |
| Desktop lifecycle and tray | `desktop/NativeUi/DesktopHost.cs` starts `app/desktop-entry.cjs`. The Node adapter lives in `app/desktop-host.js`. |
| Library, settings, and stage | `app/main.js` owns app state and IPC handlers. `app/desktop-host.js` connects the Node services to the Avalonia host. |
| Library and character controls | `desktop/NativeUi/LibraryWindow.cs`, `CardGrid.cs`, and `CharacterWindow.cs` contain the Windows UI. `DeckDesign.cs` contains the desktop interface styles. |
| Playback, overlays, and beat sync | `app/native-renderer.js` communicates with `native/Program.cs`. Start with `app/native-beat-input.js` for beat detection and `app/beat-motion.js` for beat curves. |
| Steam Workshop and media tools | See `app/workshop.js`, `app/steam-client.js`, and `app/media-tools.js`. |
| Build and installer | `tools/build-desktop.cjs` stages the desktop bundle. `installer/build-installer.ps1` compiles the NSIS installer using `installer/DanceDeck.nsi`. |
| Checks and profiling | `tests/` covers app logic and Windows integration. Native checks sit alongside the renderer in `native/`. Profiling scripts live in `tools/` and historical captures in `reports/`. |

The staged Windows bundle lives in `build-native/`. The host starts the JavaScript services from the bundle's `app/` directory, which also receives the assets. [Desktop guide](DESKTOP.md)
