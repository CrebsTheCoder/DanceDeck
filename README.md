<div align="center">

<img src="assets/icon.png" alt="Dance Deck icon" width="96">

# Dance Deck

**Give your desktop a little rhythm.**

Bring GIFs, animated images, and videos onto your Windows desktop. Build a character library, discover animations on Steam Workshop, and let your favorites dance above your other windows.

[![Download](https://img.shields.io/badge/Download-Windows-087bff?style=for-the-badge)](https://github.com/CrebsTheCoder/DanceDeck/releases)
[![Features](https://img.shields.io/badge/Explore-Features-087bff?style=for-the-badge)](#features)
[![Showcases](https://img.shields.io/badge/Explore-Showcases-087bff?style=for-the-badge)](#showcases)
[![Build](https://img.shields.io/badge/Develop-Build_from_source-087bff?style=for-the-badge)](#build-from-source)

<img src="assets/screenshots/library.png" alt="Dance Deck library with animated character previews, format and playback badges, and Add to Desktop buttons" width="860">

<sub>A bold, paper-textured library. Transparent characters. Your own desktop stage.</sub>

</div>

---

## Features

| Feature | What you can do |
| :--- | :--- |
| **Desktop characters** | Keep up to 16 animations above other windows, then drag each character into place. |
| **Your own library** | Add folders, search by name, and preview animations before adding them to the desktop. |
| **Steam Workshop** | Search AnimaEngine's Workshop, sort by Newest or Popular, and download through your signed-in Steam client. |
| **Cached browsing** | Reopen saved Workshop pages immediately. Background checks replace the page only when results change. |
| **Character controls** | Adjust size, playback FPS, opacity, horizontal and vertical flips, and click-through behavior. |
| **Animation Sync** | Opt individual characters into one shared clock and FPS, with a restart button for the synced group. |
| **Beat Sync** | Automatically choose music-driven Hero, Bullet, or Jump Cut curves, with manual overrides, intensity, and timing adjustment. |
| **Library management** | Give animations custom names, configure them, or move their source files to the Recycle Bin. |
| **Tray and startup** | Keep characters running after closing the library, and optionally restore your stage when Windows starts. |

## Requirements

Characters can appear over games whose fullscreen mode supports Windows desktop overlays, including borderless fullscreen and compatible Windows fullscreen optimizations. Dance Deck restores their stacking order when a game gains focus, changes its window bounds, or promotes itself above the characters, without taking keyboard focus. Lock characters to pass mouse input through to the game.

True exclusive fullscreen can bypass desktop overlays. Compatibility depends on the game's presentation mode and overlay restrictions; support for every game (including Valorant) is not guaranteed. Dance Deck does not inject code into games or bypass anti-cheat protections.

| Requirement | Details |
| :--- | :--- |
| **Windows x64** | The current desktop build uses Windows Forms, WebView2, and a native SDL renderer. |
| **Microsoft Edge WebView2 Runtime** | The installer includes Microsoft's bootstrapper. Internet access is needed if the runtime must be installed. |
| **Your animation files** | Local playback works without Steam or AnimaEngine. No character packs are included. |
| **Steam + AnimaEngine** | Needed for Workshop downloads: Steam must be running and signed in to an account with access to AnimaEngine. |
| **System audio output** | Needed for Beat Sync. The current audio output must support 32-bit float loopback capture. |

The installer includes the application's Node, .NET, FFmpeg, and SDL components. You do not need development tools to use the installed app.

## Installation

1. Open [Releases](https://github.com/CrebsTheCoder/DanceDeck/releases) and download **Dance Deck Setup.exe** from an available release.
2. If Dance Deck is already running, choose **Exit Dance Deck** from its tray menu before updating.
3. Run the installer, then open **Dance Deck** from the desktop or Start menu shortcut.
4. Open **My Library**, choose **Add Folder** if needed, and click **Add to Desktop** on an animation.

If you are building locally, the installer is generated at `releases/Dance Deck Setup.exe`. The current installer is unsigned.

> [!NOTE]
> Closing the library hides it in the notification tray; your characters keep playing. Use the tray icon to reopen it, or choose **Exit Dance Deck** to close the app completely.

---

## Showcases

Screenshots show the current Windows app. My Library and Character Controls show the current setup of the project maintainer. Character art and Workshop previews belong to their respective creators.

### My Library

Keep local animations together, search by name, and add them to the desktop in one click. Visible cards animate automatically, with up to eight previews active at a time. Hovering gives a preview priority; backgrounding the library releases preview work while desktop characters continue playing.

<p align="center">
  <img src="assets/screenshots/library.png" alt="My Library showing character previews, playback badges, and per-character menus" width="800">
</p>

Use a card's **⋯** menu to configure the animation, rename its library label, or delete the source file. Renaming changes the displayed name without renaming the original file.

> [!IMPORTANT]
> **Delete** moves the actual source file to the Windows Recycle Bin and closes its active desktop instances. An explicit Workshop re-download clears the matching saved deletion records so the animation can appear in the library again.

### Steam Workshop

Search by name, browse 30 items per page, and switch between **Newest** and **Popular · all time**. Cards show subscriber counts and pack sizes when Steam supplies them. Downloads show a waiting state until Steam reports a measurable percentage.

<p align="center">
  <img src="assets/screenshots/workshop.png" alt="Workshop browser with preview images, sorting, Download buttons, and the Upload to Workshop toolbar button" width="800">
</p>

Successful result pages are saved between launches. Opening a cached page shows it first, then checks Steam in the background. While Workshop is visible and focused, the app also checks roughly once a minute. Unchanged results stay in place; a failed background check leaves the cached page available. Up to 40 query, sort, and page combinations are retained.

<details>
<summary><strong>How the Steam integration works</strong></summary>

Dance Deck reads AnimaEngine's public Workshop listings and retrieves item metadata from Steam's published-file API. Downloads use the signed-in Steam client through `SteamAPI_ISteamUGC_DownloadItem`.

The bridge loads Valve's `steam_api64.dll` from the installed AnimaEngine folder:

```text
C:\Program Files (x86)\Steam\steamapps\common\AnimaEngine\steam_api64.dll
```

It uses AnimaEngine's Steam app ID, `3474900`. The DLL is loaded from that installation, not bundled with Dance Deck. Workshop access remains subject to Steam's account permissions. The bridge does not request your Steam password or a publisher API key.

The default Workshop scan location is:

```text
C:\Program Files (x86)\Steam\steamapps\workshop\content\3474900
```

For media stored on another drive, use **Add Folder**. The Steam DLL path above is currently fixed; adding a library folder does not change that download dependency.

Dance Deck has its own playback, controls, caching, and synchronization implementation. It is not affiliated with or endorsed by AnimaEngine or Valve.

</details>

### Character controls

Right-click a desktop character, or choose **Configure** from its library card, to open its control panel.

**Snap Alignment** is on by default and remembers your choice. While dragging, a character snaps within about 10 screen pixels of another character's edges or center on the same monitor. Pink guides show an active match; release the mouse to hide them, or hold **Alt** to move freely. The visible sprite is measured once when the drag starts, so transparent padding and changing animation poses do not make the snap shake.

For exact adjustments, choose another character under **Align With**, then use **Match Height**, **Align Feet**, **Align Top**, **Align Middle**, **Align Left**, or **Align Right**. The nearest character is selected first. Match Height keeps the character's feet in place; use Align Feet afterward to put both characters on the same baseline. Locked characters can be alignment references; unlock the character you want to move or resize. Positions and sizes remain saved across restarts.

<table>
<tr>
<td width="310" align="center">
<img src="assets/screenshots/character-controls.png" alt="Character control panel showing size, playback FPS, opacity, flips, click-through, and animation sync" width="288">
<br><sub>Character playback and appearance controls.</sub>
</td>
<td>

- **Size:** 80–1000 pixels, using the slider or numeric field.
- **Playback:** original animation timing or a custom 1–120 FPS setting.
- **Opacity:** 0–100%, including a numeric percentage.
- **Flips:** mirror horizontally, vertically, or both.
- **Click Through:** let clicks pass through a character.
- **Animation Sync:** join or leave the shared playback group.
- **Restart:** restart the selected character or its synced group.
- **Remove Character:** remove that desktop instance without deleting its library file.

</td>
</tr>
</table>

Drag a character with the left mouse button to move it. Transparent pixels pass clicks through, including holes inside the image. Flipping preserves the character's position and size. Use **Settings → Unlock All** to interact with click-through characters again.

### Two ways to sync

| Mode | Enable it in | Behavior |
| :--- | :--- | :--- |
| **Animation Sync** | A character's control panel | Checked characters share a clock and FPS. Unchecked characters keep their own playback. |
| **Beat Sync** | The library's settings menu | System audio drives speed curves on each detected beat. It does not automatically add characters to the shared group. |

Changing FPS on a synced character updates the group's FPS. **Restart Synced Group** restarts only checked members. Leaving the group lets that character continue independently. Joining a running group starts decoding near its current phase to avoid rushing through old frames.

Beat Sync acquires timing from audio attacks while the tempo analyzer learns the song. Each desktop frame follows the beat clock, with loopback buffering compensated. **Auto** is the default Speed Curve: sustained music uses Hero, isolated strong hits use Bullet, and busy percussive sections use Jump Cut. It waits for sustained changes, keeps a selection for at least four beats, and blends changes over a beat. You can also choose a curve manually in Settings:

- **Hero:** smooth acceleration into each beat and slowdown between hits.
- **Bullet:** a sharp burst followed by a long slow-motion tail.
- **Jump Cut:** a fast hit followed by a near-hold; playback continues forward.

**Intensity** blends between steady rhythm speed (0%) and the full curve (100%). **Timing** adjusts the curve by up to 250 ms: move right if hits feel late, left if early. Curve, intensity, and timing are saved between launches. Grouped characters share one curved transport; independent characters retain their own animation positions.

The underlying rhythm speed starts at **1×** and adapts to tempo and transient density within **0.9×–2×**, so slower songs cannot drag the base playback below 0.9×. Curves add brief slow-motion accents and bursts with an overall **0.15×–3.5×** limit. The curves average to the underlying speed unless that limit clips an extreme setting. Silence releases the beat pulse and returns to 1×; three seconds clears the learned density baseline. Musical interpretation is approximate, and different GIF choreography can place poses at different points in a loop.

### Settings, tray, and startup

Open the gear menu for **Run on startup**, **Beat Sync**, **Unlock All**, and **Clear All**.

Setup closes the running app and its background processes before updating files, then reopens Dance Deck after a successful interactive install. Current versions exit gracefully; older or unresponsive versions are stopped after a short wait. Uninstall also closes the app first.

**Run on startup** uses a current-user Windows sign-in task with no configured delay, normal CPU priority, and no administrator prompt. Installing an update migrates an existing enabled startup entry; startup stays off if it was disabled. Saved dancers restore from their source paths while the library opens, so they do not wait for a full library scan (older saved stages need one scan to upgrade). Turn startup off in Dance Deck's settings to remove the sign-in task. Windows still controls when a sign-in task can actually run.

Beat Sync remembers its on/off setting across app restarts and Windows shutdown. If audio initialization stalls, it releases capture and lets you retry the toggle instead of staying disabled. A capture failure keeps your saved preference for the next launch.

Enabling startup launches Dance Deck quietly in the tray and restores your saved desktop stage: positions, size, FPS, opacity, flips, click-through, and sync membership. Clearing the stage saves an empty stage; exiting normally preserves the stage for restoration.

When Beat Sync is off, a hidden library releases its WebView after about ten seconds. Reopening recreates the view. When Beat Sync is on, the hidden audio-analysis view remains active.

## Supported media

| Media | Extensions |
| :--- | :--- |
| Animated images | `.gif`, `.apng`, animated `.webp` |
| Still images | `.png`, still `.webp` |
| Muted looping video | `.mp4`, `.m4v`, `.webm` |

<p align="center">
  <img src="assets/screenshots/tools.png" alt="Tools tab with the Background remover and Video downloader side by side" width="800">
</p>

Playback uses the background in the supplied file. To make a cutout from an opaque video, open **Tools → AI video background remover**. Choose **General (BiRefNet Lite)**, **Detailed (BEN2)**, or **Anime (IS-Net)**, click **Download & Set Up** for that model, then choose a video. Anime is trained on illustrated characters. General can retain props that Anime drops. Enable **Remove moving diagonal stripes** for diagonal stripes. The guide replaces detected stripe pixels with solid gray in the AI input and refreshes the mask on each guided frame. The export uses the original foreground colors. BEN2 with the stripe guide can retain more detail in crowded animation, with longer processing times. **Quality** updates the mask more often. **Fast** keeps the source frame rate and reuses masks across more frames, which can soften or misalign fast-moving edges. The tool uses your GPU (with a CPU fallback), shows the latest processed frame and an estimated time left, and saves a transparent WebM, a transparent APNG, or an MP4 with a replacement background in Downloads. WebM transparency needs a player that supports it (Chrome, Edge, Dance Deck); other players show the cut-out on black. APNG stores every frame as a full image, so a 1080p clip can run to hundreds of megabytes — use WebM unless you need an image format.

In **Tools → Video downloader**, paste a YouTube or public Instagram video link and choose **Download MP4**. Dance Deck sets up yt-dlp on the first download and uses the bundled FFmpeg to save the video in Downloads.

Desktop playback uses FFmpeg and the native renderer. Library previews use prepared media in WebView2. Codec availability can vary with the source file.

## Saved data and privacy

Preferences are stored per Windows user at:

```text
%APPDATA%\Dance Deck\settings.json
```

This includes library folders, custom names, character preferences, the saved stage, deletion records, and cached Workshop result pages. Older `%APPDATA%\dance-deck` settings are migrated when applicable. Library labels do not change original filenames.

Beat Sync analyzes system audio locally. The audio pipeline does not save or upload recordings. Workshop browsing and downloading contact Steam; remote previews are loaded from their supplied URLs. Local media files are decoded, not executed.

---

## Build from source

See the [repository map](docs/REPOSITORY.md) for source entry points and the build layout.

You will need **Node.js x64**, the **.NET 10 SDK**, and **NSIS 3** for the Windows installer. Make `makensis.exe` available on `PATH`.

```powershell
git clone https://github.com/CrebsTheCoder/DanceDeck.git
cd DanceDeck
npm ci
dotnet restore native/DanceDeck.Renderer.csproj
dotnet restore desktop/DanceDeck.Desktop.csproj
npm run build:desktop
npm run build:installer
```

| Output | Location |
| :--- | :--- |
| Unpacked Windows application | `build-webview2/Dance Deck.exe` |
| Windows installer | `releases/Dance Deck Setup.exe` |

Keep the entire `build-webview2` folder together when running an unpacked build. The executable depends on its adjacent application files, runtimes, and native renderer.

<details>
<summary><strong>Architecture and development checks</strong></summary>

The current Windows application uses a **Windows Forms / WebView2** shell, **Node.js** application services, and a separate **SDL 3 / Direct3D** character renderer with **FFmpeg** decoding. The desktop build does not include Electron. `npm start` launches the compiled desktop app; run `npm run build:desktop` first.

```powershell
npm run check
npm test
npm run test:native
npm run test:desktop
```

Build the native renderer before running native checks. The desktop integration check requires a compiled desktop build, an interactive Windows session, and working audio output. It creates isolated test preferences and generated media. See [DESKTOP.md](docs/DESKTOP.md) for the host and build details, and [PERFORMANCE.md](docs/PERFORMANCE.md) for performance notes and measurement limits.

Native decoding uses a bounded frame queue and reusable textures. Sources larger than 2048 pixels on an edge are scaled down to bound decoded frame memory. Actual memory use depends on source size, format, preview preparation, and the number of characters.

</details>

## Troubleshooting

| Problem | What to check |
| :--- | :--- |
| **My library is empty** | Use **Add Folder**, clear the search box, and check that the folder contains a supported format. |
| **Workshop download fails** | Open Steam, sign in, verify account access to AnimaEngine, and check the fixed Steam DLL path described above. |
| **A pack has no GIFs** | It may contain APNGs or video files instead. Some packs contain no supported playable media. |
| **A character has a solid background** | The background is part of the source. Use a transparent image for a cutout. |
| **I cannot click a character** | Choose **Settings → Unlock All**. For an invisible character, open **Configure** from its library card and raise opacity. |
| **Characters run at the same FPS** | Check whether they have **Animation Sync** enabled. Group members intentionally share FPS. |
| **Beat Sync stopped after changing audio devices** | Turn Beat Sync off and on to reconnect to the current system output. |
| **Closing the window did not exit** | This is tray behavior. Choose **Exit Dance Deck** from the notification tray menu. |

For bugs, [open an issue](https://github.com/CrebsTheCoder/DanceDeck/issues) with the app version, Windows version, media format, and steps to reproduce. Include a screenshot when useful, without private desktop content.

## Credits

- **Character artists and Workshop creators** — all showcased artwork remains the property of its respective creators. Downloading a pack does not grant redistribution rights.
- **Valve / Steam** — Workshop listings, metadata, and Steam client download APIs.
- **AnimaEngine** — the Workshop ecosystem used by the optional Steam integration.
- **SDL 3, FFmpeg, Node.js, Microsoft WebView2, NAudio, ONNX Runtime, and DirectML** — the desktop, rendering, decoding, audio, and AI components. Included notices are in [`assets/licenses`](assets/licenses).
- **BEN2** — PramaLLC's [image background removal model](https://huggingface.co/PramaLLC/BEN2), [MIT](assets/licenses/BEN2-LICENSE.txt).
- **IS-Net Anime** — SkyTNT's [anime segmentation model](https://huggingface.co/skytnt/anime-seg), [Apache 2.0](assets/licenses/IS-Net-Anime-LICENSE.txt).
- **BiRefNet Lite** — the AI background-removal model; [included license](assets/licenses/BiRefNet-Lite-LICENSE.txt).
- **realtime-bpm-analyzer** — tempo analysis; [included Apache-2.0 license](assets/bpm/LICENSE.txt).
- **Tabler Icons** — interface icons; [included license](assets/tabler-icons-LICENSE.txt).

Third-party component notices do not grant a license to character artwork or replace those components' own license terms.
