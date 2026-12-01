using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;

static class Host
{
    public static readonly Dictionary<string, Dancer> Dancers = new();
    public static readonly ConcurrentQueue<JsonElement> Commands = new();
    public static readonly List<nint> Protected = new();
    public static string Ffmpeg = "";
    public static bool SnapEnabled = true;
    public static readonly AnimationClock GroupClock = new();
    static double groupEpoch, groupFPS = 30;
    static BeatMotion globalBeat = new();
    public static double Now => Stopwatch.GetTimestamp() / (double)Stopwatch.Frequency;
    public static void ConfigureGroup(double epoch, double fps, double now) {
        if (groupEpoch != epoch) { groupEpoch = epoch; GroupClock.Reset(now, Math.Max(0, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - epoch) / 1000 * fps * globalBeat.Rate(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())); }
        groupFPS = Math.Clamp(fps, 1, 120); AdvanceGroup(now);
    }
    public static void ConfigureBeat(BeatMotion beat, double now) { globalBeat = beat; AdvanceGroup(now); }
    static void AdvanceGroup(double now) => GroupClock.SetRate(groupFPS * globalBeat.Rate(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()), now);
    static volatile bool stopping;
    static readonly object output = new();
    public static void Emit(object value) { lock (output) Console.WriteLine(JsonSerializer.Serialize(value)); }
    public static bool OverProtected(int x, int y) => Protected.Any(hwnd => Win.IsWindow(hwnd) && Win.IsWindowVisible(hwnd) && Win.GetWindowRect(hwnd, out var rect) && x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom);
    public static void RaiseProtected() { foreach (var hwnd in Protected) if (Win.IsWindow(hwnd) && Win.IsWindowVisible(hwnd)) Win.SetWindowPos(hwnd, Win.Topmost, 0, 0, 0, 0, 0x13); }
    public static nint LowestProtected() {
        nint lowest = 0;
        foreach (var control in Protected) {
            if (!Win.IsWindow(control) || !Win.IsWindowVisible(control)) continue;
            if (lowest == 0) { lowest = control; continue; }
            // If the current anchor precedes this control, this control is lower.
            int count = 0;
            for (nint hwnd = Win.GetWindow(control, 3); hwnd != 0 && count++ < 4096; hwnd = Win.GetWindow(hwnd, 3))
                if (hwnd == lowest) { lowest = control; break; }
        }
        return lowest;
    }
    static string Str(JsonElement j, string name, string fallback = "") => j.TryGetProperty(name, out var v) ? v.GetString() ?? fallback : fallback;
    public static double Num(JsonElement j, string name, double fallback = 0) => j.TryGetProperty(name, out var v) && v.TryGetDouble(out var n) ? n : fallback;
    public static bool Bool(JsonElement j, string name) => j.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.True;
    [STAThread]
    public static int Main(string[] args)
    {
        try {
            Marshal.ThrowExceptionForHR(Win.SetCurrentProcessExplicitAppUserModelID("com.dancedeck.desktop"));
            if (args.Length > 0 && args[0] == "--self-test") { FrameBuffer.SelfTest(); FrameGeometry.SelfTest(); AnimationClock.SelfTest(); BeatMotion.SelfTest(); Alignment.SelfTest(); return 0; }
            if (args.Length > 0 && args[0] == "--input-target") return InputRoutingTest.Target();
            if (args.Length > 1 && args[0] == "--input-test") return InputRoutingTest.Run(args[1]);
            Console.InputEncoding = System.Text.Encoding.UTF8; Console.OutputEncoding = new System.Text.UTF8Encoding(false);
            Win.SetProcessDpiAwarenessContext(new nint(-4));
            Ffmpeg = args.Length > 0 ? args[0] : throw new ArgumentException("FFmpeg path is required.");
            Sdl.Require(Sdl.SDL_Init(0x20));
            _ = Task.Run(async () => {
                try { while (await Console.In.ReadLineAsync() is { } line) { using var json = JsonDocument.Parse(line); Commands.Enqueue(json.RootElement.Clone()); } }
                catch (Exception e) { Emit(new { type = "fatal", message = e.Message }); }
                finally { stopping = true; }
            });
            Emit(new { type = "host-ready", backend = "SDL3", pid = Environment.ProcessId });
            double lastPointerCheck = 0;
            var layer = new OverlayLayer();
            while (!stopping) {
                while (Commands.TryDequeue(out var command)) {
                    try { Handle(command); } catch (Exception e) { Emit(new { type = "error", id = Str(command, "id"), message = e.Message }); }
                }
                while (Sdl.SDL_PollEvent(out var ev)) {
                    if (ev.type == 0x100) stopping = true;
                    if (ev.type == 0x2000 || ev.type == 0x2001) foreach (var dancer in Dancers.Values) if (ev.windowId == 0 || dancer.WindowId == ev.windowId) dancer.RestoreTexture(ev.type == 0x2001);
                    if (ev.type == 0x202 || ev.type == 0x204 || ev.type == 0x206 || ev.type == 0x207) foreach (var dancer in Dancers.Values) if (dancer.WindowId == ev.windowId) dancer.Dirty = true;
                }
                double now = Now; AdvanceGroup(now);
                foreach (var dancer in Dancers.Values.ToArray()) dancer.Tick(now);
                if (Dancers.Count != 0) layer.Tick(now);
                if (now - lastPointerCheck >= .033) {
                    lastPointerCheck = now; Win.GetCursorPos(out var pointer);
                    foreach (var dancer in Dancers.Values) dancer.UpdateInterest(pointer.x, pointer.y);
                }
                Thread.Sleep(Dancers.Count == 0 ? 16 : Dancers.Values.Min(dancer => dancer.WaitMilliseconds(now)));
            }
            foreach (var dancer in Dancers.Values.ToArray()) dancer.Dispose();
            Sdl.SDL_Quit(); return 0;
        } catch (Exception e) { Emit(new { type = "fatal", message = e.ToString() }); return 1; }
    }
    static void Handle(JsonElement j)
    {
        string op = Str(j, "op"), id = Str(j, "id");
        if (op == "quit") { stopping = true; return; }
        if (op == "snap-settings") { SnapEnabled = Bool(j, "enabled"); return; }
        if (op == "protect") {
            Protected.Clear(); foreach (var value in j.GetProperty("handles").EnumerateArray()) if (long.TryParse(value.GetString(), out long hwnd)) Protected.Add(new nint(hwnd));
            RaiseProtected(); return;
        }
        if (op == "add") {
            if (Dancers.Count >= 16) throw new InvalidOperationException("The stage is full.");
            var dancer = new Dancer(id, Str(j, "file"), (int)Num(j, "x"), (int)Num(j, "y"), (int)Num(j, "width", 325), (int)Num(j, "height", 325), Bool(j, "hidden"), Str(j, "timingFile"), Str(j, "inputCodec"));
            Dancers.Add(id, dancer); return;
        }
        if (!Dancers.TryGetValue(id, out var d)) return;
        switch (op) {
            case "close": d.Dispose(); break;
            case "bounds": d.Bounds((int)Num(j, "x"), (int)Num(j, "y"), (int)Num(j, "width"), (int)Num(j, "height")); break;
            case "align":
                string target = Str(j, "target"), mode = Str(j, "mode");
                if (target != id && Dancers.TryGetValue(target, out var other) && d.AlignTo(other, mode)) Emit(new { type = "aligned", id });
                else Emit(new { type = "aligned", id, error = "Choose another visible character to align with." });
                break;
            case "show": d.Show(); break;
            case "raise": if (d.Visible) Win.SetWindowPos(d.Hwnd, Win.Topmost, 0, 0, 0, 0, 0x13); RaiseProtected(); break;
            case "opacity": d.Opacity = (float)Math.Clamp(Num(j, "value", 1), 0, 1); d.Dirty = true; break;
            case "locked": d.SetLocked(Bool(j, "value")); break;
            case "fps": d.SetFPS(Num(j, "value")); break;
            case "restart": d.Restart(); break;
            case "flip": d.FlipX = Bool(j, "x"); d.FlipY = Bool(j, "y"); d.Dirty = true; break;
            case "beat": d.SetBeat(BeatMotion.Read(j, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())); break;
            case "timeline": d.SetTimeline(Bool(j, "enabled"), Num(j, "epoch"), Num(j, "fps", 30)); break;
            case "capture": d.CapturePath = Str(j, "file"); d.Dirty = true; break;
            case "stats": Emit(new { type = "stats", id, shared = d.Shared, frame = d.Current?.Index, clock = d.ClockPosition, rate = d.EffectiveRate, rendered = d.Rendered, decoded = d.Decode.Decoded, retainedFrames = d.Decode.Frames.Reader.Count + (d.Current == null ? 0 : 1), width = d.Current?.Width, height = d.Current?.Height, backend = d.Backend, memory = Process.GetCurrentProcess().PrivateMemorySize64, frameStorageBytes = FrameBuffer.ActiveBytes, managedHeapBytes = GC.GetTotalMemory(false), gcCommittedBytes = GC.GetGCMemoryInfo().TotalCommittedBytes, allocatedBytes = GC.GetTotalAllocatedBytes(), pooledFrameBytes = d.Decode.PooledBytes, frameAllocatedBytes = d.Decode.FrameAllocatedBytes, frameAllocations = d.Decode.FrameAllocations, frameReuses = d.Decode.FrameReuses, frameDiscards = d.Decode.FrameDiscards, decoderMemory = d.Decode.Memory, outputWidth = d.WindowWidth, outputHeight = d.WindowHeight, content = d.ContentBounds, snapEnabled = SnapEnabled }); break;
        }
    }
}

sealed class Dancer : IDisposable
{
    public readonly string Id;
    public readonly nint Window, Renderer, Hwnd;
    public readonly uint WindowId;
    public Decoder Decode { get; private set; }
    readonly string sourceFile, timingFile, inputCodec;
    readonly AnimationClock ownClock = new();
    double sourceEnd, sharedNext, sharedOffset;
    bool firstDecoded = true;
    string gpuBackend = "unknown";
    public string Backend => forceLayered || clickThrough == true ? "win32-layered" : gpuBackend;
    public Frame? Current;
    public bool Dirty = true, Visible, Locked, FlipX, FlipY, Shared;
    BeatMotion beat = new();
    public double TargetFPS, SharedFPS = 30, Epoch;
    public float Opacity = 1;
    public int WindowWidth => width;
    public int WindowHeight => height;
    public AlignmentRect? ContentBounds => ContentRect();
    public long Rendered;
    public string? CapturePath;
    readonly Win.WndProc callback;
    readonly nint previous;
    nint texture;
    int textureWidth, textureHeight;
    bool gpuDirty = true, forceLayered;
    bool ready, destroyed, hidden, dragging, rightHeld;
    int width, height, dragX, dragY, dragCursorX, dragCursorY;
    double lastState;
    PixelBounds visiblePixels;
    readonly AlignmentGuides guides = new();
    AlignmentRect dragOutline;
    readonly List<(AlignmentRect Rect, nint Monitor)> dragTargets = new();
    bool snapped;
    bool? clickThrough;
    readonly bool originallyLayered;
    LayeredPresenter? layered;
    Sdl.Rect destination;
    public Dancer(string id, string file, int x, int y, int w, int h, bool testHidden, string timings = "", string codec = "")
    {
        Id = id; sourceFile = file; timingFile = string.IsNullOrEmpty(timings) ? file : timings; inputCodec = codec; width = Math.Clamp(w, 80, 16384); height = Math.Clamp(h, 80, 16384); hidden = testHidden;
        uint props = Sdl.SDL_CreateProperties();
        try {
            Sdl.SDL_SetStringProperty(props, "SDL.window.create.title", "Dance Deck character");
            Sdl.SDL_SetNumberProperty(props, "SDL.window.create.width", width); Sdl.SDL_SetNumberProperty(props, "SDL.window.create.height", height);
            Sdl.SDL_SetNumberProperty(props, "SDL.window.create.x", x); Sdl.SDL_SetNumberProperty(props, "SDL.window.create.y", y);
            foreach (var key in new[] { "transparent", "borderless", "hidden", "always_on_top", "high_pixel_density" }) Sdl.SDL_SetBooleanProperty(props, "SDL.window.create." + key, true);
            Sdl.SDL_SetBooleanProperty(props, "SDL.window.create.focusable", false);
            Window = Sdl.SDL_CreateWindowWithProperties(props); if (Window == 0) throw new InvalidOperationException(Sdl.Error);
        } finally { Sdl.SDL_DestroyProperties(props); }
        try {
            Renderer = Sdl.SDL_CreateRenderer(Window, Environment.GetEnvironmentVariable("DANCEDECK_SDL_DRIVER"));
            if (Renderer == 0) forceLayered = true;
            else {
                gpuBackend = Marshal.PtrToStringUTF8(Sdl.SDL_GetRendererName(Renderer)) ?? "unknown";
                Sdl.SDL_SetRenderVSync(Renderer, 0);
            }
            Hwnd = Sdl.SDL_GetPointerProperty(Sdl.SDL_GetWindowProperties(Window), "SDL.window.win32.hwnd", 0);
            if (Hwnd == 0) throw new InvalidOperationException("SDL did not expose its native window handle.");
            var style = Win.GetWindowLongPtrW(Hwnd, -20).ToInt64();
            originallyLayered = (style & 0x80000L) != 0;
            Win.SetWindowLongPtrW(Hwnd, -20, new nint((style | 0x08000080L) & ~0x00040000L));
            WindowId = Sdl.SDL_GetWindowID(Window);
            callback = Procedure; previous = Win.SetWindowLongPtrW(Hwnd, -4, Marshal.GetFunctionPointerForDelegate(callback));
            Decode = new Decoder(Host.Ffmpeg, file, timingFile: timingFile, inputCodec: inputCodec);
        } catch { if (Renderer != 0) Sdl.SDL_DestroyRenderer(Renderer); Sdl.SDL_DestroyWindow(Window); throw; }
    }
    public void Bounds(int x, int y, int w, int h)
    {
        width = Math.Clamp(w, 80, 16384); height = Math.Clamp(h, 80, 16384);
        // NOZORDER/NOACTIVATE: resizing cannot jump above the controls.
        Sdl.Require(Sdl.SDL_SetWindowSize(Window, width, height));
        Sdl.Require(Sdl.SDL_SetWindowPosition(Window, x, y));
        Dirty = true;
    }
    AlignmentRect? ContentRect(PixelBounds? measured = null, int? size = null)
    {
        if (Current == null || !Win.GetWindowRect(Hwnd, out var bounds)) return null;
        var pixels = measured ?? FrameGeometry.Measure(Current);
        if (!pixels.HasArea) return null;
        int w = size ?? bounds.right - bounds.left, h = size ?? bounds.bottom - bounds.top;
        double scale = Math.Min((double)w / Current.Width, (double)h / Current.Height);
        var destination = new Sdl.Rect { x = (float)((w - Current.Width * scale) / 2), y = (float)((h - Current.Height * scale) / 2), w = (float)(Current.Width * scale), h = (float)(Current.Height * scale) };
        var rect = FrameGeometry.Project(pixels, destination, Current.Width, Current.Height, FlipX, FlipY);
        return new(bounds.left + rect.x, bounds.top + rect.y, rect.w, rect.h);
    }
    public bool AlignTo(Dancer target, string mode)
    {
        if (Locked || destroyed || target.destroyed || Current == null) return false;
        var pixels = FrameGeometry.Measure(Current);
        if (ContentRect(pixels) is not AlignmentRect source || target.ContentRect() is not AlignmentRect other || !Win.GetWindowRect(Hwnd, out var bounds)) return false;
        int x = bounds.left, y = bounds.top, w = bounds.right - bounds.left, h = bounds.bottom - bounds.top;
        if (mode == "height") {
            double dpi = Math.Max(1, Win.GetDpiForWindow(Hwnd) / 96.0);
            int size = Math.Clamp((int)Math.Round(w * other.Height / source.Height), (int)(80 * dpi), (int)(5000 * dpi));
            if (ContentRect(pixels, size) is not AlignmentRect scaled) return false;
            x += (int)Math.Round(source.CenterX - scaled.CenterX);
            y += (int)Math.Round(source.Bottom - scaled.Bottom);
            w = h = size;
        } else if (mode == "feet") y += (int)Math.Round(other.Bottom - source.Bottom);
        else if (mode == "top") y += (int)Math.Round(other.Y - source.Y);
        else if (mode == "middle") y += (int)Math.Round(other.CenterY - source.CenterY);
        else if (mode == "left") x += (int)Math.Round(other.X - source.X);
        else if (mode == "right") x += (int)Math.Round(other.Right - source.Right);
        else return false;
        Bounds(x, y, w, h); State(); return true;
    }
    void BeginAlignment()
    {
        dragTargets.Clear(); snapped = false;
        visiblePixels = Current == null ? default : FrameGeometry.Measure(Current);
        dragOutline = ContentRect(visiblePixels) is AlignmentRect rect
            ? rect with { X = rect.X - dragX, Y = rect.Y - dragY } : new(0, 0, width, height);
        foreach (var other in Host.Dancers.Values)
            if (other != this && other.Visible && other.Opacity > 0 && other.ContentRect() is AlignmentRect peer)
                dragTargets.Add((peer, Win.MonitorFromWindow(other.Hwnd, 2)));
    }
    void DragTo(int x, int y)
    {
        var source = dragOutline with { X = x + dragOutline.X, Y = y + dragOutline.Y };
        snapped = false;
        if (Host.SnapEnabled && (Win.GetAsyncKeyState(0x12) & 0x8000) == 0) {
            var monitor = Win.MonitorFromPoint(new Win.Point { x = (int)source.CenterX, y = (int)source.CenterY }, 2);
            var snap = Alignment.Snap(source, dragTargets.Where(t => t.Monitor == monitor).Select(t => t.Rect), 10 * Math.Max(1, Win.GetDpiForWindow(Hwnd) / 96.0));
            x += (int)Math.Round(snap.DX); y += (int)Math.Round(snap.DY);
            snapped = snap.GuideX.HasValue || snap.GuideY.HasValue;
            source = source with { X = x + dragOutline.X, Y = y + dragOutline.Y };
            guides.Show(source, snap);
        } else guides.Dispose();
        Win.SetWindowPos(Hwnd, 0, x, y, 0, 0, 0x15);
    }
    public void Show()
    {
        if (hidden || !ready) return;
        Sdl.SDL_ShowWindow(Window); Visible = true;
        Win.GetCursorPos(out var cursor); UpdateInterest(cursor.x, cursor.y);
        Win.SetWindowPos(Hwnd, Win.Topmost, 0, 0, 0, 0, 0x13); Host.RaiseProtected();
    }
    double IndependentRate => (TargetFPS > 0 ? Math.Clamp(TargetFPS / Decode.FPS, .1, 16) : 1)
        * beat.Rate(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    public double ClockPosition => Shared ? Host.GroupClock.Position : ownClock.Position;
    public double EffectiveRate => Shared ? Host.GroupClock.Rate / Math.Max(1, Decode.FPS) : ownClock.Rate;
    public int WaitMilliseconds(double now) {
        if (firstDecoded || Current == null) return 4;
        if (Dirty) return 1; if (Decode.Still) return 16;
        double delay = Shared ? (sharedNext - Host.GroupClock.Position) / Host.GroupClock.Rate : (sourceEnd - ownClock.Position) / ownClock.Rate;
        return Math.Clamp((int)(delay * 1000), 1, 16);
    }
    public void SetBeat(BeatMotion value) {
        double now = Host.Now; beat = value;
        ownClock.SetRate(IndependentRate, now); if (Shared) Host.ConfigureBeat(beat, now);
    }
    public void SetFPS(double fps) { TargetFPS = fps; ownClock.SetRate(IndependentRate, Host.Now); }
    public void SetTimeline(bool enabled, double epoch, double fps) {
        double now = Host.Now; bool wasShared = Shared, reset = wasShared && enabled && Epoch != epoch;
        if (enabled) {
            Host.ConfigureBeat(beat, now);
            Host.ConfigureGroup(epoch, fps, now); Shared = true; SharedFPS = fps; Epoch = epoch;
            if (reset) Restart();
            else if (!wasShared) Restart();
        } else if (wasShared) {
            Shared = false; ownClock.Reset(now, Math.Max(0, sourceEnd - (Current?.Duration ?? 0))); ownClock.SetRate(IndependentRate, now);
        }
    }
    public void Restart() {
        int count = Decode.FrameCount; double sourceFPS = Decode.FPS;
        int startFrame = Shared && count > 1 ? (int)(Host.GroupClock.Position % count) : 0;
        Decode.Dispose(); Decode = new Decoder(Host.Ffmpeg, sourceFile, startFrame, sourceFPS, timingFile, inputCodec);
        firstDecoded = true; sourceEnd = sharedNext = sharedOffset = 0;
        // Keep the current texture visible until the new decoder supplies frame zero.
    }
    public void Tick(double now)
    {
        if (destroyed) return;
        if (!Shared) ownClock.SetRate(IndependentRate, now);
        if (!firstDecoded && !Decode.Still) {
            if (Shared && Decode.FrameCount > 1) {
                double cursor = AnimationClock.SkipLoops(sharedNext, Host.GroupClock.Position, Decode.FrameCount);
                sharedOffset += cursor - sharedNext; sharedNext = cursor;
            } else if (!Shared) sourceEnd = AnimationClock.SkipLoops(sourceEnd, ownClock.Position, Decode.LoopDuration);
        }
        Frame? latest = null;
        int consumed = 0;
        while (consumed < 12 && (firstDecoded || !Decode.Still && (Shared ? Host.GroupClock.Position >= sharedNext : ownClock.Position >= sourceEnd)) && Decode.Frames.Reader.TryRead(out var frame)) {
            if (firstDecoded) {
                firstDecoded = false; sourceEnd = 0;
                if (!Shared) ownClock.Reset(now);
                else if (Decode.FrameCount > 1) sharedOffset = Math.Floor((Host.GroupClock.Position - frame.Index) / Decode.FrameCount) * Decode.FrameCount;
            }
            latest?.Dispose(); latest = frame; consumed++;
            sourceEnd += frame.Duration; sharedNext = frame.Index + sharedOffset + 1;
        }
        // Present the newest available frame on every tick. Throttling late
        // uploads to 10 FPS made temporary decoder delays visibly stutter.
        if (latest != null) {
            Upload(latest);
            if (!ready) {
                ready = true;
                var original = Decoder.Dimensions(timingFile);
                Host.Emit(new { type = "ready", originalWidth = original.Width, originalHeight = original.Height, id = Id, hwnd = Hwnd.ToInt64().ToString(), backend = Backend, width = latest.Width, height = latest.Height, frameCount = Decode.FrameCount, fps = Decode.FPS });
            }
        }
        if (Dirty && Current != null) { Draw(); Dirty = false; }
        if (firstDecoded && Decode.Error != null) { Host.Emit(new { type = "error", id = Id, message = Decode.Error }); Dispose(); }
    }
    internal void Upload(Frame frame)
    {
        if (!ReferenceEquals(Current, frame)) Current?.Dispose();
        Current = frame; gpuDirty = true; Dirty = true;
    }
    unsafe void UploadGpu()
    {
        var frame = Current!;
        nint nextTexture = texture;
        bool changed = texture == 0 || textureWidth != frame.Width || textureHeight != frame.Height;
        if (changed) {
            nextTexture = Sdl.SDL_CreateTexture(Renderer, 0x16362004, 1, frame.Width, frame.Height);
            if (nextTexture == 0) throw new InvalidOperationException(Sdl.Error);
            Sdl.SDL_SetTextureBlendMode(nextTexture, 1); Sdl.SDL_SetTextureScaleMode(nextTexture, 1);
        }
        try { fixed (byte* pixels = frame.Data.GetSpan()) Sdl.Require(Sdl.SDL_UpdateTexture(nextTexture, 0, (nint)(pixels + frame.Offset), frame.Stride)); }
        catch { if (changed) Sdl.SDL_DestroyTexture(nextTexture); throw; }
        if (changed && texture != 0) Sdl.SDL_DestroyTexture(texture);
        texture = nextTexture; textureWidth = frame.Width; textureHeight = frame.Height; gpuDirty = false;
    }
    public void RestoreTexture(bool reset) {
        if (reset && texture != 0) { Sdl.SDL_DestroyTexture(texture); texture = 0; }
        gpuDirty = true; Dirty = true;
    }
    void Draw()
    {
        if (Current == null) return;
        if (Win.GetWindowRect(Hwnd, out var bounds)) { width = bounds.right - bounds.left; height = bounds.bottom - bounds.top; }
        if (width <= 0 || height <= 0) return;
        double scale = Math.Min((double)width / Current.Width, (double)height / Current.Height);
        destination = new Sdl.Rect { x = (float)((width - Current.Width * scale) / 2), y = (float)((height - Current.Height * scale) / 2), w = (float)(Current.Width * scale), h = (float)(Current.Height * scale) };
        int flip = (FlipX ? 1 : 0) | ((Current.BottomUp != FlipY) ? 2 : 0);
        if (!forceLayered && clickThrough != true) {
            try {
                if (gpuDirty || texture == 0) UploadGpu();
                DrawGpu(flip, bounds); return;
            } catch (InvalidOperationException error) {
                forceLayered = true;
                Host.Emit(new { type = "renderer-recovery", id = Id, message = error.Message, backend = "win32-layered" });
            }
        }
        long style = Win.GetWindowLongPtrW(Hwnd, -20).ToInt64();
        if ((style & 0x80000L) == 0) Win.SetWindowLongPtrW(Hwnd, -20, new nint(style | 0x80000L));
        (layered ??= new LayeredPresenter()).Present(Hwnd, Current, width, height, destination, flip, Opacity);
        if (CapturePath != null) {
            layered.Capture(CapturePath); Host.Emit(new { type = "capture", id = Id, file = CapturePath }); CapturePath = null;
        }
        Rendered++;
    }
    void DrawGpu(int flip, Win.Rect bounds)
    {
        var frame = Current!;
        Sdl.SDL_SetRenderDrawColor(Renderer, 0, 0, 0, 0); Sdl.Require(Sdl.SDL_RenderClear(Renderer));
        Sdl.SDL_SetTextureAlphaModFloat(texture, Opacity);
        Sdl.Require(Sdl.SDL_RenderTextureRotated(Renderer, texture, 0, ref destination, 0, 0, flip));
        if (dragging) {
            double now = Stopwatch.GetTimestamp() / (double)Stopwatch.Frequency;
            // Geometry is frozen for the drag so animation poses cannot shake the snap.
            var outline = FrameGeometry.Project(visiblePixels, destination, frame.Width, frame.Height, FlipX, FlipY);
            if (outline.w > 0 && outline.h > 0) {
                Sdl.SDL_SetRenderDrawColor(Renderer, 199, 251, 101, 255); Sdl.SDL_RenderRect(Renderer, ref outline);
                Sdl.SDL_RenderDebugText(Renderer, outline.x + 4, outline.y + 4, snapped ? "ALIGNED - ALT = FREE" : $"X {bounds.left} Y {bounds.top}");
            }
        }
        if (CapturePath != null) {
            var surface = Sdl.SDL_RenderReadPixels(Renderer, 0);
            if (surface != 0) { Sdl.Require(Sdl.SDL_SaveBMP(surface, CapturePath)); Sdl.SDL_DestroySurface(surface); Host.Emit(new { type = "capture", id = Id, file = CapturePath }); }
            CapturePath = null;
        }
        Sdl.Require(Sdl.SDL_RenderPresent(Renderer)); Rendered++;
    }
    public void UpdateInterest(int x, int y)
    {
        if (!Visible || destroyed) return;
        bool pass = !dragging && !rightHeld && !Hit(x, y);
        long style = Win.GetWindowLongPtrW(Hwnd, -20).ToInt64();
        // WS_EX_TRANSPARENT alone only affects paint ordering for a normal
        // window. Layered + transparent is required for cross-process input.
        long next = pass ? style | 0x80020L : style & ~0x20L;
        if (!pass && !originallyLayered && !forceLayered) next &= ~0x80000L;
        if (clickThrough == pass && style == next) return;
        if (style != next) Win.SetWindowLongPtrW(Hwnd, -20, new nint(next));
        if (!pass && !forceLayered) { layered?.Dispose(); layered = null; }
        clickThrough = pass; Dirty = true;
    }
    public void SetLocked(bool value)
    {
        Locked = value;
        if (value) EndDrag();
        Win.GetCursorPos(out var cursor); UpdateInterest(cursor.x, cursor.y);
    }
    bool Hit(int screenX, int screenY)
    {
        if (Locked || Opacity <= 0 || Current == null || Host.OverProtected(screenX, screenY)) return false;
        if (dragging || rightHeld) return true;
        Win.GetWindowRect(Hwnd, out var rect);
        double u = (screenX - rect.left - destination.x) / destination.w, v = (screenY - rect.top - destination.y) / destination.h;
        if (u < 0 || v < 0 || u >= 1 || v >= 1) return false;
        if (FlipX) u = 1 - u; if (FlipY) v = 1 - v;
        int x = Math.Clamp((int)(u * Current.Width), 0, Current.Width - 1), y = Math.Clamp((int)(v * Current.Height), 0, Current.Height - 1);
        return FrameGeometry.Opaque(Current, x, y);
    }
    nint Procedure(nint hwnd, uint msg, nint w, nint l)
    {
        try {
            if (msg == 0x46 && l != 0) { // WM_WINDOWPOSCHANGING: constrain before Windows composites the change.
                nint result = Win.CallWindowProcW(previous, hwnd, msg, w, l);
                var position = Marshal.PtrToStructure<Win.WindowPos>(l);
                if ((position.flags & 0x4) == 0 && Host.LowestProtected() is var control && control != 0) {
                    position.after = control;
                    position.flags |= 0x10; // SWP_NOACTIVATE.
                    Marshal.StructureToPtr(position, l, false);
                }
                return result;
            }
            if (msg == 0x84) { int x = (short)((long)l & 0xffff), y = (short)(((long)l >> 16) & 0xffff); if (!Hit(x, y)) return new nint(-1); }
            if (msg == 0x21) return new nint(3); // MA_NOACTIVATE.
            if (msg == 0x201 && !Locked) {
                Win.GetCursorPos(out var cursor); Win.GetWindowRect(Hwnd, out var rect);
                if (!Hit(cursor.x, cursor.y)) return 0;
                dragging = true; dragX = rect.left; dragY = rect.top; dragCursorX = cursor.x; dragCursorY = cursor.y; BeginAlignment(); Win.SetCapture(Hwnd); Dirty = true; return 0;
            }
            if (msg == 0x200 && dragging) {
                Win.GetCursorPos(out var cursor); DragTo(dragX + cursor.x - dragCursorX, dragY + cursor.y - dragCursorY);
                Dirty = true; double now = Stopwatch.GetTimestamp() / (double)Stopwatch.Frequency;
                if (now - lastState > .04) { State(); lastState = now; } return 0;
            }
            if (msg == 0x202 && dragging) { EndDrag(); State(); return 0; }
            if (msg == 0x204 && !Locked) { Win.GetCursorPos(out var cursor); if (!Hit(cursor.x, cursor.y)) return 0; rightHeld = true; Win.SetCapture(Hwnd); return 0; }
            if (msg == 0x205 && rightHeld) { rightHeld = false; Win.ReleaseCapture(); Host.Emit(new { type = "menu", id = Id }); return 0; }
            if (msg == 0x215) { dragging = false; rightHeld = false; guides.Dispose(); dragTargets.Clear(); Dirty = true; }
        } catch (Exception e) { Host.Emit(new { type = "interaction-error", id = Id, message = e.Message }); }
        return Win.CallWindowProcW(previous, hwnd, msg, w, l);
    }
    public void EndDrag() { if (dragging || rightHeld) Win.ReleaseCapture(); dragging = false; rightHeld = false; guides.Dispose(); dragTargets.Clear(); Dirty = true; }
    void State() { if (Win.GetWindowRect(Hwnd, out var r)) Host.Emit(new { type = "bounds", id = Id, final = !dragging, x = r.left, y = r.top, width = r.right - r.left, height = r.bottom - r.top }); }
    public void Dispose()
    {
        if (destroyed) return; destroyed = true; EndDrag();
        Decode.Dispose(); Current?.Dispose(); Current = null;
        if (Hwnd != 0 && previous != 0) Win.SetWindowLongPtrW(Hwnd, -4, previous);
        layered?.Dispose();
        if (texture != 0) Sdl.SDL_DestroyTexture(texture); Sdl.SDL_DestroyRenderer(Renderer); Sdl.SDL_DestroyWindow(Window);
        Host.Dancers.Remove(Id); Host.Emit(new { type = "closed", id = Id });
    }
}
