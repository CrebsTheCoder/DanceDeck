# Dance Deck for Windows

Run `releases/Dance Deck Setup.exe` and open Dance Deck from the desktop shortcut. The installer bundles the Avalonia interface, .NET, the Rust desktop backend, FFmpeg, SDL 3, and the Steam bridge. The Avalonia host starts the Rust backend directly over a line-delimited JSON protocol; the installed app does not require Node.js. Preferences and saved stages live in `%APPDATA%/Dance Deck/settings.json`. The installer preserves an existing startup preference.

The unpacked application is `build-native/Dance Deck.exe`. Keep its whole folder together. Closing the library hides it in the tray. Minimizing it or switching tabs disposes inactive previews; after they settle, Dance Deck forces managed collection and trims the library and Rust backend working sets while desktop characters and downloads continue. Workshop loads small still thumbnails only for cards near the viewport.

Library thumbnails decode the first frame of GIF, APNG, PNG, and WebP files off the UI thread. Video thumbnails use a cached or newly extracted still. Animation preparation runs separately and swaps in a looping preview when it is ready.

Windows characters use a persistent layered surface for alpha and click-through. Beat Sync captures system audio through WASAPI and uses Rust to analyze timing and select curves. The current output device must support float audio. Toggle Beat Sync to reconnect after a device change.

The first video download fetches a pinned copy of [Deno](https://github.com/denoland/deno/releases/tag/v2.9.8) on demand for JavaScript challenges handled by yt-dlp. Media caching, downloads, and the background-removal frame pipeline run in Rust; ONNX inference also runs in Rust.

## Build and verify

Install Node x64, the .NET 10 SDK, Rust, and NSIS 3 on Windows. Run the following from the repository root.

```powershell
npm ci
dotnet restore native/DanceDeck.Renderer.csproj -r win-x64
npm run check
npm test
npm run build:desktop
npm run test:desktop
npm run test:native
npm run build
npm run test:installer
```

The release workflow packages the installer and a Windows x64 portable ZIP. Local and CI builds are unsigned. `npm run test:desktop` uses an isolated profile, runs with Node removed from the app's `PATH`, and exercises real mixed-format playback, generated Workshop thumbnails, and native stage controls. `npm run test:installer` installs into a temporary directory, tests an upgrade containing legacy Node files, and checks that settings and saved stages stay untouched. The native input test checks an on-screen pixel before the next render tick during repeated hover entry and exit. [Performance checklist and benchmark](PERFORMANCE.md)

## Profile the desktop UI

```powershell
node tools/profile-ui.cjs --with-stage
```

The profiler uses an isolated settings profile and 18 generated animations to measure the Library, Workshop, minimized window, and desktop playback. Windows is the current release target.
