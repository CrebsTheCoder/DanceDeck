# Dance Deck for Windows — WebView2 edition

Run `releases/Dance Deck Setup.exe` to install, then use the Dance Deck desktop shortcut. Exit the older Electron version from its tray first so both versions do not edit the same settings. The installer is unsigned. It includes Microsoft's signed Evergreen WebView2 bootstrapper; an internet connection is required only if the runtime is missing. The .NET and Node runtimes, FFmpeg, SDL, and Steam bridge are bundled.

The unpacked executable is `build-webview2/Dance Deck.exe`. Keep that entire folder together; the executable uses its adjacent files. End users do not need Node, .NET, Rust, or a development environment installed.

This version replaces the Electron shell with a Windows Forms/WebView2 host. Dancers still run in the existing native SDL/Direct3D renderer. Plain Node runs the existing filesystem, media preparation, Steam, preferences, and synchronization services. No Electron runtime is included in this build. WebView2 uses the system's shared Microsoft runtime; it still has browser processes while screens are open.

Closing the library hides it in the tray. After ten seconds hidden or minimized, its web view is disposed when Beat Sync is off. Restoring the window recreates the view. Reopening rebuilds the view. Dancers and downloads continue. With Beat Sync on, the background view stays alive to analyze audio and requests WebView2�s low-memory target. The library runs at most two animated card previews at once. Controls are disposed on close. Windows Job Objects stop child services and decoders if the host exits unexpectedly.

Library scanning, animated previews, GIF/APNG/WebP/PNG and MP4/WebM/M4V playback, opacity, size/FPS, original timing, flips, click-through, native dragging, individual/group clocks, rename/Recycle Bin deletion, Workshop search/download, tray actions, and startup-stage restoration retain their existing application logic. Beat Sync now captures system audio using native WASAPI, then feeds the existing silent Web Audio analysis. The current default output device must support float audio; toggle Beat Sync after changing output devices.

Preferences use the existing `%APPDATA%/Dance Deck/settings.json`, with fallback migration from `%APPDATA%/dance-deck/settings.json`. The installer preserves an existing named Run registration and updates its executable path. The startup switch applies only to the current user.

## Build

On Windows x64, install Node and .NET 10 SDK, then:

```
npm install
dotnet restore native/DanceDeck.Renderer.csproj
dotnet restore desktop/DanceDeck.Desktop.csproj
npm run build:desktop
```

Install NSIS 3 and add its folder to PATH, then run `npm run build:installer`. This downloads Microsoft's WebView2 bootstrapper, verifies its Microsoft signature, and compiles `installer/DanceDeck.nsi` into `releases/Dance Deck Setup.exe`.

Git tracks source, project files, the dependency lockfile, licenses, icons, installer artwork, and the required vendored `assets/native/SDL3.dll`. Dependencies, downloaded installers, generated bundles, IDE state, and test-session files are excluded. A fresh checkout needs Node.js x64, the .NET 10 SDK, and NSIS 3 to reproduce the Windows installer; it does not need any previous build output.

## GitHub releases

Push a tag (for example, `git tag v1.0.1` followed by `git push origin v1.0.1`) to run `.github/workflows/release.yml`. The tagged commit must contain the workflow. It builds on Windows x64 using Node 24 and .NET 10, runs JavaScript tests and native clock/geometry checks, then creates or updates the tag's GitHub release with:

- `Dance-Deck-Portable-win-x64.zip`: extract the whole archive and run `Dance Deck.exe`. Includes Microsoft's signed WebView2 setup for machines missing that runtime; running that setup requires internet. Preferences still use `%APPDATA%/Dance Deck`.
- `Dance-Deck-Setup-win-x64.exe`: the Windows installer.
- `SHA256SUMS.txt`: checksums for both downloads.

The downloads are also retained as workflow artifacts. The workflow uses the built-in GitHub token; no extra release secret is needed. These builds are unsigned, matching local builds. Desktop interaction/audio tests remain local because they require an interactive desktop and audio device.

## Validation

`npm test`, `npm run check`, and `npm run test:native` cover existing application logic and cross-process native input/visual behavior. `npm run test:desktop` starts the compiled WebView2 app with isolated preferences and a generated APNG. It checks an animated library preview, native spawning, size/FPS/opacity/flips/lock/group controls, the full native-capture/BPM/worklet pipeline, persisted stage settings, disposal of the hidden view, and reopening. It writes `build-webview2/self-test.json` and a screenshot. The test requires a desktop session and working audio output; it does not download Steam content or alter your library/startup registration.

The small-fixture memory measurements in the report include the full process tree's private bytes, including native decoding. They exclude dedicated GPU memory and are not a RAM ceiling. High-resolution sources and additional dancers require more memory. Live Steam download access depends on the user's signed-in Steam account and AnimaEngine installation. Broad multi-monitor/DPI and GPU-vendor validation remains outstanding.

An initial comparison on this machine used a single 96×96, 12 FPS APNG, one dancer, and one active preview. WebView2 measured about 412 MB open and 186 MB hidden. Electron measured about 429 MB open and 383 MB hidden (excluding the 9 MB measurement helper). This is a small reduction while open and approximately half the private memory in tray mode. Beat Sync was off for the hidden measurement; leaving it on keeps the analysis view alive. These are individual short runs, not universal performance guarantees.

See [README.md](../README.md) for features and [PERFORMANCE.md](PERFORMANCE.md) for native renderer details.
