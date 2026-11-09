using System.Text.Json;

// Keep these envelopes identical to beat-motion.js (browser previews).
sealed class BeatMotion
{
    public bool Enabled, Active;
    public double Drive = 1, Bpm, Epoch, Intensity, Offset, UpdatedAt, CurveChangedAt, CurveTransitionMs = 500;
    public string Curve = "hero";
    public string ActiveCurve = "hero", PreviousCurve = "hero";
    public static BeatMotion Read(JsonElement j, double wallTime) => new() {
        Enabled = Host.Bool(j, "enabled"), Active = Host.Bool(j, "rhythmActive"),
        Drive = Math.Clamp(Host.Num(j, "drive", 1), .9, 2), Bpm = Host.Num(j, "bpm"),
        Epoch = Host.Num(j, "epoch", wallTime), UpdatedAt = Host.Num(j, "updatedAt"),
        Intensity = Math.Clamp(Host.Num(j, "intensity"), 0, 1), Offset = Math.Clamp(Host.Num(j, "offset"), -250, 250),
        Curve = j.TryGetProperty("curve", out var curve) ? curve.GetString() ?? "hero" : "hero",
        ActiveCurve = j.TryGetProperty("activeCurve", out var active) ? active.GetString() ?? "hero" : "hero",
        PreviousCurve = j.TryGetProperty("previousCurve", out var previous) ? previous.GetString() ?? "hero" : "hero",
        CurveChangedAt = Host.Num(j, "curveChangedAt"), CurveTransitionMs = Math.Clamp(Host.Num(j, "curveTransitionMs", 500), 100, 2000),
    };
    public static double Shape(double phase, string curve) {
        double p = (phase % 1 + 1) % 1;
        if (curve == "jump") return p < .18 ? 3.4 : 97.0 / 205;
        double wave = (1 + Math.Cos(2 * Math.PI * p)) / 2;
        return curve == "bullet" ? .2 + 2.56 * Math.Pow(wave, 3) : .35 + 1.3 * wave;
    }
    public double Rate(double wallTime) {
        if (!Enabled) return 1;
        if (UpdatedAt > 0 && wallTime - UpdatedAt > 750) return 1;
        if (!Active || Bpm < 65 || Bpm > 180) return Drive;
        double phase = (wallTime + Offset - Epoch) * Bpm / 60000;
        double shape = Shape(phase, Curve);
        if (Curve == "auto") {
            double blend = Math.Clamp((wallTime - CurveChangedAt) / CurveTransitionMs, 0, 1);
            shape = Shape(phase, PreviousCurve) * (1 - blend) + Shape(phase, ActiveCurve) * blend;
        }
        return Math.Clamp(Drive * (1 + Intensity * (shape - 1)), .15, 3.5);
    }
    public static void SelfTest() {
        void Require(bool ok) { if (!ok) throw new Exception("Beat motion regression."); }
        foreach (string curve in new[] { "hero", "bullet", "jump" }) {
            var beat = new BeatMotion { Enabled = true, Active = true, Bpm = 120, Epoch = 1000, UpdatedAt = 1000, Intensity = 1, Drive = 1, Curve = curve };
            double sum = 0;
            for (int i = 0; i < 10000; i++) sum += beat.Rate(1000 + i * .05);
            Require(Math.Abs(sum / 10000 - 1) < .001);
            Require(beat.Rate(1000) > beat.Rate(1250) + 1);
            Require(Math.Abs(beat.Rate(1000) - beat.Rate(1500)) < 1e-9);
            beat.Offset = 125; Require(Math.Abs(beat.Rate(1125) - beat.Drive * (1 + (Shape(.5, curve) - 1))) < 1e-9);
            beat.Intensity = 0; Require(beat.Rate(1250) == 1);
            Require(beat.Rate(1800) == 1);
            beat.Enabled = false; Require(beat.Rate(1250) == 1);
        }
        var auto = new BeatMotion { Enabled = true, Active = true, Bpm = 120, Epoch = 1000, Curve = "auto", ActiveCurve = "bullet", PreviousCurve = "hero", CurveChangedAt = 1000, CurveTransitionMs = 500, Intensity = 1 };
        Require(Math.Abs(auto.Rate(1000) - Shape(0, "hero")) < 1e-9);
        Require(Math.Abs(auto.Rate(1250) - (Shape(.5, "hero") + Shape(.5, "bullet")) / 2) < 1e-9);
        Require(Math.Abs(auto.Rate(1500) - Shape(0, "bullet")) < 1e-9);
        Console.WriteLine("Beat envelopes, automatic transitions, average tempo, offset, intensity, stale audio and disable passed.");
    }
}
