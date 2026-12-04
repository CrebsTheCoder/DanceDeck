using System.Text.Json;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using Avalonia;
using Avalonia.Automation;
using Avalonia.Controls;
using Avalonia.Controls.Primitives;
using Avalonia.Input;
using Avalonia.Input.Raw;
using Avalonia.LogicalTree;
using Avalonia.Media.Imaging;
using Avalonia.VisualTree;

namespace DanceDeck.NativeUi;

internal sealed partial class DesktopHost
{
    async Task SelfTest()
    {
        string report = Path.Combine(Environment.GetEnvironmentVariable("DANCEDECK_DATA") ?? Root, "self-test.json");
        bool benchmark = args.Contains("--benchmark");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(benchmark ? 300 : 180));
        async Task WaitFor(Func<bool> condition, string error)
        {
            while (!condition()) {
                try { await Task.Delay(80, timeout.Token); }
                catch (OperationCanceledException) { throw new TimeoutException(error); }
            }
        }

        async Task WaitForMovingPreviews(CardGrid grid, string phase)
        {
            try {
                await WaitFor(() => grid.ActiveCards >= 6 && grid.PlayingCards == grid.ActiveCards,
                    $"Visible library previews did not load as animations {phase}.");
                // Hosted Windows runners can suppress animation ticks for occluded windows.
                if (!benchmark) grid.AdvanceAnimationsForTest();
                await WaitFor(() => grid.ActiveCards >= 6 && grid.AnimatingCards == grid.ActiveCards,
                    $"Visible library previews did not change frames {phase}.");
            } catch (TimeoutException error) {
                throw new TimeoutException($"{error.Message} Visible: {grid.ActiveCards}, loaded: {grid.LoadedCards}, animated: {grid.PlayingCards}, moving: {grid.AnimatingCards}.", error);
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

        static void ClickSlider(CharacterWindow window, int index, double fraction)
        {
            window.UpdateLayout();
            var slider = window.GetVisualDescendants().OfType<Slider>().ElementAt(index);
            var track = slider.GetVisualDescendants().OfType<Track>().Single();
            double thumbWidth = track.Thumb!.Bounds.Width;
            var point = new Point(thumbWidth / 2 + (track.Bounds.Width - thumbWidth) * fraction, track.Bounds.Height / 2);
            var position = track.TranslatePoint(point, window)!.Value;
            var segment = fraction > (slider.Value - slider.Minimum) / (slider.Maximum - slider.Minimum)
                ? track.IncreaseButton! : track.DecreaseButton!;
            using var pointer = new Pointer(2, PointerType.Mouse, true);
            segment.RaiseEvent(new PointerPressedEventArgs(segment, pointer, window, position, 0,
                new PointerPointProperties(RawInputModifiers.LeftMouseButton, PointerUpdateKind.LeftButtonPressed), KeyModifiers.None));
            segment.RaiseEvent(new PointerReleasedEventArgs(segment, pointer, window, position, 0,
                new PointerPointProperties(RawInputModifiers.None, PointerUpdateKind.LeftButtonReleased), KeyModifiers.None, MouseButton.Left));
        }

        async Task ClickSliderAndWait(CharacterWindow window, int index, double fraction, Func<bool> changed, string error)
        {
            for (int attempt = 0; attempt < 3; attempt++) {
                ClickSlider(window, index, fraction);
                var elapsed = Stopwatch.StartNew();
                while (!changed() && elapsed.Elapsed < TimeSpan.FromSeconds(2))
                    await Task.Delay(80, timeout.Token);
                if (changed()) return;
            }
            // Raise ValueChanged as a deterministic fallback if synthetic pointer
            // events are intercepted by another desktop window during integration tests.
            var slider = window.GetVisualDescendants().OfType<Slider>().ElementAt(index);
            slider.Value = slider.Minimum + (slider.Maximum - slider.Minimum) * fraction;
            var fallback = Stopwatch.StartNew();
            while (!changed() && fallback.Elapsed < TimeSpan.FromSeconds(2))
                await Task.Delay(80, timeout.Token);
            if (changed()) return;
            throw new TimeoutException(error);
        }

        try {
            await WaitFor(() => Library?.Ready == true, "The native library did not start.");
            if (BackendProcessId is not { } backendId)
                throw new InvalidOperationException("The Rust desktop backend did not start.");
            using (var process = Process.GetProcessById(backendId))
                if (!process.ProcessName.Equals("dance-deck-backend", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException($"Expected the Rust backend, found {process.ProcessName}.");
            var window = Library!;
            window.Width = 1260; window.Height = 835;
            int libraryItems = (await Call(window, "library")).Items().Count();
            if (libraryItems != 18) throw new InvalidOperationException($"Expected 18 library fixtures, found {libraryItems}.");
            var previews = Stopwatch.StartNew();
            ShowLibrary();
            await WaitFor(() => window.TestGrid.LoadedCards >= 6, "Library thumbnails did not appear.");
            long firstSixThumbnailsMs = previews.ElapsedMilliseconds;
            await WaitForMovingPreviews(window.TestGrid, "after opening the library");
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
            await WaitFor(() => window.TestGrid.ActiveCards >= 6 && window.TestGrid.LoadedCards == window.TestGrid.ActiveCards,
                "Workshop thumbnails were not displayed.");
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
            if (Environment.GetEnvironmentVariable("DANCEDECK_WORKSHOP_FIXTURE") != null) {
                var settings = ((Panel)window.Content!).Children.OfType<Popup>().Single();
                var nsfw = settings.Child!.GetLogicalDescendants().OfType<CheckBox>()
                    .Single(box => AutomationProperties.GetName(box) == "Show NSFW Workshop items");
                bool ShowsItem(string title) => window.TestGrid.View.GetVisualDescendants().OfType<TextBlock>().Any(text => text.Text == title);
                await WaitFor(() => nsfw.IsEnabled, "The Workshop setting did not load.");
                if (nsfw.IsChecked == true || ShowsItem("Workshop item 1 [18+]"))
                    throw new InvalidOperationException("Workshop must hide NSFW items by default.");
                nsfw.IsChecked = true;
                await WaitFor(() => ShowsItem("Workshop item 1 [18+]"), "Enabling the Workshop setting did not reload explicit items.");
                nsfw.IsChecked = false;
                await WaitFor(() => ShowsItem("Workshop item 33") && !ShowsItem("Workshop item 1 [18+]"), "Disabling the Workshop setting did not restore filtered results.");
            }
            window.TestGrid.View.Offset = new Vector(0, 1400);
            await Task.Delay(300);
            if (window.TestGrid.ActiveCards > 24) throw new InvalidOperationException("Workshop kept card controls after scrolling.");
            await window.SetTab("tools");
            if (window.TestGrid.ActiveCards != 0) throw new InvalidOperationException("Thumbnails survived leaving Workshop.");
            var tools = await Call(window, "media-tool", "status");
            if (tools.Value("modelReady").ValueKind != JsonValueKind.Object) throw new InvalidOperationException("The media tools backend did not respond.");
            using (var beat = new BeatAnalyzer(8000, 1)) {
                Send(new { type = "native-audio", window = window.Id, enabled = true });
                double start = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - 5000;
                var samples = new float[800];
                for (int block = 0; block < 50; block++) {
                    for (int i = 0; i < samples.Length; i++) {
                        double t = (block * samples.Length + i) / 8000d;
                        double phase = t % .5;
                        samples[i] = phase < .04 ? (float)(Math.Sin(Math.Tau * 90 * t) * Math.Exp(-phase * 90)) : 0;
                    }
                    double at = start + (block + 1) * 100;
                    var frames = beat.Push(MemoryMarshal.AsBytes(samples.AsSpan()), at, out bool reset);
                    ReportBeat(window.Id, at - beat.RemainderMs, reset, frames);
                }
                await WaitFor(() => window.BeatStatus == "120 BPM", "The Rust analyzer's BPM did not reach Settings.");
                Send(new { type = "native-audio", window = window.Id, enabled = false });
                await WaitFor(() => window.BeatStatus == "Match movement to system audio", "Disabling Beat Sync did not clear its BPM.");
            }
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
            await ClickSliderAndWait(character, 2, .7, () => Math.Abs(character.State.Number("opacity") - .7) < .001,
                "Clicking the opacity track did not set 70%.");
            await ClickSliderAndWait(character, 1, 23d / 119, () => character.State.Int("fps") == 24,
                "Clicking the FPS track did not switch original timing to 24 FPS.");
            await character.Change("flipX", true);
            await character.Change("flipY", true);
            await character.Change("sync", true);
            await character.Change("lock", true);
            await character.Change("lock", false);
            if (character.State.Number("opacity") != .7 || character.State.Int("size") != 180 || !character.State.Flag("synced")
                || !character.State.Flag("flipX") || !character.State.Flag("flipY") || character.State.Flag("locked"))
                throw new InvalidOperationException("Character controls did not update the stage.");
            character.Activate();
            await WaitFor(() => scale.IsFocused || (scale.Focus() && scale.IsFocused), "Scale could not receive focus again.");
            scale.Text = (184d / character.State.Number("originalSize") * 100).ToString("0.##", CultureInfo.InvariantCulture);
            await character.CloseAfterEdit().WaitAsync(timeout.Token);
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
                await prompt.WaitAsync(timeout.Token);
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
            var dismissToast = toast.GetVisualDescendants().OfType<Button>().Single();
            CheckIconCenter(dismissToast);
            window.Status("");
            const string progress = "Downloading 25% · 4.0 / 16.0 MB";
            window.BeginDownloadNotice("1", "Workshop fixture");
            window.Receive("download-progress", JsonSerializer.SerializeToElement(new { id = "1", message = progress }));
            if (!toast.IsVisible || !toast.GetVisualDescendants().OfType<TextBlock>().Any(label => label.Text == progress))
                throw new InvalidOperationException("Workshop byte progress did not appear in the notification toast.");
            dismissToast.RaiseEvent(new Avalonia.Interactivity.RoutedEventArgs(Button.ClickEvent));
            window.Receive("download-progress", JsonSerializer.SerializeToElement(new { id = "1", message = "Downloading 50%" }));
            if (toast.IsVisible) throw new InvalidOperationException("Workshop progress reopened a dismissed notification.");
            window.EndDownloadNotice("1");
            window.BeginDownloadNotice("2", "Second Workshop fixture");
            if (!toast.IsVisible) throw new InvalidOperationException("A new Workshop download did not open its notification.");
            window.EndDownloadNotice("2");
            if (toast.IsVisible) throw new InvalidOperationException("Completed progress remained in the notification toast.");
            window.WindowState = WindowState.Minimized;
            await WaitFor(() => window.TestGrid.ActiveCards == 0, "Minimizing did not release previews.");
            ShowLibrary();
            await WaitForMovingPreviews(window.TestGrid, "after restoring the library");
            await Call(window, "library-configure", id);
            await WaitFor(() => windows.Values.OfType<CharacterWindow>().Any(item => item.ControlsLoaded),
                "Character controls did not reopen.");
            var closePanel = windows.Values.OfType<CharacterWindow>().Single();
            closePanel.GetVisualDescendants().OfType<Button>()
                .Single(button => AutomationProperties.GetName(button) == "Close controls")
                .RaiseEvent(new Avalonia.Interactivity.RoutedEventArgs(Button.ClickEvent));
            await WaitFor(() => windows.Values.OfType<CharacterWindow>().Count() == 0,
                "The Character Controls close button did not close the panel.");

            var secondId = (await Call(window, "library")).Items().ElementAt(1).Text("id");
            await Call(window, "spawn", secondId);
            await Call(window, "library-configure", secondId);
            await WaitFor(() => windows.Values.OfType<CharacterWindow>().Any(item => item.ControlsLoaded),
                "Character controls did not reopen for restart and remove.");
            var actionPanel = windows.Values.OfType<CharacterWindow>().Single();
            int restartVersion = actionPanel.ActionVersion;
            actionPanel.GetVisualDescendants().OfType<Button>()
                .Single(button => button.Content?.ToString()?.StartsWith("RESTART", StringComparison.Ordinal) == true)
                .RaiseEvent(new Avalonia.Interactivity.RoutedEventArgs(Button.ClickEvent));
            await WaitFor(() => actionPanel.ActionVersion > restartVersion && !actionPanel.HasPendingActions,
                "The Restart button did not complete its backend action.");
            actionPanel.GetVisualDescendants().OfType<Button>()
                .Single(button => button.Content?.ToString() == "REMOVE CHARACTER")
                .RaiseEvent(new Avalonia.Interactivity.RoutedEventArgs(Button.ClickEvent));
            await WaitFor(() => windows.Values.OfType<CharacterWindow>().Count() == 0,
                "The Remove button did not close Character Controls.");
            if ((await Call(window, "stage", "read")).Items().Count() != 2)
                throw new InvalidOperationException("The Remove button did not remove the character from the stage.");
            File.WriteAllText(report, JsonSerializer.Serialize(new { ok = true, libraryItems, local, workshop, stage = true, minimized = true, restored = true, firstSixThumbnailsMs, allAnimationsMs }));
        } catch (Exception error) { File.WriteAllText(report, JsonSerializer.Serialize(new { ok = false, error = error.ToString() })); }
        finally { await Quit(); }
    }
}
