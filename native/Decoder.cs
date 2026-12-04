using System.Buffers.Binary;
using System.Diagnostics;
using System.Threading.Channels;

sealed class Frame : IDisposable
{
    public required FrameBuffer Data;
    public required Action<FrameBuffer> Return;
    public int Width, Height, Offset, Stride, Index;
    public bool BottomUp;
    public double Duration;
    public void Dispose() { var data = Interlocked.Exchange(ref Data, null!); if (data != null) Return(data); }
}

sealed class Decoder : IDisposable
{
    static readonly object threadBudgetLock = new();
    static readonly int extraThreadBudget = Math.Clamp(Environment.ProcessorCount - 2, 0, 10);
    static int extraThreadsInUse;
    // A two-frame lookahead absorbs decoder scheduling jitter without caching the animation.
    public readonly Channel<Frame> Frames = Channel.CreateBounded<Frame>(new BoundedChannelOptions(2) { SingleReader = false, SingleWriter = true, FullMode = BoundedChannelFullMode.Wait });
    readonly Stack<FrameBuffer> buffers = new();
    readonly object bufferLock = new();
    public long PooledBytes { get { lock (bufferLock) return buffers.Sum(buffer => (long)buffer.Length); } }
    public long FrameAllocatedBytes, FrameAllocations, FrameReuses, FrameDiscards;
    FrameBuffer Rent(int length) {
        lock (bufferLock) {
            while (buffers.TryPop(out var buffer)) {
                if (buffer.Length == length) { Interlocked.Increment(ref FrameReuses); return buffer; }
                buffer.Release();
            }
        }
        Interlocked.Increment(ref FrameAllocations); Interlocked.Add(ref FrameAllocatedBytes, length);
        return new FrameBuffer(length);
    }
    void Return(FrameBuffer buffer) {
        lock (bufferLock) {
            if (!stop.IsCancellationRequested && buffers.Count < 3) { buffers.Push(buffer); return; }
        }
        buffer.Release(); Interlocked.Increment(ref FrameDiscards);
    }
    readonly CancellationTokenSource stop = new();
    Process? process;
    public string? Error;
    public readonly double[] Durations;
    public double FPS = 30;
    double streamDuration;
    readonly double imageDuration;
    public double LoopDuration => imageDuration > 0 ? imageDuration : streamDuration;
    public int FrameCount => Durations.Length > 0 ? Durations.Length : streamDuration > 0 ? (int)Math.Round(streamDuration * FPS) : 0;
    public bool Still;
    public long Decoded;
    public long Memory { get { try { process?.Refresh(); return process?.PrivateMemorySize64 ?? 0; } catch { return 0; } } }
    public Decoder(string ffmpeg, string file, int startFrame = 0, double sourceFPS = 30, string? timingFile = null, string inputCodec = "")
    {
        FPS = sourceFPS;
        Durations = ReadTimings(timingFile ?? file); imageDuration = Durations.Sum();
        if (Durations.Length > 0) { FPS = Durations.Length / imageDuration; Still = Durations.Length == 1; }
        _ = Task.Run(() => Run(ffmpeg, file, Math.Max(0, startFrame), inputCodec));
    }

    int ReserveExtraThreads(string file)
    {
        if (Still || Durations.Length < 2) return 0;
        var (width, height) = Dimensions(file, pngOnly: true);
        if ((long)width * height < 1_000_000) return 0;

        // APNG supports frame threading. Share a bounded number of workers
        // across large sources so several dancers do not multiply memory use.
        lock (threadBudgetLock) {
            int extra = Math.Min(5, extraThreadBudget - extraThreadsInUse);
            extraThreadsInUse += extra;
            return extra;
        }
    }

    async Task Run(string ffmpeg, string file, int startFrame, string inputCodec)
    {
        string errors = ""; Task? stderr = null;
        int extraThreads = 0;
        try
        {
            extraThreads = ReserveExtraThreads(file);
            var info = new ProcessStartInfo(ffmpeg) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
            foreach (var arg in new[] { "-hide_banner", "-loglevel", "info", "-nostdin", "-threads", (1 + extraThreads).ToString(), "-filter_threads", "1", "-stream_loop", "-1", "-i", file, "-an", "-vf", "scale=w='min(2048,iw)':h='min(2048,ih)':force_original_aspect_ratio=decrease:flags=lanczos", "-c:v", "bmp", "-threads", "1", "-pix_fmt", "bgra", "-fps_mode", "passthrough", "-f", "image2pipe", "pipe:1" }) info.ArgumentList.Add(arg);
            if (inputCodec is "libvpx" or "libvpx-vp9") {
                int inputIndex = info.ArgumentList.IndexOf("-i");
                info.ArgumentList.Insert(inputIndex, "-c:v");
                info.ArgumentList.Insert(inputIndex + 1, inputCodec);
            }
            if (startFrame > 0) {
                // Output seeking is accurate for GIF/APNG variable frame timings. It skips
                // stale frames inside FFmpeg rather than presenting a catch-up burst.
                double seconds = Durations.Length > 0 ? Durations.Take(startFrame % Durations.Length).Sum() : startFrame / FPS;
                int output = Path.GetExtension(file) == ".mkv" ? info.ArgumentList.IndexOf("-i") : info.ArgumentList.IndexOf("-an");
                info.ArgumentList.Insert(output, "-ss");
                info.ArgumentList.Insert(output + 1, seconds.ToString("R", System.Globalization.CultureInfo.InvariantCulture));
            }
            process = new Process { StartInfo = info };
            if (!process.Start()) throw new IOException("Could not start animation decoder.");
            stderr = Task.Run(async () => {
                while (await process.StandardError.ReadLineAsync(stop.Token) is { } line) {
                    errors = (errors + line + "\n"); if (errors.Length > 3000) errors = errors[^3000..];
                    if (Durations.Length == 0) {
                        var durationMatch = System.Text.RegularExpressions.Regex.Match(line, @"Duration: (\d+):(\d+):([\d.]+)");
                        if (durationMatch.Success) streamDuration = int.Parse(durationMatch.Groups[1].Value) * 3600 + int.Parse(durationMatch.Groups[2].Value) * 60 + double.Parse(durationMatch.Groups[3].Value, System.Globalization.CultureInfo.InvariantCulture);
                        var match = System.Text.RegularExpressions.Regex.Match(line, @", ([\d.]+) fps");
                        if (match.Success && double.TryParse(match.Groups[1].Value, System.Globalization.CultureInfo.InvariantCulture, out var fps) && fps > 0) FPS = fps;
                    }
                }
            }, stop.Token);
            var input = process.StandardOutput.BaseStream;
            var header = new byte[14]; int index = startFrame;
            while (!stop.IsCancellationRequested)
            {
                await input.ReadExactlyAsync(header, stop.Token);
                int length = BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(2));
                if (header[0] != 'B' || header[1] != 'M' || length < 54 || length > 2048 * 2048 * 4 + 65536) throw new IOException("Invalid frame from decoder.");
                FrameBuffer bytes = Rent(length);
                Frame? frame = null;
                try {
                    header.AsSpan().CopyTo(bytes.GetSpan()); await input.ReadExactlyAsync(bytes.Memory.Slice(14, length - 14), stop.Token);
                    int width = BinaryPrimitives.ReadInt32LittleEndian(bytes.GetSpan().Slice(18));
                    int height = BinaryPrimitives.ReadInt32LittleEndian(bytes.GetSpan().Slice(22));
                    int offset = BinaryPrimitives.ReadInt32LittleEndian(bytes.GetSpan().Slice(10));
                    int bits = BinaryPrimitives.ReadUInt16LittleEndian(bytes.GetSpan().Slice(28));
                    if (width <= 0 || width > 2048 || height == 0 || Math.Abs(height) > 2048 || bits != 32 || offset < 54 || (long)offset + (long)width * 4 * Math.Abs(height) > length) throw new IOException("Unsupported decoded frame layout.");
                    frame = new Frame { Data = bytes, Return = Return, Width = width, Height = Math.Abs(height), BottomUp = height > 0, Offset = offset, Stride = width * 4, Index = index, Duration = Durations.Length > 0 ? Durations[index % Durations.Length] : 1 / FPS };
                    await Frames.Writer.WriteAsync(frame, stop.Token); frame = null; bytes = null!; index++; Decoded++;
                    Host.Wake();
                    if (Still) break;
                } finally { frame?.Dispose(); if (bytes != null && frame == null) Return(bytes); }
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception error) { if (!stop.IsCancellationRequested) Error = error.Message + " " + errors[^Math.Min(250, errors.Length)..]; }
        finally {
            Frames.Writer.TryComplete();
            Host.Wake();
            try { if (process != null && !process.HasExited) process.Kill(true); } catch { }
            if (stop.IsCancellationRequested) while (Frames.Reader.TryRead(out var queued)) queued.Dispose();
            try { if (stderr != null) await stderr; } catch { }
            if (extraThreads > 0) {
                lock (threadBudgetLock) extraThreadsInUse -= extraThreads;
            }
            process?.Dispose();
        }
    }
    public void Dispose()
    {
        stop.Cancel(); try { if (process != null && !process.HasExited) process.Kill(true); } catch { }
        while (Frames.Reader.TryRead(out var frame)) frame.Dispose();
        lock (bufferLock) while (buffers.TryPop(out var buffer)) buffer.Release();
    }
    public static (int Width, int Height) Dimensions(string file, bool pngOnly = false) {
        using var stream = File.OpenRead(file);
        Span<byte> header = stackalloc byte[24];
        int count = stream.Read(header);
        if (count >= 24 && header[0] == 137 && header[1] == 'P')
            return (BinaryPrimitives.ReadInt32BigEndian(header[16..]), BinaryPrimitives.ReadInt32BigEndian(header[20..]));
        if (!pngOnly && count >= 10 && header[0] == 'G' && header[1] == 'I')
            return (BinaryPrimitives.ReadUInt16LittleEndian(header[6..]), BinaryPrimitives.ReadUInt16LittleEndian(header[8..]));
        return (0, 0);
    }
    static double[] ReadTimings(string file)
    {
        using var stream = File.OpenRead(file); using var reader = new BinaryReader(stream);
        var head = reader.ReadBytes(8); var times = new List<double>();
        if (head.Length == 8 && head[0] == 137 && head[1] == 'P' && head[2] == 'N' && head[3] == 'G') {
            while (stream.Position + 12 <= stream.Length) {
                uint length = BinaryPrimitives.ReadUInt32BigEndian(reader.ReadBytes(4));
                string type = System.Text.Encoding.ASCII.GetString(reader.ReadBytes(4));
                long next = stream.Position + length + 4; if (next > stream.Length) break;
                if (type == "fcTL" && length == 26) {
                    var chunk = reader.ReadBytes(26); int numerator = BinaryPrimitives.ReadUInt16BigEndian(chunk.AsSpan(20)); int denominator = BinaryPrimitives.ReadUInt16BigEndian(chunk.AsSpan(22));
                    times.Add(Math.Max(.01, (double)numerator / (denominator == 0 ? 100 : denominator)));
                }
                stream.Position = next;
            }
            return times.Count > 0 ? times.ToArray() : [1];
        }
        if (head.Length >= 6 && head[0] == 'G' && head[1] == 'I' && head[2] == 'F') {
            stream.Position = 10; byte packed = reader.ReadByte(); stream.Position += 2;
            if ((packed & 128) != 0) stream.Position += 3 * (1 << ((packed & 7) + 1));
            double delay = .1;
            void SkipBlocks() { int n; while (stream.Position < stream.Length && (n = reader.ReadByte()) != 0) stream.Position += n; }
            while (stream.Position < stream.Length) {
                byte type = reader.ReadByte(); if (type == 0x3b) break;
                if (type == 0x21) {
                    byte kind = reader.ReadByte();
                    if (kind == 0xf9) { int n = reader.ReadByte(); var block = reader.ReadBytes(n); if (n >= 3) delay = Math.Max(.01, BinaryPrimitives.ReadUInt16LittleEndian(block.AsSpan(1)) / 100.0); reader.ReadByte(); }
                    else SkipBlocks();
                } else if (type == 0x2c) {
                    stream.Position += 8; byte local = reader.ReadByte(); if ((local & 128) != 0) stream.Position += 3 * (1 << ((local & 7) + 1));
                    reader.ReadByte(); SkipBlocks(); times.Add(delay); delay = .1;
                } else break;
            }
            return times.Count > 0 ? times.ToArray() : [];
        }
        return [];
    }
}
