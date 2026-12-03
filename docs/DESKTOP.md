# Dance Deck for Windows

Run `releases/Dance Deck Setup.exe` and open Dance Deck from the desktop shortcut. The installer bundles the Avalonia interface, .NET, Node, FFmpeg, SDL 3, and the Steam bridge. Preferences and saved stages live in `%APPDATA%/Dance Deck/settings.json`. The installer preserves an existing startup preference.

The unpacked application is `build-native/Dance Deck.exe`. Keep its whole folder together. Closing the library hides it in the tray. Minimizing it or switching tabs disposes inactive previews; after they settle, Dance Deck forces managed collection and trims the library and Node working sets while desktop characters and downloads continue. Workshop loads small still thumbnails only for cards near the viewport.

Library thumbnails decode the first frame of GIF, APNG, PNG, and WebP files off the UI thread. Video thumbnails use a cached or newly extracted still. Animation preparation runs separately and swaps in a looping preview when it is ready.

Windows characters use a persistent layered surface for alpha and click-through. Beat Sync captures system audio through WASAPI and analyzes it in Node. The current output device must support float audio. Toggle Beat Sync to reconnect after a device change.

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
```

The release workflow packages the installer and a Windows x64 portable ZIP. Local and CI builds are unsigned. `npm run test:desktop` uses an isolated profile, real mixed-format playback, generated Workshop thumbnails, and native stage controls. The native input test checks an on-screen pixel before the next render tick during repeated hover entry and exit. [Performance checklist and benchmark](PERFORMANCE.md)

## Profile the desktop UI

```powershell
node tools/profile-ui.cjs --with-stage
```

The profiler uses an isolated settings profile and 18 generated animations to measure the Library, Workshop, minimized window, and desktop playback. Windows is the current release target.
