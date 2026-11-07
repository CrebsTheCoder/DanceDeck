# Performance checklist - Dance Deck 1.3.1

Updated 7 November 2026.

## Gentler Beat Sync in 1.3.1

- [x] Continuously adapt normal rhythm density using a six-second median and gradual blending; keep brief fills from redefining the baseline. Smooth changing BPM estimates by elapsed time.

- [x] Replace exponential acceleration with a square-root response: doubling rhythm density adds about 41% speed before the tempo multiplier.
- [x] Limit Beat Sync to 2x throughout audio, main-process and native playback paths.
- [x] Smooth acceleration over 0.4 seconds rather than 0.14 seconds.
- [x] Present a catch-up frame at least every 100ms when frames are available, instead of indefinitely discarding late frames on slower decoders.

Validation for 1.3.1: ten regression tests and syntax checks pass. Native input/rendering checks and the two-overlay loop test pass. An oversized 16x request was clamped to 2x by the native host; the Miku stress test presented 80 frames in two seconds. This is a local result, not a guarantee for every machine.

## Beat Sync and independent clocks in 1.3.0

- [x] Rename the audio feature from Smart FPS to Beat Sync throughout the UI.
- [x] Start at 0.8x while listening; scale the normal response with tempo instead of learning every song as 1x. A steady 90 BPM test targets roughly 0.6x; rhythm-density changes still affect the multiplier.
- [x] Make Animation Sync a per-overlay opt-in. Enabling it for one character does not sync other current or newly spawned characters.
- [x] Preserve each unchecked overlay's own clock and FPS. Only opted-in members share the group transport and group FPS; save membership with stage settings.
- [x] Scope restarting to the selected independent animation or the explicitly synced group. Changing group FPS preserves its current phase.
- [x] Replace clamped frame deadlines with monotonic integrated clocks. Rate changes integrate elapsed time without recalculating position from the new rate or discarding decoding delays.
- [x] Retain the current texture during catch-up and avoid uploading frames that are already outdated. Skip complete elapsed loops logically to bound catch-up work and frame memory.
- [x] Add regression checks for opt-in membership, independent settings, slow-tempo response, shared rate continuity and elapsed-time recovery, plus a real native two-overlay clock test in `native/clock-smoke.cjs`.

Validation: all eight regression tests and syntax checks passed. Native geometry, clock and cross-process click-through checks passed. Two real overlays remained aligned through a loop boundary, rate changes, group restart and detaching; the full-app check confirmed native playback and background preview suspension.

Beat Sync shares the audio speed response, not a mandatory animation phase. Identical animations only share phase after both are explicitly included in Animation Sync. Different animation lengths still have different loop durations, and extreme requested rates can exceed available decoding/rendering throughput.

## Click-through correction in 1.2.2

- [x] Enable both Windows layered-window and mouse-transparent styles when passing input to another application. Returning a transparent hit result or setting the painting-transparency style alone did not reliably pass cross-process mouse input.
- [x] Apply click-through immediately when locking/showing the character and restore interactive styles when unlocked over an opaque pixel.
- [x] Recheck native flags so window-style changes cannot leave a cached pass-through state out of sync with Windows.
- [x] Verify actual Windows hit routing against a separate process, without moving or clicking the user's cursor. Test locking, unlocking, invisible characters and flipped transparent padding.
- [x] Verify the composed desktop pixel stays visually unchanged when enabling/disabling pass-through and still shows the background at transparent pixels. This checks rendering as well as input routing.

Run `npm run test:native` after building the native host. The cross-process check briefly uses a two-pixel test area and does not send synthetic clicks. The Windows requirements are described in [Microsoft's layered-window documentation](https://learn.microsoft.com/en-us/windows/win32/winmsg/window-features).

## Hitbox correction in 1.2.1

- [x] Fit the held-character outline to pixels with alpha above the click threshold, excluding transparent image padding.
- [x] Mirror the tight outline correctly when flipped and scale it with the current native destination.
- [x] Keep transparent holes and padding click-through; require an opaque pixel before right-click capture as well as left-click capture.
- [x] Only scan outline bounds while held, at most about eight times per second. Native point hit testing stays constant-time.
- [x] Add native self-tests for transparent margins, holes, bottom-up frames, scaling, flipped bounds and fully transparent frames. Run `native/publish/DanceDeck.Renderer.exe --self-test`.

## Native desktop overlays

- [x] Replace Chromium dancer windows with a shared native SDL 3 host. The tested Windows backend is Direct3D 11. The library and settings remain Electron windows.
- [x] Decode original GIF/APNG files with the bundled native FFmpeg decoder and stream full-colour BGRA frames to reusable SDL textures. Desktop overlays no longer compile WebM cache files.
- [x] Preserve GIF/APNG frame delays and looping. Keep a bounded queue of one decoded frame, one displayed frame, and at most one frame being read. Reuse exact-size buffers instead of keeping every animation frame or oversized shared pool buckets.
- [x] Remove overlay LOD switching. Decode original detail up to a 2048-pixel maximum edge and scale the existing native texture immediately. Resizing does not start a decoder or wait for a conversion, and does not replace a video source.
- [x] Correct SDL swapchain resizing: use SDL's window-size/position APIs so its rendering target tracks the native window size. Keep the texture throughout the resize.
- [x] Retain native drag, right-click settings, size, opacity, horizontal/vertical flips, original timing, FPS controls, and Animation Sync/Beat Sync commands.
- [x] Use source alpha for native hit testing at the cursor. No per-frame GPU readback, 128 x 128 mask scan, or mask IPC is needed for desktop overlays. Locked characters pass clicks through.
- [x] Resize without changing z-order or activating the character. Protect the settings/modal window's native handle when maintaining the topmost layer.
- [x] Use a deadline-based native sleep rather than continuous busy rendering. Only present when a new animation frame or a window/property change requires it.
- [x] Stop the native host after five idle seconds when all dancers have closed, releasing its runtime and GPU resources.
- [x] Bundle SDL and the .NET runtime with the installer. End users do not need a separate .NET installation.

## Library and Workshop previews

- [x] Restore automatic animation on visible local library cards; hovering is no longer required. Limit active previews to eight, prioritising a hovered card when necessary.
- [x] Stop and dispose previews when cards scroll out of view or are reported covered by visibility tracking.
- [x] Pause library playback when the app is hidden, minimized, out of focus, or the document is hidden. Resume visible previews when foregrounded again.
- [x] Freeze remote animated Workshop thumbnails when backgrounded as well.
- [x] Cancel queued and running preview conversions when the library is backgrounded. The separate desktop overlays continue playing.
- [x] Keep low-resolution prepared video caches for library cards, with bounded parallel CPU jobs. These caches are not used by native desktop overlays.
- [x] Preserve progress gradients and repaired menu/text encoding.

## Verification

The local Miku benchmark used `mikubuenahall.apng`: 1350 x 1012, 448 frames, approximately 60 FPS.

- Standalone native tests produced the first frame in about **0.75-1.0 seconds**, with no compressed-video preparation.
- A complete app integration test produced the native first frame in **1.23-1.32 seconds**, created **one Chromium window for the library and zero Chromium dancer windows**, and recorded **zero desktop compilations** through repeated 80/1000/160/1000 DIP resize requests.
- The integration test also started an actual library video preview automatically and verified that backgrounding disposed it.
- The native loop test presented **542 frames over roughly nine seconds**, crossing the 448-frame APNG loop boundary. The displayed-plus-queued count remained **two**, with a separate single in-flight read buffer.
- A native GIF test (`frieren1.gif`, 632 x 448, 50 frames at 10 FPS) produced its first frame in **0.26 seconds**.
- Native render captures at **100 x 100** and **1000 x 1000** retained the character and transparency. Both were checked after correcting the SDL swapchain-size issue.
- A short full-detail Miku test measured about **111-119 MB private memory for the SDL host** and **113 MB for its FFmpeg decoder**. These are individual process measurements, not the total app RAM, and exclude the Electron library/settings processes and dedicated GPU memory. No fixed RAM ceiling is promised.
- Eight regression tests cover native resize/command routing, duplicate futures, memory-budget queue priorities, failure recovery, preview cancellation, automatic visible previews, background disposal, the retained legacy hitbox path, opt-in clock ownership and slow-tempo Beat Sync.

Run `npm test` and `npm run check`. Build the native host with `npm run build:native`. `tests/native-app-smoke.cjs` is an Electron integration harness with isolated settings and hidden native windows. `native/smoke.cjs` accepts a source file path for native playback checks.

## Scope and remaining limits

- [x] Native SDL overlay migration is implemented. The library and controls intentionally remain Electron; this is not a complete native rewrite of every app screen.
- [x] Reuse FFmpeg's existing GIF/APNG decoding and composition. A separate Rust/image-png dependency was researched but was not necessary for this backend.
- [ ] Hardware GPU decoding/encoding of GIF/APNG is not implemented. Source decoding is CPU work; native drawing/scaling uses the GPU. This backend avoids compressed-video preparation instead of enabling unsupported hardware-encoder flags.
- [ ] Extended manual verification across different GPU vendors, Windows display scaling configurations and mixed-DPI multi-monitor arrangements remains future validation. The automated tests do not establish correctness on every device.

Upstream references: [SDL](https://github.com/libsdl-org/SDL), [SDL rendering drivers](https://wiki.libsdl.org/SDL3/SDL_GetRenderDriver), [SDL's Windows resize implementation](https://github.com/libsdl-org/SDL/blob/release-3.4.18/src/video/windows/SDL_windowswindow.c), and [FFmpeg](https://ffmpeg.org/). SDL's license is included under `assets/licenses/SDL3-LICENSE.txt`; the published runtime includes .NET third-party notices.

The earlier 1.1.4 lossless-to-CRF preparation benchmark (31.6 to 11.4 seconds for this Miku) describes the superseded web-overlay approach. Native overlays now bypass that preparation path entirely. Small cached library previews still use background conversion.
