# Repository map

| Area | Where to start |
| --- | --- |
| Desktop lifecycle and tray | `desktop/NativeUi/DesktopHost.cs` starts `app/dance-deck-backend.exe` directly over the line-delimited JSON protocol. |
| Library, settings, and stage | Rust orchestration lives in `app/backend/src/desktop/` and its supporting modules in `app/backend/src/`. Avalonia owns the library and character-control windows. |
| Library and character controls | `desktop/NativeUi/LibraryWindow.cs`, `CardGrid.cs`, and `CharacterWindow.cs` contain the Windows UI. `DeckDesign.cs` contains the desktop interface styles. |
| Playback, overlays, and beat sync | `app/backend/src/desktop/renderer.rs` controls the C# renderer in `native/Program.cs`. Audio capture starts in `desktop/NativeUi/BeatCapture.cs`. Rust analyzes beat timing and selects curves in `native/beat-analysis.rs` and `native/beat-curve.rs`. |
| Steam Workshop and media tools | Workshop parsing, the Steam client, media caching, downloader jobs, and background-removal coordination live in `app/backend/src/`. Rust calls the ONNX Runtime in `native/onnx.rs`. |
| Build and installer | The root Cargo workspace builds the backend, beat analysis, edge matting, and inference. `tools/build-desktop.ps1` stages the bundle. `installer/build-installer.ps1` compiles the NSIS installer using `installer/DanceDeck.nsi`. |
| Checks and profiling | `tests/` covers app logic and Windows integration. Native checks sit alongside the renderer in `native/`. Profiling scripts live in `tools/` and historical captures in `reports/`. |

The staged Windows bundle lives in `build-native/`. The host starts the Rust backend from the bundle's `app/` directory, which also receives media binaries and assets. npm and Node remain developer/CI build and test dependencies only. [Desktop guide](DESKTOP.md)
