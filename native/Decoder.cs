using System.Collections.Concurrent;
using System.Buffers.Binary;
using System.Diagnostics;
using System.Threading.Channels;

sealed class Frame : IDisposable
{
    public required byte[] Data;
    public required Action<byte[]> Return;
    public int Width, Height, Offset, Stride, Index;
    public bool BottomUp;
    public double Duration;
    public void Dispose() { var data = Interlocked.Exchange(ref Data, null!); if (data != null) Return(data); }
}

sealed class Decoder : IDisposable
{
    public readonly Channel<Frame> Frames = Channel.CreateBounded<Frame>(new BoundedChannelOptions(1) { SingleReader = true, SingleWriter = true, FullMode = BoundedChannelFullMode.Wait });
    readonly ConcurrentBag<byte[]> buffers = new();
    byte[] Rent(int length) { while (buffers.TryTake(out var buffer)) if (buffer.Length == length) return buffer; return new byte[length]; }
    void Return(byte[] buffer) { if (!stop.IsCancellationRequested && buffers.Count < 3) buffers.Add(buffer); }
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
    public Decoder(string ffmpeg, string file, int startFrame = 0, double sourceFPS = 30)
    {
        FPS = sourceFPS;
        Durations = ReadTimings(file); imageDuration = Durations.Sum();
        if (Durations.Length > 0) { FPS = Durations.Length / imageDuration; Still = Durations.Length == 1; }
        _ = Task.Run(() => Run(ffmpeg, file, Math.Max(0, startFrame)));
    }
    async Task Run(string ffmpeg, string file, int startFrame)
    {
        string errors = "";
        try
        {
            var info = new ProcessStartInfo(ffmpeg) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
            foreach (var arg in new[] { "-hide_banner", "-loglevel", "info", "-nostdin", "-threads", "1", "-filter_threads", "1", "-stream_loop", "-1", "-i", file, "-an", "-vf", "scale=w='min(2048,iw)':h='min(2048,ih)':force_original_aspect_ratio=decrease:flags=lanczos", "-c:v", "bmp", "-threads", "1", "-pix_fmt", "bgra", "-fps_mode", "passthrough", "-f", "image2pipe", "pipe:1" }) info.ArgumentList.Add(arg);
            if (startFrame > 0) {
                // Output seeking is accurate for GIF/APNG variable frame timings. It skips
                // stale frames inside FFmpeg rather than presenting a catch-up burst.
                double seconds = Durations.Length > 0 ? Durations.Take(startFrame % Durations.Length).Sum() : startFrame / FPS;
                int output = info.ArgumentList.IndexOf("-an");
                info.ArgumentList.Insert(output, "-ss");
                info.ArgumentList.Insert(output + 1, seconds.ToString("R", System.Globalization.CultureInfo.InvariantCulture));
            }
            process = new Process { StartInfo = info };
            if (!process.Start()) throw new IOException("Could not start animation decoder.");
            var stderr = Task.Run(async () => {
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
                byte[] bytes = Rent(length);
                Frame? frame = null;
                try {
                    header.CopyTo(bytes, 0); await input.ReadExactlyAsync(bytes.AsMemory(14, length - 14), stop.Token);
                    int width = BinaryPrimitives.ReadInt32LittleEndian(bytes.AsSpan(18));
                    int height = BinaryPrimitives.ReadInt32LittleEndian(bytes.AsSpan(22));
                    int offset = BinaryPrimitives.ReadInt32LittleEndian(bytes.AsSpan(10));
                    int bits = BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(28));
                    if (width <= 0 || width > 2048 || height == 0 || Math.Abs(height) > 2048 || bits != 32 || offset < 54 || (long)offset + (long)width * 4 * Math.Abs(height) > length) throw new IOException("Unsupported decoded frame layout.");
                    frame = new Frame { Data = bytes, Return = Return, Width = width, Height = Math.Abs(height), BottomUp = height > 0, Offset = offset, Stride = width * 4, Index = index, Duration = Durations.Length > 0 ? Durations[index % Durations.Length] : 1 / FPS };
                    await Frames.Writer.WriteAsync(frame, stop.Token); frame = null; bytes = null!; index++; Decoded++;
                    if (Still) break;
                } finally { frame?.Dispose(); if (bytes != null && frame == null) Return(bytes); }
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception error) { if (!stop.IsCancellationRequested) Error = error.Message + " " + errors[^Math.Min(250, errors.Length)..]; }
        finally { Frames.Writer.TryComplete(); try { if (process != null && !process.HasExited) process.Kill(true); } catch { } }
    }
    public void Dispose()
    {
        stop.Cancel(); try { if (process != null && !process.HasExited) process.Kill(true); } catch { }
        while (Frames.Reader.TryRead(out var frame)) frame.Dispose();
        while (buffers.TryTake(out _)) { }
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
