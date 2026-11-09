using System.Runtime.InteropServices;

readonly record struct AlignmentRect(double X, double Y, double Width, double Height)
{
    public double Right => X + Width;
    public double Bottom => Y + Height;
    public double CenterX => X + Width / 2;
    public double CenterY => Y + Height / 2;
}
readonly record struct AlignmentSnap(double DX, double DY, double? GuideX, double? GuideY, AlignmentRect? TargetX, AlignmentRect? TargetY);

static class Alignment
{
    public static AlignmentSnap Snap(AlignmentRect source, IEnumerable<AlignmentRect> targets, double threshold)
    {
        double dx = 0, dy = 0, bestX = threshold + .001, bestY = threshold + .001;
        double? gx = null, gy = null; AlignmentRect? tx = null, ty = null;
        foreach (var target in targets) {
            foreach (double anchor in new[] { source.X, source.CenterX, source.Right })
                foreach (double edge in new[] { target.X, target.CenterX, target.Right }) {
                    double delta = edge - anchor;
                    if (Math.Abs(delta) < bestX) { bestX = Math.Abs(delta); dx = delta; gx = edge; tx = target; }
                }
            foreach (double anchor in new[] { source.Y, source.CenterY, source.Bottom })
                foreach (double edge in new[] { target.Y, target.CenterY, target.Bottom }) {
                    double delta = edge - anchor;
                    if (Math.Abs(delta) < bestY) { bestY = Math.Abs(delta); dy = delta; gy = edge; ty = target; }
                }
        }
        return new(dx, dy, gx, gy, tx, ty);
    }
    public static void SelfTest()
    {
        void Require(bool value) { if (!value) throw new Exception("Alignment regression."); }
        var target = new AlignmentRect(-400, 120, 150, 200);
        var source = new AlignmentRect(-155, 116, 100, 200);
        var snap = Snap(source, new[] { target }, 10);
        Require(snap.DX == 0 && snap.GuideX == null && snap.DY == 4);
        snap = Snap(new(-247, 127, 60, 200), new[] { target }, 10);
        Require(snap.DX == -3 && snap.DY == -7 && snap.GuideX == -250);
        snap = Snap(new(900, 900, 50, 50), new[] { target }, 10);
        Require(snap.GuideX == null && snap.GuideY == null);
        snap = Snap(new(0, 0, 100, 100), new[] { new AlignmentRect(108, 109, 100, 100), new AlignmentRect(106, 104, 100, 100) }, 10);
        Require(snap.DX == 6 && snap.DY == 4);
        Console.WriteLine("Alignment edges, centers, nearest targets, threshold and negative coordinates passed.");
    }
}

// Two thin, click-through layered windows: no full-screen canvas or idle allocations.
sealed class AlignmentGuides : IDisposable
{
    nint vertical, horizontal;
    public void Show(AlignmentRect source, AlignmentSnap snap)
    {
        if (snap.GuideX is double x && snap.TargetX is AlignmentRect tx)
            Line(ref vertical, (int)Math.Round(x), (int)Math.Floor(Math.Min(source.Y, tx.Y)) - 8, 2, (int)Math.Ceiling(Math.Max(source.Bottom, tx.Bottom) - Math.Min(source.Y, tx.Y)) + 16);
        else Close(ref vertical);
        if (snap.GuideY is double y && snap.TargetY is AlignmentRect ty)
            Line(ref horizontal, (int)Math.Floor(Math.Min(source.X, ty.X)) - 8, (int)Math.Round(y), (int)Math.Ceiling(Math.Max(source.Right, ty.Right) - Math.Min(source.X, ty.X)) + 16, 2);
        else Close(ref horizontal);
    }
    static unsafe void Line(ref nint hwnd, int x, int y, int width, int height)
    {
        width = Math.Clamp(width, 1, 16384); height = Math.Clamp(height, 1, 16384);
        if (hwnd == 0) hwnd = Win.CreateWindowExW(0x080800A0, "STATIC", "Dance Deck alignment guide", 0x80000000, x, y, width, height, 0, 0, 0, 0);
        if (hwnd == 0) return;
        nint dc = Win.CreateCompatibleDC(0), bitmap = 0, previous = 0;
        try {
            var info = new Win.BitmapInfo { size = 40, width = width, height = -height, planes = 1, bits = 32 };
            bitmap = Win.CreateDIBSection(dc, ref info, 0, out var data, 0, 0);
            if (bitmap == 0 || data == 0) return;
            previous = Win.SelectObject(dc, bitmap);
            new Span<uint>((void*)data, width * height).Fill(0xFFEF58EB);
            var position = new Win.Point { x = x, y = y }; var size = new Win.Size { width = width, height = height };
            var origin = new Win.Point(); var blend = new Win.Blend { opacity = 255, alpha = 1 };
            Win.UpdateLayeredWindow(hwnd, 0, ref position, ref size, dc, ref origin, 0, ref blend, 2);
            Win.SetWindowPos(hwnd, Win.Topmost, x, y, width, height, 0x50);
            Host.RaiseProtected();
        } finally {
            if (previous != 0) Win.SelectObject(dc, previous);
            if (bitmap != 0) Win.DeleteObject(bitmap);
            if (dc != 0) Win.DeleteDC(dc);
        }
    }
    static void Close(ref nint hwnd) { if (hwnd != 0) Win.DestroyWindow(hwnd); hwnd = 0; }
    public void Dispose() { Close(ref vertical); Close(ref horizontal); }
}
