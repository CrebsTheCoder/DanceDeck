using System.Diagnostics;
using System.Text.Json;

// A real second-process receiver. Only a two-pixel test area is onscreen;
// no synthetic mouse input is sent and the user's cursor is never moved.
static class InputRoutingTest
{
    public static int Target()
    {
        Win.SetProcessDpiAwarenessContext(new nint(-4)); Sdl.Require(Sdl.SDL_Init(0x20));
        nint window = Win.CreateWindowExW(0x08000088, "BUTTON", "Input test", 0x90000000, 0, 0, 2, 2, 0, 0, 0, 0);
        if (window == 0) return 1;
        Console.WriteLine(JsonSerializer.Serialize(new { hwnd = window.ToInt64().ToString(), pid = Environment.ProcessId }));
        bool done = false;
        _ = Task.Run(() => { Console.ReadLine(); Volatile.Write(ref done, true); });
        while (!Volatile.Read(ref done)) { while (Sdl.SDL_PollEvent(out _)) { } Thread.Sleep(2); }
        Win.DestroyWindow(window); Sdl.SDL_Quit(); return 0;
    }
    public static int Run(string ffmpeg)
    {
        var info = new ProcessStartInfo(Environment.ProcessPath!) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true };
        info.ArgumentList.Add("--input-target");
        using var receiver = Process.Start(info)!;
        string file = Path.Combine(Path.GetTempPath(), "dance-input-" + Guid.NewGuid() + ".png");
        Dancer? dancer = null;
        try {
            using var ready = JsonDocument.Parse(receiver.StandardOutput.ReadLine() ?? throw new Exception("Receiver did not start."));
            nint target = new(long.Parse(ready.RootElement.GetProperty("hwnd").GetString()!));
            if (ready.RootElement.GetProperty("pid").GetInt32() == Environment.ProcessId) throw new Exception("Receiver must be in another process.");
            var point = new Win.Point { x = 0, y = 0 };
            if (Win.WindowFromPoint(point) != target) throw new Exception("Receiver did not own the test point.");
            WriteFixture(file);
            uint Pixel() { Win.DwmFlush(); nint dc = Win.GetDC(0); try { return Win.GetPixel(dc, 0, 0); } finally { Win.ReleaseDC(0, dc); } }
            uint background = Pixel();
            Win.SetProcessDpiAwarenessContext(new nint(-4)); Sdl.Require(Sdl.SDL_Init(0x20)); Host.Ffmpeg = ffmpeg;
            dancer = new Dancer("input-test", file, -79, -79, 80, 80, false);
            var timer = Stopwatch.StartNew();
            while (dancer.Current == null && timer.ElapsedMilliseconds < 10000) {
                while (Sdl.SDL_PollEvent(out _)) { }
                dancer.Tick(Stopwatch.GetTimestamp() / (double)Stopwatch.Frequency); Thread.Sleep(2);
            }
            if (dancer.Current == null) throw new Exception("Test frame did not load.");
            dancer.Show(); while (Sdl.SDL_PollEvent(out _)) { }
            Host.Dancers.Add(dancer.Id, dancer);
            void Check(bool locked, nint expected, string label, uint expectedPixel) {
                dancer.SetLocked(locked);
                dancer.Tick(Stopwatch.GetTimestamp() / (double)Stopwatch.Frequency);
                nint found = Win.WindowFromPoint(point);
                if (found != expected) throw new Exception($"{label}: expected {expected}, received {found}; style {Win.GetWindowLongPtrW(dancer.Hwnd, -20):X}.");
                uint pixel = Pixel();
                if (pixel != expectedPixel) throw new Exception($"{label}: rendering changed, expected pixel {expectedPixel:X}, received {pixel:X}.");
                Console.WriteLine(label + " passed.");
            }
            Check(false, dancer.Hwnd, "Unlocked opaque pixel captures input", 0xff);
            // Resolve and deliver the click before any hover update, button-up,
            // or new animation frame. The test leaves the hardware cursor alone.
            using (var output = new StringWriter()) {
                var console = Console.Out;
                try {
                    Console.SetOut(output);
                    Win.SendMessageW(Win.WindowFromPoint(point), 0x204, new nint(2), new nint(79 | (79 << 16)));
                } finally { Console.SetOut(console); }
                using var menu = JsonDocument.Parse(output.ToString());
                if (menu.RootElement.GetProperty("type").GetString() != "menu"
                    || menu.RootElement.GetProperty("id").GetString() != dancer.Id)
                    throw new Exception("The spawned character did not open its menu on right-click.");
            }
            Console.WriteLine("An unlocked character opens its menu on the first right-click.");
            Check(true, target, "Locked overlay passes input to another process without changing its image", 0xff);
            void Paint(bool blue) {
                var current = dancer.Current!;
                var data = new FrameBuffer(current.Data.Length);
                current.Data.GetSpan().CopyTo(data.GetSpan());
                for (int y = 0; y < current.Height; y++) for (int x = 0; x < current.Width; x++) {
                    int pixel = current.Offset + y * current.Stride + x * 4;
                    data[pixel] = (byte)(blue ? 255 : 0); data[pixel + 2] = (byte)(blue ? 0 : 255);
                }
                dancer.Upload(new Frame { Data = data, Return = buffer => buffer.Release(), Width = current.Width, Height = current.Height, Offset = current.Offset, Stride = current.Stride, BottomUp = current.BottomUp, Duration = current.Duration });
            }
            Paint(true);
            Check(true, target, "Locked animation presents its next frame on the actual desktop", 0xff0000);
            dancer.RestoreTexture(true);
            Check(true, target, "Graphics reset retains the visible locked frame", 0xff0000);
            Paint(false);
            Check(true, target, "Locked animation continues after graphics reset", 0xff);
            nint foreground = Win.GetForegroundWindow();
            Win.SetWindowPos(target, Win.Topmost, 0, 0, Win.GetSystemMetrics(0), Win.GetSystemMetrics(1), 0x10);
            if (Pixel() == 0xff) throw new Exception("Test receiver did not cover the character.");
            OverlayLayer.Repair(target);
            Check(true, target, "Fullscreen topmost promotion repairs visuals while keeping game input", 0xff);
            nint afterRepair = Win.GetForegroundWindow();
            if (afterRepair != foreground && (afterRepair == dancer.Hwnd || afterRepair == target)) throw new Exception("Overlay repair stole foreground focus.");
            // Repeated checks must leave the controls above the characters.
            Host.Protected.Add(target);
            OverlayLayer.Repair(target, true);
            if (Pixel() == 0xff) throw new Exception("Overlay repair covered protected controls.");
            // Simulate a character being promoted while the foreground stays
            // unchanged; the periodic check must still restore the controls.
            for (int attempt = 0; attempt < 60; attempt++) {
                Win.SetWindowPos(dancer.Hwnd, Win.Topmost, 0, 0, 0, 0, 0x13);
                if (Pixel() == 0xff) throw new Exception("Character promotion flashed above protected controls before repair.");
                dancer.SetLocked(attempt % 2 == 0);
                dancer.Dirty = true; dancer.Tick(Host.Now);
                if (Pixel() == 0xff) throw new Exception("Character presentation flashed above protected controls.");
            }
            OverlayLayer.Repair(dancer.Hwnd);
            if (Pixel() == 0xff) throw new Exception("Idle overlay repair left a character above protected controls.");
            OverlayLayer.Repair(target, true);
            if (Pixel() == 0xff) throw new Exception("Focusing protected controls promoted a character.");
            Console.WriteLine("Protected controls stay above 60 character promotions and presentations without delayed repair.");
            Host.Protected.Clear();
            Win.SetWindowPos(target, Win.Topmost, 0, 0, 2, 2, 0x10);
            Thread.Sleep(50);
            background = Pixel();
            OverlayLayer.Repair(target);
            Check(false, dancer.Hwnd, "Unlock restores character input", 0xff);
            dancer.Opacity = 0;
            Check(false, target, "Invisible character passes input through", background);
            dancer.Opacity = 1;
            Check(false, dancer.Hwnd, "Restoring opacity restores character input", 0xff);
            dancer.FlipX = dancer.FlipY = true; dancer.Dirty = true;
            Check(false, target, "Flipped transparent padding passes through", background);
            dancer.FlipX = dancer.FlipY = false; dancer.Dirty = true;
            Check(false, dancer.Hwnd, "Flipping back restores opaque hit testing", 0xff);
            dancer.SetLocked(true);
            nint beforeGuides = Win.GetForegroundWindow();
            using (var guides = new AlignmentGuides()) {
                var source = new AlignmentRect(-4, -4, 8, 8);
                guides.Show(source, new AlignmentSnap(0, 0, null, 0, null, source));
                if (Win.WindowFromPoint(point) != target) throw new Exception("Alignment guide intercepted input.");
                if (Win.GetForegroundWindow() != beforeGuides) throw new Exception("Alignment guide stole focus.");
                if (Pixel() != 0xeb58ef) throw new Exception("Alignment guide was not composited above the sprite.");
            }
            if (Pixel() == 0xeb58ef) throw new Exception("Alignment guide remained after release.");
            Console.WriteLine("Alignment guides render above sprites, pass input through, preserve focus and dispose cleanly.");
            return 0;
        } catch (Exception e) { Console.Error.WriteLine(e); return 1; }
        finally {
            dancer?.Dispose(); Sdl.SDL_Quit();
            try { receiver.StandardInput.WriteLine("quit"); if (!receiver.WaitForExit(1000)) receiver.Kill(true); } catch { }
            try { File.Delete(file); } catch { }
        }
    }
    static void WriteFixture(string file)
    {
        using var output = File.Create(file);
        output.Write(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 });
        void Chunk(string type, byte[] data) {
            var size = new byte[4]; System.Buffers.Binary.BinaryPrimitives.WriteInt32BigEndian(size, data.Length); output.Write(size);
            byte[] name = System.Text.Encoding.ASCII.GetBytes(type); output.Write(name); output.Write(data);
            uint crc = uint.MaxValue;
            foreach (byte value in name.Concat(data)) { crc ^= value; for (int i = 0; i < 8; i++) crc = (crc >> 1) ^ ((crc & 1) != 0 ? 0xedb88320u : 0u); }
            System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(size, ~crc); output.Write(size);
        }
        var header = new byte[13]; header[3] = 4; header[7] = 4; header[8] = 8; header[9] = 6; Chunk("IHDR", header);
        using var encoded = new MemoryStream();
        using (var zip = new System.IO.Compression.ZLibStream(encoded, System.IO.Compression.CompressionLevel.Fastest, true)) {
            for (int y = 0; y < 4; y++) { zip.WriteByte(0); for (int x = 0; x < 4; x++) zip.Write(new byte[] { 255, 0, 0, (byte)(x == 0 && y == 0 || x == 1 && y == 1 ? 0 : 255) }); }
        }
        Chunk("IDAT", encoded.ToArray()); Chunk("IEND", []);
    }
}
