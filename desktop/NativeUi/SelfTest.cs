using System.Text.Json;
using System.Diagnostics;
using System.Globalization;
using Avalonia;
using Avalonia.Automation;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Media.Imaging;
using Avalonia.VisualTree;

namespace DanceDeck.NativeUi;

internal sealed partial class DesktopHost
{
    async Task SelfTest()
    {
        if (args.Contains("--visual-test")) { await VisualTest(); return; }
        string report = Path.Combine(Environment.GetEnvironmentVariable("DANCEDECK_DATA") ?? Root, "self-test.json");
        bool benchmark = args.Contains("--benchmark");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(benchmark ? 180 : 85));
        async Task WaitFor(Func<bool> condition, string error)
        {
            while (!condition()) {
                try { await Task.Delay(80, timeout.Token); }
                catch (OperationCanceledException) { throw new TimeoutException(error); }
            }
        }

        async Task Sample(string phase, object value)
        {
            if (!benchmark) return;
            string signal = Path.Combine(Path.GetDirectoryName(report)!, phase);
            File.WriteAllText(signal + ".json", JsonSerializer.Serialize(value));
            await WaitFor(() => File.Exists(signal + ".sampled"), "The benchmark did not record " + phase);
        }

        static void CheckIconCenter(Button button)
        {
            if (button.Content is not Control icon ||
                icon.TranslatePoint(new Point(icon.Bounds.Width / 2, icon.Bounds.Height / 2), button) is not { } center ||
                Math.Abs(center.X - button.Bounds.Width / 2) > 1 ||
                Math.Abs(center.Y - button.Bounds.Height / 2) > 1)
                throw new InvalidOperationException($"{AutomationProperties.GetName(button)} icon is off-center.");
        }

        try {
            await WaitFor(() => Library?.Ready == true, "The native library did not start.");
            var window = Library!;
            window.Width = 1260; window.Height = 835;
            var previews = Stopwatch.StartNew();
            ShowLibrary();
            await WaitFor(() => window.TestGrid.LoadedCards >= 6, "Library thumbnails did not appear.");
            long firstSixThumbnailsMs = previews.ElapsedMilliseconds;
            await WaitFor(() => window.TestGrid.AnimatingCards == 18, $"Expected 18 moving library previews, got {window.TestGrid.AnimatingCards}.");
            long allAnimationsMs = previews.ElapsedMilliseconds;
            int local = window.TestGrid.AnimatingCards;
            if (!benchmark && window.Content is Control appearance) {
                var more = appearance.GetVisualDescendants().OfType<Button>()
                    .First(button => AutomationProperties.GetName(button) == "Animation options");
                CheckIconCenter(more);
                using var image = new RenderTargetBitmap(PixelSize.FromSize(appearance.Bounds.Size, 1));
                image.Render(appearance);
                image.Save(Path.Combine(Path.GetDirectoryName(report)!, "library.png"));
            }
            await Sample("library", new { cards = window.TestGrid.ActiveCards, moving = local });
            await window.SetTab("workshop");
            await WaitFor(() => window.TestGrid.LoadedCards >= (benchmark ? 18 : 12), "Workshop thumbnails were not displayed.");
            int workshop = window.TestGrid.LoadedCards;
            if (window.TestGrid.PlayingCards is 0 or > 8 || window.TestGrid.ActiveCards > 24)
                throw new InvalidOperationException("Workshop previews must animate within the eight-thumbnail visible budget.");
            await Sample("workshop", new { cards = workshop, moving = window.TestGrid.PlayingCards });
            if (benchmark) {
                if (args.Contains("--profile-stage")) {
                    var item = (await Call(window, "library")).Items().First();
                    await Call(window, "spawn", item.Text("id"));
                    await Sample("stage", new { characters = 1, cards = window.TestGrid.ActiveCards });
                }
                File.WriteAllText(report, JsonSerializer.Serialize(new { ok = true, local, workshop }));
                return;
            }
            window.TestGrid.View.Offset = new Vector(0, 1400);
            await Task.Delay(300);
            if (window.TestGrid.ActiveCards > 24) throw new InvalidOperationException("Workshop kept card controls after scrolling.");
            await window.SetTab("tools");
            if (window.TestGrid.ActiveCards != 0) throw new InvalidOperationException("Thumbnails survived leaving Workshop.");
            var tools = await Call(window, "media-tool", "status");
            if (tools.Value("modelReady").ValueKind != JsonValueKind.Object) throw new InvalidOperationException("The media tools backend did not respond.");
            await window.SetTab("local");
            var first = (await Call(window, "library")).Items().First();
            string id = first.Text("id");
            await Call(window, "spawn", id);
            await Call(window, "spawn", id);
            await Call(window, "library-configure", id);
            await WaitFor(() => windows.Values.OfType<CharacterWindow>().Any(item => item.ControlsLoaded), "Character controls did not load.");
            var character = windows.Values.OfType<CharacterWindow>().Single();
            CheckIconCenter(character.GetVisualDescendants().OfType<Button>()
                .Single(button => AutomationProperties.GetName(button) == "Close controls"));
            string peer = character.State.Value("alignmentTargets").Items().Single().Text("id");
            await character.Change("align", new { target = peer, mode = "height" });
            var scale = character.GetVisualDescendants().OfType<TextBox>()
                .Single(box => AutomationProperties.GetName(box) == "SCALE");
            character.Activate();
            await WaitFor(() => scale.IsFocused || (scale.Focus() && scale.IsFocused), "Scale could not receive keyboard focus.");
            if (!ReferenceEquals(scale.SelectionBrush, DeckDesign.TextSelection))
                throw new InvalidOperationException("Scale could not be edited with the native selection style.");
            scale.Text = (180d / character.State.Number("originalSize") * 100).ToString("0.##", CultureInfo.InvariantCulture);
            scale.SelectAll();
            if (character.Content is Control controls) {
                using var image = new RenderTargetBitmap(PixelSize.FromSize(controls.Bounds.Size, 1));
                image.Render(controls);
                image.Save(Path.Combine(Path.GetDirectoryName(report)!, "focused-scale.png"));
            }
            var blank = (Control)character.Content!;
            using (var pointer = new Pointer(1, PointerType.Mouse, true))
                blank.RaiseEvent(new PointerPressedEventArgs(blank, pointer, character, default, 0, new PointerPointProperties(), KeyModifiers.None));
            await WaitFor(() => character.State.Int("size") == 180, "Clicking outside the scale field did not apply the edit.");
            await character.Change("snap", false);
            await character.Change("opacity", .7);
            await character.Change("fps", 24);
            await character.Change("flipX", true);
            await character.Change("flipY", true);
            await character.Change("sync", true);
            await character.Change("lock", true);
            await character.Change("lock", false);
            if (character.State.Number("opacity") != .7 || character.State.Int("size") != 180 || !character.State.Flag("synced")
                || !character.State.Flag("flipX") || !character.State.Flag("flipY") || character.State.Flag("locked"))
                throw new InvalidOperationException("Character controls did not update the stage.");
            await WaitFor(() => scale.IsFocused || (scale.Focus() && scale.IsFocused), "Scale could not receive focus again.");
            scale.Text = (184d / character.State.Number("originalSize") * 100).ToString("0.##", CultureInfo.InvariantCulture);
            await character.CloseAfterEdit();
            if (character.State.Int("size") != 184) throw new InvalidOperationException("Dismissing Character Controls discarded the pending edit.");
            var prompt = window.Prompt("Rename character", "Enter a new name.", "Save", first.Text("name"));
            try {
                await WaitFor(() => lifetime.Windows.Any(dialog => dialog.Title == "Rename character"), "Rename dialog did not open.");
                await Task.Delay(1150, timeout.Token);
                var dialog = lifetime.Windows.Single(item => item.Title == "Rename character");
                var name = dialog.GetVisualDescendants().OfType<TextBox>().Single();
                if (Platform.IsTopmost(window) || Platform.IsTopmost(dialog) || !ReferenceEquals(name.SelectionBrush, DeckDesign.TextSelection))
                    throw new InvalidOperationException("The rename dialog raised the library or used the wrong selection style.");
            } finally {
                lifetime.Windows.FirstOrDefault(dialog => dialog.Title == "Rename character")?.Close();
                await prompt;
            }
            var updates = window.OpenUpdateDialog();
            updates.Paint(JsonSerializer.SerializeToElement(new { available = false, currentVersion = "1.1.1", tag = "1.1.1" }));
            if (updates.Release.IsVisible || !updates.Status.Text!.Contains("up to date"))
                throw new InvalidOperationException("Update dialog did not report the installed version.");
            updates.Paint(JsonSerializer.SerializeToElement(new { available = true, currentVersion = "1.1.1", tag = "1.2.0" }));
            window.UpdateLayout();
            var updatePanel = window.GetVisualDescendants().OfType<Border>().Single(border => border.Name == "UpdateDialog");
            if (!updates.Release.IsVisible || updates.ReleaseTag != "1.2.0" || Platform.IsTopmost(window))
                throw new InvalidOperationException("Update dialog did not show the release in the library.");
            if (window.Content is Control updateAppearance) {
                using var image = new RenderTargetBitmap(PixelSize.FromSize(updateAppearance.Bounds.Size, 1));
                image.Render(updateAppearance);
                image.Save(Path.Combine(Path.GetDirectoryName(report)!, "update-dialog.png"));
            }
            updatePanel.RaiseEvent(new KeyEventArgs { RoutedEvent = InputElement.KeyDownEvent, Key = Key.Escape });
            window.Status("Test notification");
            var toast = window.GetVisualDescendants().OfType<Border>().Single(border => border.Name == "LibraryNotice");
            if (!toast.IsVisible || toast.HorizontalAlignment != Avalonia.Layout.HorizontalAlignment.Right
                || toast.VerticalAlignment != Avalonia.Layout.VerticalAlignment.Bottom || Platform.IsTopmost(window))
                throw new InvalidOperationException("Notification did not remain inside the lower-right of the library.");
            window.UpdateLayout();
            CheckIconCenter(toast.GetVisualDescendants().OfType<Button>().Single());
            window.Status("");
            window.WindowState = WindowState.Minimized;
            await WaitFor(() => window.TestGrid.ActiveCards == 0, "Minimizing did not release previews.");
            ShowLibrary();
            await WaitFor(() => window.TestGrid.AnimatingCards == 18, "Restoring did not restart visible previews.");
            File.WriteAllText(report, JsonSerializer.Serialize(new { ok = true, local, workshop, stage = true, minimized = true, restored = true, firstSixThumbnailsMs, allAnimationsMs }));
        } catch (Exception error) { File.WriteAllText(report, JsonSerializer.Serialize(new { ok = false, error = error.ToString() })); }
        finally { await Quit(); }
    }

    async Task VisualTest()
    {
        string data = Environment.GetEnvironmentVariable("DANCEDECK_DATA") ?? Root;
        string report = Path.Combine(data, "visual-ready.json");
        string stateFile = Path.Combine(data, "visual-state.txt");
        void Ready(string state, object detail) => File.WriteAllText(Path.Combine(data, $"visual-{state}-ready.json"), JsonSerializer.Serialize(detail));
        async Task Next(string state, CancellationToken token)
        {
            while (!File.Exists(stateFile) || File.ReadAllText(stateFile).Trim() != state) await Task.Delay(50, token);
            File.Delete(stateFile);
        }
        try {
            using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(3));
            while (Library?.Ready != true) await Task.Delay(50, timeout.Token);
            var window = Library!;
            window.Width = 1220; window.Height = 850;
            ShowLibrary();
            window.WindowState = WindowState.Maximized;
            var items = (await Call(window, "library")).Items().Take(2).ToArray();
            while (window.TestGrid.ActiveCards < 6 || window.TestGrid.AnimatingCards < 6
                || window.TestGrid.LoadedCards < window.TestGrid.ActiveCards)
                await Task.Delay(50, timeout.Token);
            Ready("library", new { cards = window.TestGrid.ActiveCards, animated = window.TestGrid.AnimatingCards });
            await Next("character", timeout.Token);
            foreach (var item in items) await Call(window, "spawn", item.Text("id"));
            if (items.Length > 0) await Call(window, "library-configure", items[0].Text("id"));
            while (!windows.Values.OfType<CharacterWindow>().Any(character => character.ControlsLoaded))
                await Task.Delay(50, timeout.Token);
            Ready("character", new { items = items.Length });
            await Next("workshop", timeout.Token);
            var character = windows.Values.OfType<CharacterWindow>().FirstOrDefault();
            if (character != null) await character.Change("dismiss", null);
            await window.SetTab("workshop");
            while (window.TestGrid.ActiveCards < 6 || window.TestGrid.LoadedCards < window.TestGrid.ActiveCards)
                await Task.Delay(50, timeout.Token);
            Ready("workshop", new { cards = window.TestGrid.LoadedCards, animated = window.TestGrid.PlayingCards });
            await Next("tools", timeout.Token);
            await window.SetTab("tools");
            await Task.Delay(500);
            Ready("tools", new { loaded = true });
            await Next("settings", timeout.Token);
            await window.SetTab("local");
            await window.OpenSettingsForVisualTest();
            Ready("settings", new { opened = true });
            File.WriteAllText(report, JsonSerializer.Serialize(new { ready = true, items = items.Length }));
            await exited.Task;
        } catch (Exception error) {
            File.WriteAllText(report, JsonSerializer.Serialize(new { ready = false, error = error.ToString() }));
            if (!IsQuitting) await Quit();
        }
    }
}
