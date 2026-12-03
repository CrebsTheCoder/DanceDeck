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

## Matched UI benchmark

The reference bundle is the previous working `build-webview2` stage. Publish the legacy benchmark host into that directory to add the test entry point while keeping its existing assets and JavaScript.

```powershell
dotnet publish desktop/DanceDeck.Desktop.csproj -c Release -r win-x64 --self-contained true -o build-webview2
node tools/profile-ui.cjs
```

The benchmark uses separate profiles and the same 18 media files in both builds. Windows deployment is the current release target. macOS and Linux validation are deferred.

## Desktop UI comparison

The GitHub reference uses WinForms with WebView2. The screenshot supplied for the Avalonia parity work matches the classic HTML/CSS frontend in this checkout. Use a staged WebView2 bundle with that frontend and publish the legacy host as shown above before running the comparison.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/capture-ui-parity.ps1 -WebViewDirectory build-webview2
```

The script launches both unpacked apps with isolated profiles, captures the visible Windows frames at the monitor's DPI, and records window bounds. It exercises minimize, restore, resize, and maximize, then captures Library, Workshop, Tools, Settings, and Character Controls. The legacy host records WebView2 computed styles and element bounds through DevTools Protocol.

Avalonia and WebView2 rasterize text, thin strokes, and animated media differently. The library uses a virtualized native scroller, so the header and search stay in view during scrolling. Native file pickers, context menus, and some dialogs also use platform controls. Workshop captures use fixture results, and cannot establish parity for a signed-in Steam download or live GitHub release check. The desktop renderer continues to supply transparent character windows.

The parity run on Windows at 120 DPI captured both builds at 2489 × 1405 maximized, 1220 × 850 restored, and 360 × 690 for Character Controls. Animation frames were live in each capture and could differ between builds. Library rename and delete still use native dialogs, while the WebView2 reference can defer edits and offer Undo. The comparisons covered one monitor scale.
