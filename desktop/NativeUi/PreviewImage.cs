using System.Diagnostics;
using System.Net;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Media;
using Avalonia.Media.Imaging;
using Avalonia.Platform;
using SkiaSharp;

namespace DanceDeck.NativeUi;

internal sealed class PreviewImage : IDisposable
{
    internal const int Edge = 256;
    const int MaxAnimatedDecodeEdge = Edge * 2;
    const int MaxLocalPosterDecodeEdge = 1024;
    const int MaxRemoteBytes = 3 * 1024 * 1024;
    static readonly HttpClient Http = new(new SocketsHttpHandler {
        AutomaticDecompression = DecompressionMethods.All, AllowAutoRedirect = false, MaxConnectionsPerServer = 3,
        PooledConnectionIdleTimeout = TimeSpan.FromSeconds(30),
    }) { Timeout = TimeSpan.FromSeconds(12) };
    readonly SKCodec? decoder;
    readonly SKCodecFrameInfo[] frames;
    readonly WriteableBitmap bitmap;
    readonly SKImageInfo info;
    int index;
    long nextFrame;
    internal int Presented { get; private set; }
    internal bool Animated => frames.Length > 1;

    PreviewImage(SKCodec? decoder, SKCodecFrameInfo[] frames, WriteableBitmap bitmap)
    {
        this.decoder = decoder;
        this.frames = frames;
        this.bitmap = bitmap;
        info = new SKImageInfo(bitmap.PixelSize.Width, bitmap.PixelSize.Height, SKColorType.Bgra8888, SKAlphaType.Premul);
    }

    internal static async Task<PreviewImage?> OpenLocal(string path, CancellationToken cancel, bool animate = true)
    {
        return await Task.Run(() => Decode(SKCodec.Create(path), animate, localPoster: !animate), cancel);
    }

    internal static async Task<PreviewImage?> OpenRemote(string address, CancellationToken cancel, bool animate = false)
    {
        if (!Uri.TryCreate(address, UriKind.Absolute, out var uri) || !IsSteamImage(uri)) return null;
        for (int hop = 0; hop < 3; hop++) {
            using var response = await Http.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, cancel);
            if ((int)response.StatusCode is >= 300 and < 400 && response.Headers.Location is { } redirect) {
                uri = new Uri(uri, redirect);
                if (!IsSteamImage(uri)) return null;
                continue;
            }
            if (!response.IsSuccessStatusCode || response.Content.Headers.ContentLength > MaxRemoteBytes) return null;
            await using var input = await response.Content.ReadAsStreamAsync(cancel);
            using var bytes = new MemoryStream();
            byte[] buffer = new byte[16384];
            int count;
            while ((count = await input.ReadAsync(buffer, cancel)) > 0) {
                if (bytes.Length + count > MaxRemoteBytes) return null;
                bytes.Write(buffer, 0, count);
            }
            bytes.Position = 0;
            return await Task.Run(() => Decode(SKCodec.Create(bytes), animate), cancel);
        }
        return null;
    }

    static bool IsSteamImage(Uri uri) => uri.Scheme == Uri.UriSchemeHttps && uri.IsDefaultPort && string.IsNullOrEmpty(uri.UserInfo)
        && new[] { "steamusercontent.com", "steamuserimages-a.akamaihd.net", "steamstatic.com", "steamcdn-a.akamaihd.net" }
            .Any(domain => uri.Host == domain || uri.Host.EndsWith("." + domain, StringComparison.Ordinal));

    static PreviewImage? Decode(SKCodec? codec, bool animate, bool localPoster = false)
    {
        if (codec == null) return null;
        try {
            var src = codec.Info;
            if (src.Width <= 0 || src.Height <= 0 || (long)src.Width * src.Height > 4096L * 4096) return null;
            double ratio = Math.Min(1, Edge / (double)Math.Max(src.Width, src.Height));
            var size = new PixelSize(Math.Max(1, (int)Math.Round(src.Width * ratio)), Math.Max(1, (int)Math.Round(src.Height * ratio)));
            var scaled = codec.GetScaledDimensions((float)ratio);
            // Let the prepared poster path handle sources that would need a large scratch bitmap.
            if (localPoster && Math.Max(scaled.Width, scaled.Height) > MaxLocalPosterDecodeEdge) return null;
            // Some animated codecs only decode at source size. Keep a still when
            // that would allocate a full-size frame for a small library thumbnail.
            if (animate && Math.Max(scaled.Width, scaled.Height) <= MaxAnimatedDecodeEdge && codec.FrameCount > 1) {
                var frames = codec.FrameInfo;
                var bitmap = NewBitmap(new PixelSize(scaled.Width, scaled.Height));
                var preview = new PreviewImage(codec, frames, bitmap);
                if (preview.Draw(0)) { codec = null; return preview; }
                bitmap.Dispose();
            }
            var sourceInfo = new SKImageInfo(scaled.Width, scaled.Height, SKColorType.Bgra8888, SKAlphaType.Premul);
            if (sourceInfo.Width <= 0 || sourceInfo.Height <= 0 || (long)sourceInfo.Width * sourceInfo.Height > 4096L * 4096) return null;
            if (scaled.Width == size.Width && scaled.Height == size.Height) {
                var direct = NewBitmap(size);
                bool decoded;
                using (var target = direct.Lock())
                    decoded = codec.GetPixels(sourceInfo, target.Address, target.RowBytes, new SKCodecOptions(0)) == SKCodecResult.Success;
                if (decoded) return new PreviewImage(null, [], direct);
                direct.Dispose();
                return null;
            }
            using var source = new SKBitmap(sourceInfo);
            if (codec.GetPixels(sourceInfo, source.GetPixels(), source.RowBytes, new SKCodecOptions(0)) != SKCodecResult.Success) return null;
            var still = NewBitmap(size);
            using (var target = still.Lock()) {
                var targetInfo = new SKImageInfo(size.Width, size.Height, SKColorType.Bgra8888, SKAlphaType.Premul);
                using var surface = SKSurface.Create(targetInfo, target.Address, target.RowBytes);
                using var paint = new SKPaint { FilterQuality = SKFilterQuality.Medium, BlendMode = SKBlendMode.Src };
                surface.Canvas.DrawBitmap(source, SKRect.Create(size.Width, size.Height), paint);
                surface.Canvas.Flush();
            }
            return new PreviewImage(null, [], still);
        } finally { codec?.Dispose(); }
    }

    static WriteableBitmap NewBitmap(PixelSize size) => new(size, new Vector(96, 96), PixelFormat.Bgra8888, AlphaFormat.Premul);

    bool Draw(int frame)
    {
        using var buffer = bitmap.Lock();
        int prior = frame > 0 && frames[frame].RequiredFrame == index ? index : -1;
        if (decoder!.GetPixels(info, buffer.Address, buffer.RowBytes, new SKCodecOptions(frame, prior)) != SKCodecResult.Success) return false;
        index = frame;
        Presented++;
        return true;
    }

    internal void Attach(Image image)
    {
        image.Source = bitmap;
        if (Animated) Schedule(Stopwatch.GetTimestamp());
    }

    internal unsafe (Color Light, Color Dark, double Scale)? Colors()
    {
        using var buffer = bitmap.Lock();
        double ratio = Math.Min(1, 32d / Math.Max(info.Width, info.Height));
        int width = Math.Max(1, (int)Math.Round(info.Width * ratio));
        int height = Math.Max(1, (int)Math.Round(info.Height * ratio));
        using var source = new SKPixmap(info, buffer.Address, buffer.RowBytes);
        using var pixels = new SKBitmap(new SKImageInfo(width, height, SKColorType.Bgra8888, SKAlphaType.Unpremul));
        using var sample = pixels.PeekPixels();
        if (!source.ScalePixels(sample, SKFilterQuality.Low)) return null;
        var buckets = new Dictionary<int, (int Red, int Green, int Blue, int Weight)>();
        double extent = 0;
        for (int y = 0; y < height; y++) {
            byte* row = (byte*)pixels.GetPixels() + y * pixels.RowBytes;
            for (int x = 0; x < width; x++) {
                byte* pixel = row + x * 4;
                int alpha = pixel[3];
                if (alpha >= 32) extent = Math.Max(extent, Math.Max(
                    (Math.Abs(2 * x + 1d - width) + 1) / width,
                    (Math.Abs(2 * y + 1d - height) + 1) / height));
                if (alpha < 128) continue;
                int r = pixel[2], g = pixel[1], b = pixel[0];
                int bucket = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
                var old = buckets.GetValueOrDefault(bucket);
                buckets[bucket] = (old.Red + r * alpha, old.Green + g * alpha, old.Blue + b * alpha, old.Weight + alpha);
            }
        }
        if (buckets.Count == 0) return null;
        var colors = buckets.Values.OrderByDescending(bucket => bucket.Weight)
            .Select(bucket => (R: (double)bucket.Red / bucket.Weight, G: (double)bucket.Green / bucket.Weight,
                B: (double)bucket.Blue / bucket.Weight, bucket.Weight)).ToArray();
        var primary = colors.FirstOrDefault(color => color.Weight >= colors[0].Weight * .25
            && Math.Max(color.R, Math.Max(color.G, color.B)) - Math.Min(color.R, Math.Min(color.G, color.B)) >= 36, colors[0]);
        var secondary = colors.FirstOrDefault(color =>
            Math.Pow(color.R - primary.R, 2) + Math.Pow(color.G - primary.G, 2) + Math.Pow(color.B - primary.B, 2) >= 60 * 60);
        double average = (primary.R + primary.G + primary.B) / 3;
        double fallback = Math.Max(primary.R, Math.Max(primary.G, primary.B)) < 100 ? 180 : 0;
        if (secondary.Weight == 0) secondary = (fallback, fallback, fallback, 0);
        Color Shade(double neutral, double amount) {
            byte Channel(double value, double other) {
                double accent = Math.Clamp(value + (value - average) * .22, 0, 255) * .92 + other * .08;
                return (byte)Math.Round(accent * (1 - amount) + neutral * amount);
            }
            return Color.FromRgb(Channel(primary.R, secondary.R), Channel(primary.G, secondary.G), Channel(primary.B, secondary.B));
        }
        return (Shade(255, .26), Shade(0, .19), extent > 0 ? Math.Clamp(.85 / extent, 1, 1.4) : 1);
    }

    void Schedule(long now) => nextFrame = now + Stopwatch.Frequency * Math.Max(40, frames[index].Duration) / 1000;

    internal void Advance(Image image, long now)
    {
        if (!Animated || now < nextFrame) return;
        int frame = (index + 1) % frames.Length;
        if (Draw(frame)) image.InvalidateVisual();
        Schedule(now);
    }

    public void Dispose() { decoder?.Dispose(); bitmap.Dispose(); }
}
