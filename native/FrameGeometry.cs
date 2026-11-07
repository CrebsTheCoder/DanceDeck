readonly record struct PixelBounds(int Left, int Top, int Right, int Bottom)
{
    public bool HasArea => Right > Left && Bottom > Top;
}

static class FrameGeometry
{
    public static bool Opaque(Frame frame, int x, int y)
    {
        if (x < 0 || y < 0 || x >= frame.Width || y >= frame.Height) return false;
        int row = frame.BottomUp ? frame.Height - y - 1 : y;
        return frame.Data[frame.Offset + row * frame.Stride + x * 4 + 3] > 16;
    }
    public static PixelBounds Measure(Frame frame)
    {
        int left = frame.Width, top = frame.Height, right = 0, bottom = 0;
        for (int y = 0; y < frame.Height; y++) {
            int row = frame.BottomUp ? frame.Height - y - 1 : y;
            int offset = frame.Offset + row * frame.Stride + 3;
            for (int x = 0; x < frame.Width; x++, offset += 4) {
                if (frame.Data[offset] <= 16) continue;
                left = Math.Min(left, x); right = Math.Max(right, x + 1);
                top = Math.Min(top, y); bottom = y + 1;
            }
        }
        return right > left ? new(left, top, right, bottom) : default;
    }
    public static Sdl.Rect Project(PixelBounds bounds, Sdl.Rect destination, int width, int height, bool flipX, bool flipY)
    {
        if (!bounds.HasArea) return default;
        int left = flipX ? width - bounds.Right : bounds.Left;
        int top = flipY ? height - bounds.Bottom : bounds.Top;
        return new Sdl.Rect {
            x = destination.x + destination.w * left / width,
            y = destination.y + destination.h * top / height,
            w = destination.w * (bounds.Right - bounds.Left) / width,
            h = destination.h * (bounds.Bottom - bounds.Top) / height
        };
    }
    public static void SelfTest()
    {
        void Require(bool value) { if (!value) throw new Exception("Alpha geometry regression."); }
        foreach (bool bottomUp in new[] { false, true }) {
            using var frame = new Frame { Data = new FrameBuffer(8 * 6 * 4), Return = buffer => buffer.Release(), Width = 8, Height = 6, Stride = 32, BottomUp = bottomUp };
            void Pixel(int x, int y, byte alpha) { int row = bottomUp ? 5 - y : y; frame.Data[row * 32 + x * 4 + 3] = alpha; }
            Require(!Measure(frame).HasArea);
            Pixel(2, 1, 255); Pixel(5, 4, 255); Pixel(0, 0, 16);
            var bounds = Measure(frame);
            Require(bounds == new PixelBounds(2, 1, 6, 5));
            Require(!Opaque(frame, 0, 0) && Opaque(frame, 2, 1) && !Opaque(frame, 3, 2));
            Require(!Opaque(frame, -1, 0) && !Opaque(frame, 8, 0));
            var rectangle = Project(bounds, new Sdl.Rect { x = 10, y = 20, w = 800, h = 600 }, 8, 6, false, false);
            Require(rectangle.x == 210 && rectangle.y == 120 && rectangle.w == 400 && rectangle.h == 400);
            Pixel(5, 4, 0); bounds = Measure(frame);
            rectangle = Project(bounds, new Sdl.Rect { w = 800, h = 600 }, 8, 6, true, true);
            Require(rectangle.x == 500 && rectangle.y == 400 && rectangle.w == 100 && rectangle.h == 100);
        }
        Console.WriteLine("Alpha bounds, transparent holes, orientation, scale and flips passed.");
    }
}
