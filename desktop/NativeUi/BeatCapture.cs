using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using NAudio.CoreAudioApi;
using NAudio.Wave;

namespace DanceDeck.NativeUi;

[SupportedOSPlatform("windows")]
internal sealed class BeatCapture : IDisposable
{
    const int CaptureBufferMs = 20;
    readonly WasapiRecorder recorder;
    readonly BeatAnalyzer analysis;
    internal event EventHandler<StoppedEventArgs>? RecordingStopped;

    internal BeatCapture(Action<double, bool, BeatEnvelope[]> report)
    {
        var builder = new WasapiRecorderBuilder().WithLoopbackCapture().WithBufferLength(CaptureBufferMs);
        if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 15063)) builder.WithEventSync();
        else builder.WithPollingSync();
        recorder = builder.Build();
        try {
            var format = recorder.WaveFormat is WaveFormatExtensible extended ? extended.ToStandardWaveFormat() : recorder.WaveFormat;
            if (format.BitsPerSample != 32 || format.Encoding != WaveFormatEncoding.IeeeFloat)
                throw new NotSupportedException("The output device does not supply float audio.");
            analysis = new BeatAnalyzer(format.SampleRate, format.Channels);
            recorder.DataAvailable += (data, flags, _, qpc) => {
                if (data.Length == 0) return;
                double at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                if (qpc > 0 && (flags & AudioClientBufferFlags.TimestampError) == 0) {
                    double now = Stopwatch.GetTimestamp() * (1000d / Stopwatch.Frequency);
                    at += qpc / 10_000d - now + 1000d * (data.Length / format.BlockAlign) / format.SampleRate;
                }
                var frames = analysis.Push(data, at, out bool reset, (flags & AudioClientBufferFlags.DataDiscontinuity) != 0);
                if (frames.Length > 0) report(at - analysis.RemainderMs, reset, frames);
            };
            recorder.RecordingStopped += (_, e) => RecordingStopped?.Invoke(this, e);
        } catch {
            recorder.Dispose();
            throw;
        }
    }

    internal void StartRecording() => recorder.StartRecording();

    public void Dispose()
    {
        try { recorder.Dispose(); }
        finally { analysis.Dispose(); }
    }
}

[StructLayout(LayoutKind.Sequential)]
internal readonly record struct BeatEnvelope(double Time, double Rms, double Bpm, double Epoch, double Drive, double Onset,
    double CurveChangedAt, double CurveTransitionMs, uint Flags, uint ActiveCurve, uint PreviousCurve);

internal sealed class BeatAnalyzer(int rate, int channels) : IDisposable
{
    nint handle;
    double lastPacketAt;
    bool resetPending;
    BeatEnvelope[] output = [];
    readonly int hop = (rate + 99) / 100;
    int remainder;
    internal double RemainderMs => 1000d * remainder / rate;

    internal unsafe BeatEnvelope[] Push(ReadOnlySpan<byte> pcm, double packetAt, out bool reset, bool discontinuity = false)
    {
        var samples = MemoryMarshal.Cast<byte, float>(pcm);
        int frames = samples.Length / channels;
        if (handle == 0 || discontinuity || packetAt - lastPacketAt > 250 + 1000d * frames / rate) {
            Dispose();
            handle = beat_create((uint)rate, (uint)channels);
            if (handle == 0) throw new NotSupportedException("Unsupported audio sample rate or channel count.");
            resetPending = true;
            remainder = 0;
        }
        lastPacketAt = packetAt;
        int capacity = frames / hop + 1;
        if (output.Length < capacity) output = new BeatEnvelope[capacity];
        int count;
        fixed (float* input = samples)
        fixed (BeatEnvelope* result = output)
            count = (int)beat_push(handle, input, (nuint)samples.Length, result, (nuint)output.Length);
        remainder = (remainder + frames) % hop;
        reset = resetPending;
        if (count == 0) return [];
        resetPending = false;
        return output[..count];
    }

    public void Dispose()
    {
        if (handle == 0) return;
        beat_destroy(handle);
        handle = 0;
    }

    [DllImport("beat-analysis.dll", CallingConvention = CallingConvention.Cdecl)]
    static extern nint beat_create(uint rate, uint channels);
    [DllImport("beat-analysis.dll", CallingConvention = CallingConvention.Cdecl)]
    static extern void beat_destroy(nint analyzer);
    [DllImport("beat-analysis.dll", CallingConvention = CallingConvention.Cdecl)]
    static extern unsafe nuint beat_push(nint analyzer, float* input, nuint sampleCount, BeatEnvelope* output, nuint capacity);
}
