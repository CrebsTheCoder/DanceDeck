# Memory improvements â€” 7 November 2026

The renderer now releases large pixel buffers directly when a character closes, instead of leaving their reclamation to the .NET large-object heap. The frame queue, original resolution, transparency and direct source playback remain unchanged.

## Same-file before/after profile

Same Miku and Teto APNG files, 1350 Ã— 1012 decode resolution, 1000 Ã— 1000 hidden native windows, 45 FPS requested. Private resident memory sampled once per second with the same profiling tool and stage lengths.

| Measurement | Before | After | Reduction |
|---|---:|---:|---:|
| Renderer with two characters, 30 samples | 206.1 MiB | 165.0 MiB | 20% |
| Renderer after removing Teto, 12 samples | 189.2 MiB | 108.3 MiB | 43% |
| Renderer plus decoders/console with two characters | 365.8 MiB | 325.4 MiB | 11% |

The two FFmpeg decoders still use about 157 MiB combined. This change does not remove their cost. Playback averaged 43.2 and 42.5 FPS in the after capture, versus 43.6 and 42.5 FPS in the baseline. These are short local measurements, not universal RAM or FPS guarantees. The library is excluded from this controlled comparison.

## Changes

- Pixel storage uses exact-sized native allocations with explicit ownership and a bounded reuse pool. Closing a character releases queued, pooled and in-flight storage without waiting for GC. Safe handles also protect asynchronous pinned reads and provide a cleanup fallback.
- Decoder shutdown now also disposes the FFmpeg process wrapper and observes the stderr-reader task. The cancellation path drains late queued frames safely.
- Fifteen repeated add/play/remove cycles assert that all of the removed characterâ€™s native pixel storage returns to zero, while a separate keeper character continues running. No forced garbage collection is used.
- Library animated-preview concurrency is reduced from eight to two; hovering prioritizes the hovered card.
- Minimized library windows now enter the same ten-second idle cleanup path as hidden windows. Restoring recreates the view. Beat Sync preserves its audio-analysis view and uses the documented WebView2 low-memory target while backgrounded.

This fixes a demonstrated frame-storage lifetime/retention problem. Remaining renderer/native graphics memory is not claimed to be a proven leak or fully eliminated.

## Evidence

- Original report: `memory-profile-2026-11-07.md`.
- Before samples: `memory-native-two.json`, `memory-native-one-after-remove.json`.
- After samples: `memory-after-native-two.json`, `memory-after-native-one-after-remove.json`.
- After frame/clock diagnostics: `after-native-playback-stats.json`.

Some instantaneous `GC.GetTotalMemory(false)` estimates in the after-profile were negative, so they are not used to quantify improvement; the process resident-memory counters above are independent of those estimates.

The source includes the repeatable storage-lifetime regression in `native/memory-regression.cjs`. Native geometry, pinned-buffer lifetime, input routing, sync and release tests passed, along with all 15 JavaScript tests.

## Desktop verification

The full desktop integration test passed. It verified that minimizing disposes the library view after the idle delay, restoring recreates it, closing to the tray disposes it, and reopening recreates it. Controls, previews, synchronization and actual audio-analysis messages also passed.

With the small 96 × 96 integration fixture, total process-tree private commit was 411.4 MiB while visible and 183.8 MiB in the tray. All WebView2 child processes had exited in the hidden sample. These are commit measurements for a different fixture, not the resident-memory before/after comparison above.
