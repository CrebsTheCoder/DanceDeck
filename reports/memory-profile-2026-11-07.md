# Dance Deck memory profile — 7 November 2026

The memory cost is split between WebView2 for the library, a native SDL/.NET renderer, and one FFmpeg decoder per character. The isolated two-character run averaged **365.8 MiB private resident RAM**, before adding the library and Node backend. The native renderer was the largest animation-side process; the two decoders were the next largest combined cost.

## Measurements

| Capture | Average private resident RAM | Sampled range |
|---|---:|---:|
| Library present, no characters | 292.0 MiB | 237.1–339.0 MiB |
| Live app, one character | 490.3 MiB | 452.3–508.8 MiB |
| Native renderer, no characters | 6.8 MiB | 6.8–6.8 MiB |
| Native playback, Miku | 180.3 MiB | 176.7–184.7 MiB |
| Native playback, Miku + Teto | 365.8 MiB | 326.0–414.1 MiB |
| Native playback, Teto removed | 271.8 MiB | 258.1–298.4 MiB |

These are separate captures, not a single simultaneous two-character full-app total. The live app changed from two characters to zero during setup; a later capture contained one. Window focus and preview activity also varied. The isolated native run avoids those changes and uses the exact Miku/Teto files observed in the live decoder command lines.

## Where the RAM goes

| Component | Library-only capture | Isolated two-character capture |
|---|---:|---:|
| Native renderer | — | 206.1 MiB |
| Animation decoder | — | 156.7 MiB |
| WebView2 gpu-process | 143.3 MiB | — |
| WebView2 renderer | 53.7 MiB | — |
| WebView2 browser | 30.1 MiB | — |
| WebView2 utility | 11.9 MiB | — |
| Node backend | 30.1 MiB | — |
| Desktop host | 20.0 MiB | — |

Small console/crash-handler processes account for the remaining totals. The WebView2 GPU-process figure is system RAM charged to that process, not dedicated graphics-card VRAM.

## Animation detail and frame buffers

- Miku: 1350 × 1012, 182.40 MiB APNG on disk. Teto: 1350 × 1012, 140.26 MiB APNG on disk.
- Each decoded BGRA frame costs **5.21 MiB** even when displayed much smaller. Source resolution is preserved by the current renderer.
- Both characters consistently retained **three displayed/queued frames each**: about **31.3 MiB combined**. That counter excludes a frame being read, a temporary pending upload, and free reusable buffers.
- A separate 20-second allocation-counter run allocated six frame buffers for Miku and five for Teto: **57.3 MiB of cumulative frame-array allocations**, with 878 and 873 buffer reuses respectively at the final sample. One Miku buffer was discarded; this run did not continually allocate a new array for every frame.
- This is not a full animation-frame cache. Hundreds of full-resolution frames per character would require gigabytes.

## Renderer heap and memory after removal

In the 30-second two-character capture, the renderer averaged **206.1 MiB private resident RAM** and **234.1 MiB private committed memory**. Its managed heap averaged **89.1 MiB** and reached **152.4 MiB**. The GC had committed up to **137.0 MiB** at the sampled collections. These GC counters have different collection timings and should not be subtracted as a precise native-heap accounting.

After Teto was removed, its FFmpeg process exited, but the renderer still averaged **189.2 MiB private resident RAM** over the next 12 samples, versus **99.5 MiB** in the initial one-character stage. Its last managed-heap reading was **108.1 MiB**, compared with **35.1 MiB** before the second character was added. This demonstrates delayed reclamation/high-water memory retention; the short capture cannot establish a leak.

The independent allocation-counter run ended at **64.3 MiB managed heap**, **68.4 MiB GC committed memory**, and **199.5 MiB renderer private commit**. Much of the renderer process therefore also lies outside the managed heap: .NET native/runtime allocations, SDL, Direct3D resources and driver allocations are candidates. A native heap/graphics allocation trace is needed to separate those candidates; this report does not pretend process counters identify individual native allocations.

## What to optimize next

1. Profile the renderer’s native/graphics allocations and retained managed heap, particularly after removing a character. There is substantially more memory here than just the visible frame queue.
2. Reduce library browser/preview overhead. WebView2 consumed about **241 MiB** in the library-only sample. The code permits eight simultaneous card previews, independent of the desktop character count. A lower preview budget or previews on hover would trade less UI activity for less RAM.
3. Verify hidden-library teardown with Beat Sync both off and on in a controlled run. Current code disposes the hidden library view after ten seconds only when Beat Sync is off; Beat Sync keeps its web view alive for audio analysis. The live UI was changing during this run, so a controlled open-versus-tray delta was not obtained.
4. If acceptable, decode at a resolution appropriate to displayed size, and increase it when enlarged. That can reduce frame/decoder costs while preserving original detail when needed; it requires careful validation to avoid reintroducing resize delays.

Do not restore a mandatory whole-animation conversion step: that previously made startup slow, and this profile does not justify it as a memory fix.

## Method and limits

- Windows process memory sampled approximately once per second; 5 samples empty, 12 one character, 30 two characters, and 12 after removal. Private resident memory comes from PROCESS_MEMORY_COUNTERS_EX2.PrivateWorkingSetSize; private commit is reported separately.
- Native test windows were hidden, 1000 × 1000 physical pixels, Direct3D 11, 45 FPS, original APNG decoding, two-frame queue. Hidden test windows still decoded and uploaded frames. Actual visible/composited desktop costs can differ.
- Diagnostic counters were added to the native `stats` response only; playback behavior was not changed for this task. Native build and geometry/clock self-tests passed.
- This is a process-level profile plus managed-heap/frame-buffer counters, not a full heap dump or GPU allocation trace. No dedicated VRAM totals were collected. Short runs do not prove or rule out long-term leaks.
- Your screenshot’s three visible rows total about 482 MB. They do not show which FFmpeg/Node processes are included or omitted; the process-tree captures include those children explicitly.

## Reproduce

Run from the repository in PowerShell with access to the app process:

```powershell
./tools/profile-memory.ps1 -Samples 30 -OutputPath reports/memory-live.json
node tools/profile-native.cjs "C:\path\mikubuenahall.apng" "C:\path	etonahall.apng"
```

The second command uses hidden isolated windows and does not edit app preferences. Raw samples are adjacent JSON files; `native-playback-stats.json` contains the staged heap/frame counters and `native-allocation-counters.json` the follow-up buffer-allocation capture.

References: [Windows memory counter definitions](https://learn.microsoft.com/en-us/windows/win32/api/psapi/ns-psapi-process_memory_counters_ex2), [WebView2 process model](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/process-model).
