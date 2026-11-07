# Dance Deck

**Electron-free Windows build:** use `releases/Dance Deck Setup.exe`. See [DESKTOP.md](DESKTOP.md) for the WebView2 shell, memory behavior, building, and verification. The Electron instructions below remain for the legacy shell.

A neubrutalist Electron library with native SDL/Direct3D desktop characters and a restricted control bridge. No AI generation and no API key required.

See [the performance checklist](PERFORMANCE.md) for implemented optimizations, measured results, and native-renderer research.

## Run

For the Windows version, run **Dance Deck Setup 1.0.0.exe** to install per user, then launch Dance Deck from its desktop or Start menu shortcut. It does not require Node.js. The installed app uses stable files instead of a self-extracting temporary folder. Exit older versions from their tray before updating. Closing its main window hides it to the notification tray while characters keep playing. Click the tray icon or choose **Open Dance Deck** to return. Choose **Exit Dance Deck** in the tray menu to close the app and all dancers fully.

Install Node.js, open this folder in a terminal, then run:

```powershell
npm install
npm start
```

The app automatically scans `C:\Program Files (x86)\Steam\steamapps\workshop\content\3474900`. Use **Add Your Folder** for other libraries or Steam drives. Supported assets: GIF, APNG, animated WebP, and still PNG. Files are played as supplied; opaque backgrounds remain opaque.

Click **Add to Desktop** and drag a character to move it. Right-click for a custom neubrutalist control panel with size (80–1000px) and playback FPS (1–120) sliders, original timing, click-through, shared clock, restart together, and removal. Dragging only moves; scrolling never resizes. Use **Unlock All** in the library to interact with click-through characters again, or toggle click-through off while their control panel remains open. Characters can appear above the Windows taskbar. Closing the library leaves active dancers running; clear the stage and close the library to exit. Up to 16 dancers at a time.

The gear menu contains Unlock All and Clear All. The global Sync/Unsync button has been removed. Previews use a solid background; unavailable format/FPS badges are hidden. In each character's right-click panel, **Flip Horizontal** and **Flip Vertical** mirror the image independently, including both together. Flipping preserves the window position, size, and playback clock.

Holding a character with the left mouse button shows its window boundary and live X/Y desktop coordinates. The size and FPS values beside their sliders can also be typed; press Enter or leave the field to apply. Button text cannot be selected, and scrollbars are hidden while scrolling still works. Workshop searches show Loading for at least five seconds before reporting an empty result. Chromium session caches use a fresh temporary per-process folder to avoid old cache permission/locking conflicts; saved library preferences stay in the usual per-user folder.

Native desktop interaction tests the current source frame alpha at the cursor: transparent pixels pass mouse input through, including transparent holes inside the character. The held-character outline follows its visible bounds and mirrors correctly when flipped. While held, the character keeps pointer capture so animation movement cannot interrupt dragging or a right-click. New characters spawn fully inside the current monitor's usable desktop, using the saved size and fitting it to smaller screens. A failed spawn is destroyed instead of leaving an invisible hitbox.

MP4, M4V and WebM videos also appear in My Library and play muted and looping, with animated previews, flips and shared-clock support. For videos the FPS control sets the canvas presentation limit while preserving the source video's speed. Image animations retain their frame-by-frame FPS controls. Video codec support comes from Electron. Workshop packs may contain videos rather than GIFs; the original video background remains part of that video. Local video streaming supports byte-range requests and canvas-safe cross-origin loading.

The editor panel has mouse priority over every dancer beneath it. Outside the panel characters remain draggable; an already-held drag keeps capture until released. A periodic non-activating z-order refresh maintains the above-taskbar layer, raising the editor last. Turning click-through on clears any held interaction state.

Each My Library card has an ellipsis menu: **Configure** opens the character panel, **Rename** saves a custom library display name, and **Delete** moves the selected file to the Windows Recycle Bin and closes its active dancers. Deletions use canonical file paths and cached content fingerprints, so duplicate path spellings, identical copies, rescans and source-file restoration do not silently bring removed entries back. Existing hidden entries migrate to the stable deletion index. Renaming does not change Steam's original filename or reset animation settings. Settings are saved atomically, and old scan responses are discarded during edits. These preferences are stored per Windows user. The supplied character image is used for the executable, window and tray icons.

**Animation Sync** is opt-in for each desktop character. Only checked characters share the same native clock and FPS. Other overlays, including newly added ones, keep their own clocks. Changing a group member's FPS updates only that group, while leaving unchecked overlays' settings alone. Turning Animation Sync off continues the selected overlay independently from its current pose. **Restart Synced Group** restarts only group members; **Restart Animation** restarts only the selected independent character. Membership and each character's own FPS are retained with the saved stage.

Desktop characters use a separate native SDL 3 host (Direct3D 11 in the tested Windows configuration), with original GIF/APNG timing and bounded FFmpeg decoding. They no longer create Chromium dancer windows or compile WebM files. The native host retains only a small frame queue and reusable textures. Scaling uses the current source texture immediately, with no LOD conversion or source swap. Sources larger than 2048 pixels are limited to that edge to bound decoded memory. The installer includes the host runtime; building it from source requires the .NET 10 SDK and `npm run build:native`.

Visible local library cards animate automatically, with up to eight active low-resolution previews. Hovering prioritises a card. Offscreen/covered cards stop; hiding, minimizing or backgrounding the library disposes its video players, freezes animated remote thumbnails and cancels preview preparation. Returning to the library resumes visible cards. Desktop characters keep playing independently. See [PERFORMANCE.md](PERFORMANCE.md) for tests, memory measurements and limitations.

## Steam integration

Workshop searches by name, with 30 items per page and Newest or all-time Popular ordering. It reads `https://steamcommunity.com/workshop/browse/?appid=3474900` and resolves item metadata with POST `https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/`. Public browse HTML may change. Requests time out after 15 seconds. Searches debounce and ignore stale responses. Libraries rescan automatically when focused and every five seconds while visible.

**Download** uses the running, signed-in Steam client through `SteamAPI_ISteamUGC_DownloadItem` and AnimaEngine's installed `steam_api64.dll`, accessed with Koffi. Steam must be online and your account must have app access. Downloads stay in Steam's managed Workshop folder and become available in My Library automatically. Steam enforces access. AnimaEngine's installation is required at its current path; no credentials or publisher key are requested. Progress comes from Steam's byte counts. Multiple pack requests can run together; Steam manages the actual transfer scheduling. Duplicate requests for the same pack reuse one download, and each card shows its own busy state. New downloads do not request high priority or interrupt the previous pack.

Cards show playback FPS and the actual local asset format (including APNG detected by the decoder). Steam does not expose a Workshop pack's internal image format or FPS before download; these are labeled as available after download. Popularity displays **subscribers**, the count Steam actually supplies, rather than mislabeling it as exact downloads.

No installed AnimaEngine files are changed. Folder preferences are stored in Electron's per-user application data folder. Local images are served through an opaque-ID custom protocol, with no arbitrary local paths exposed to the renderer. Rendering uses context isolation and sandboxing, and no Node.js integration. Existing image files are read, never executed.

Character controls include an opacity slider and numeric percentage (0–100%). Fully transparent characters also pass all clicks through, and can be restored through My Library configuration. Opacity is saved per animation and applies to new dancers.

The gear menu includes a **Run on startup** switch. It registers the installed executable for the current Windows user, reads its exact named Windows Run entry and StartupApproved state, and can remove that registration again. Startup launches use `--startup`, open quietly in the tray, and restore the dancers left on screen with their position, size, FPS, opacity and flip settings. Add dancers once after updating to save your startup stage. Clearing all saves an empty stage; fully exiting preserves the last stage. Ordinary shortcut launches open the library. Your existing Windows startup choice is preserved.

**Beat Sync** starts at **0.8x** while listening. Once tempo is available, its normal speed scales from that starting point (for example, a steady 90 BPM rhythm targets about 0.6x before density effects). The opening rhythm is learned over three seconds, then a rolling six-second median gradually adapts the normal density to sustained changes. Brief fills do not reset it. Tempo estimates also keep updating; learning never forces every song to 1x. Faster rolls increase speed and calmer sections can slow it, with a gentle square-root acceleration curve, smoother transitions and a 0.5x-2x limit. Three seconds of silence clears the learned density baseline. Toggle Beat Sync off and on to relearn. The [realtime-bpm-analyzer](https://github.com/dlepaux/realtime-bpm-analyzer) provides the longer-term BPM reference. Beat Sync changes playback speed without forcing unchecked overlays onto a shared phase. Opted-in Animation Sync members use one integrated transport even while Beat Sync changes speed. Native clocks retain elapsed time through decoding delays and skip outdated presentation work to catch up. Musical interpretation remains approximate.

Audio is processed in silent Web Audio worklets; the library estimates tempo, while energy onsets gently align phase and detect silence. Numeric envelopes and tempo estimates are kept in memory; no audio/video is saved or uploaded. The Windows display-capture API initially supplies a video track, which is stopped immediately; only system audio remains live. Beat Sync is separate from the manual FPS preference and does not overwrite it. Library previews retain their saved playback timing. The vendored library's Apache-2.0 license is included under `assets/bpm/LICENSE.txt`.


