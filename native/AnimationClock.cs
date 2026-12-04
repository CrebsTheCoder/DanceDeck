// Integrate rate over monotonic elapsed time. Rate changes preserve phase,
// and a slow decoder never permanently discards elapsed time.
sealed class AnimationClock
{
    public double Position { get; private set; }
    public double Rate { get; private set; } = 1;
    double last;
    bool started;
    public void Advance(double now)
    {
        if (started) Position += Math.Max(0, now - last) * Rate;
        last = now; started = true;
    }
    public void SetRate(double rate, double now) { Advance(now); Rate = rate > 0 ? rate : 1; }
    public void Reset(double now, double position = 0) { last = now; Position = position; started = true; }
    public static double SkipLoops(double cursor, double position, double loop)
        => loop > 0 && position - cursor >= loop ? cursor + Math.Floor((position - cursor) / loop) * loop : cursor;
    public static void SelfTest()
    {
        void Require(bool ok) { if (!ok) throw new Exception("Animation clock regression."); }
        var a = new AnimationClock(); a.Reset(10); a.SetRate(.8, 10); a.Advance(12);
        Require(Math.Abs(a.Position - 1.6) < 1e-9); // A two-second stall is retained.
        a.SetRate(1.6, 12); Require(Math.Abs(a.Position - 1.6) < 1e-9);
        a.Advance(13); Require(Math.Abs(a.Position - 3.2) < 1e-9);
        a.SetRate(1.0 / 120, 13); a.Advance(14);
        Require(Math.Abs(a.Position - (3.2 + 1.0 / 120)) < 1e-9);
        var b = new AnimationClock(); b.Reset(11); b.SetRate(.8, 11); b.Advance(13);
        Require(Math.Abs(b.Position - 1.6) < 1e-9 && a.Position != b.Position);
        var group = new AnimationClock(); group.Reset(10); group.SetRate(60 * .8, 10); group.Advance(12);
        Require(Math.Abs(group.Position - 96) < 1e-9);
        group.SetRate(60 * 1.2, 12); Require(Math.Abs(group.Position - 96) < 1e-9);
        group.Advance(13); Require(Math.Abs(group.Position - 168) < 1e-9);
        Require(SkipLoops(1, 34, 10) == 31);
        Console.WriteLine("Independent clocks, shared transport, rate continuity and delayed decoding passed.");
    }
}
