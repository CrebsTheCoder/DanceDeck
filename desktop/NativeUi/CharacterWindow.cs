using System.Text.Json;
using System.Globalization;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Interactivity;
using Avalonia.Layout;
using Avalonia.Media;
using Avalonia.VisualTree;

namespace DanceDeck.NativeUi;

internal sealed class CharacterWindow : NativeWindow
{
    readonly TextBlock name = Label("Character", 18, true), format = Label("ANIMATION / INDEPENDENT", 10, true);
    readonly TextBlock status = Label("", 10), alignHint = Label("Add another character to align with.", 11);
    readonly Slider size = new() { Minimum = 1, Maximum = 5000, Value = 100 },
        fps = new() { Minimum = 1, Maximum = 120, Value = 30, TickFrequency = 1, IsSnapToTickEnabled = true },
        opacity = new() { Minimum = 0, Maximum = 100, Value = 100, TickFrequency = 1, IsSnapToTickEnabled = true };
    readonly CheckBox original = new(), locked = new(), synced = new(), flipX = new(), flipY = new(), snap = new();
    readonly ComboBox target = new() { PlaceholderText = "Choose a character", HorizontalAlignment = HorizontalAlignment.Stretch };
    readonly StackPanel alignment = new() { Spacing = 7 };
    readonly Button restart, remove;
    JsonElement state;
    TextBox? activeNumber;
    Action? commitNumber;
    readonly Dictionary<string, double> queuedSliderValues = [];
    Task sliderFlush = Task.CompletedTask;
    bool painting, dismissing;
    bool flushingSliders;
    int actionVersion, pendingActions;
    internal bool ControlsLoaded { get; private set; }
    internal JsonElement State => state;
    internal int ActionVersion => actionVersion;
    internal bool HasPendingActions => pendingActions > 0 || flushingSliders;

    public CharacterWindow(DesktopHost host, int id, JsonElement options) : base(host, id, options, false)
    {
        foreach (var slider in new[] { size, fps, opacity }) {
            slider.Template = DeckDesign.SliderTemplate;
            slider.Background = Green; slider.Foreground = Green; slider.BorderBrush = Ink;
            slider.BorderThickness = new Thickness(2); slider.Height = 28;
            slider.Cursor = new Cursor(StandardCursorType.SizeWestEast);
        }
        DeckDesign.StyleField(target);
        target.FontSize = 12; target.MinHeight = 36; target.Padding = new Thickness(11, 5);
        foreach (var checkBox in new[] { original, locked, synced, flipX, flipY, snap }) {
            DeckDesign.StyleCheckBox(checkBox);
            checkBox.Width = checkBox.MinWidth = 20;
            checkBox.Height = checkBox.MinHeight = 20;
        }

        var close = IconAction(DeckDesign.CloseIcon(12), "Close controls", CloseAfterEdit);
        close.Background = Red; close.Width = close.MinWidth = 34; close.Height = close.MinHeight = 30;
        close.Classes.Add("square");
        close.CornerRadius = new CornerRadius(0);
        var title = new Grid { ColumnDefinitions = new ColumnDefinitions("*,Auto"), Margin = new Thickness(12, 4) };
        var heading = Label("CHARACTER CONTROLS", 12, true);
        heading.Foreground = Ink;
        title.Children.Add(heading); Grid.SetColumn(close, 1); title.Children.Add(close);
        var header = new Border {
            Child = DeckDesign.HeaderSurface(title, 0), BorderBrush = Ink, BorderThickness = new Thickness(0, 0, 0, 3),
            Height = 51, Margin = new Thickness(-18, 0, -18, 0), Cursor = new Cursor(StandardCursorType.SizeAll),
        };
        header.PointerPressed += (_, e) => { if (!e.Handled && e.GetCurrentPoint(this).Properties.IsLeftButtonPressed) BeginMoveDrag(e); };

        var body = new StackPanel { Spacing = 0, Margin = new Thickness(18, 0, 18, 14) };
        body.Children.Add(header);
        body.Children.Add(new Border {
            Child = new StackPanel {
                Spacing = 8, Margin = new Thickness(0, 14, 0, 9),
                Children = {
                    name,
                    new Border { Child = format, Background = DeckDesign.Yellow, BorderBrush = Ink, BorderThickness = new Thickness(1),
                        Padding = new Thickness(6, 3), HorizontalAlignment = HorizontalAlignment.Left },
                },
            },
        });

        var scaleEnds = new Grid { ColumnDefinitions = new ColumnDefinitions("*,*") };
        format.FontFamily = new FontFamily("Consolas, monospace");
        format.FontWeight = FontWeight.Normal;
        scaleEnds.Children.Add(Label("ORIGINAL = 100%", 9));
        var maxLabel = Label("MAX 5000 PX", 9);
        Grid.SetColumn(maxLabel, 1); scaleEnds.Children.Add(maxLabel);
        scaleEnds.Children[1].HorizontalAlignment = HorizontalAlignment.Right;
        foreach (var label in scaleEnds.Children.OfType<TextBlock>()) {
            label.FontFamily = new FontFamily("Consolas, monospace");
            label.Foreground = Brush.Parse("#625D56");
        }
        body.Children.Add(Section(ControlHeading("SCALE", size, "%"), size, scaleEnds));

        var snapHint = Label("Drag near another character to line up. Pink guides show the match. Hold Alt to move freely.", 11);
        snapHint.LineHeight = 16;
        snapHint.Foreground = Brush.Parse("#625D56");
        alignHint.LineHeight = 16;
        alignHint.Foreground = snapHint.Foreground;

        var alignButtons = new Grid {
            ColumnDefinitions = new ColumnDefinitions("*,*"),
            RowDefinitions = new RowDefinitions("Auto,Auto,Auto"),
            ColumnSpacing = 9, RowSpacing = 9, Margin = new Thickness(0, 3, 0, 0),
        };
        foreach (var (index, label, mode) in new (int, string, string)[] {
            (0, "Match height", "height"), (1, "Align feet", "feet"), (2, "Align top", "top"),
            (3, "Align middle", "middle"), (4, "Align left", "left"), (5, "Align right", "right"),
        }) {
            var button = Action(label, async () => {
                if (target.SelectedItem is AlignmentTarget peer) await Change("align", new { target = peer.Id, mode });
            }, Green);
            SquareButton(button);
            button.FontSize = 10; button.Padding = new Thickness(4, 8);
            button.MinHeight = 37;
            Grid.SetRow(button, index / 2); Grid.SetColumn(button, index % 2); alignButtons.Children.Add(button);
        }
        var alignLabel = Label("ALIGN WITH", 10, true);
        alignLabel.Margin = new Thickness(0, 5, 0, 0);
        alignment.Children.Add(alignLabel);
        alignment.Children.Add(target);
        alignment.Children.Add(alignButtons);
        alignment.Children.Add(alignHint);
        body.Children.Add(new Border {
            BorderBrush = Ink, BorderThickness = new Thickness(0, 2, 0, 0),
            Padding = new Thickness(0, 12, 0, 12),
            Child = new StackPanel { Spacing = 8, Children = { ToggleRow("SNAP ALIGNMENT", snap), snapHint, alignment } },
        });

        original.Content = "Original animation timing";
        original.FontSize = 11;
        original.Margin = new Thickness(0, 4, 0, 0);
        body.Children.Add(Append(Section(ControlHeading("PLAYBACK", fps, "FPS"), fps), original));
        body.Children.Add(Section(ControlHeading("OPACITY", opacity, "%"), opacity));

        body.Children.Add(new Border {
            BorderBrush = Ink, BorderThickness = new Thickness(0, 2, 0, 0),
            Padding = new Thickness(0, 10, 0, 12),
            Child = new StackPanel {
                Spacing = 9,
                Children = {
                    ToggleRow("FLIP HORIZONTAL", flipX),
                    ToggleRow("FLIP VERTICAL", flipY),
                },
            },
        });
        var syncSection = new StackPanel {
            Spacing = 8, Margin = new Thickness(0, 0, 0, 10),
            Children = {
                ToggleRow("CLICK THROUGH", locked),
                ToggleRow("ANIMATION SYNC", synced),
                Label("Only checked characters share a clock and FPS. Others keep their own timing.", 10),
            },
        };
        body.Children.Add(new Border {
            BorderBrush = Ink, BorderThickness = new Thickness(0, 2, 0, 0),
            Padding = new Thickness(0, 10, 0, 0), Child = syncSection,
        });
        restart = Action("Restart animation", () => Change("restart", true), Green);
        remove = Action("Remove character", () => Change("remove", true), Red);
        SquareButton(restart); SquareButton(remove);
        var actions = new StackPanel { Spacing = 9, Children = { restart, remove, status } };
        body.Children.Add(actions);
        Content = new Border {
            BorderBrush = Ink, BorderThickness = new Thickness(3), Background = DeckDesign.Dotted,
            Child = new ScrollViewer { Content = body, VerticalScrollBarVisibility = Avalonia.Controls.Primitives.ScrollBarVisibility.Hidden },
        };

        size.ValueChanged += (_, _) => { if (!painting) QueueSliderChange("size", size.Value); };
        fps.ValueChanged += (_, _) => { if (!painting) QueueSliderChange("fps", fps.Value); };
        opacity.ValueChanged += (_, _) => { if (!painting) QueueSliderChange("opacity", opacity.Value / 100); };
        foreach (var slider in new[] { size, fps, opacity })
            slider.PointerReleased += (_, _) => _ = FlushSliderChanges();
        original.IsCheckedChanged += async (_, _) => {
            if (!painting) await Change("fps", original.IsChecked == true ? 0 : fps.Value);
        };
        foreach (var (control, key) in new (CheckBox, string)[] {
            (locked, "lock"), (synced, "sync"), (flipX, "flipX"), (flipY, "flipY"), (snap, "snap"),
        }) control.IsCheckedChanged += async (_, _) => await Change(key, control.IsChecked == true);
        AddHandler(PointerPressedEvent, (_, e) => {
            if (activeNumber is not { } editor || e.Source is not Visual source ||
                ReferenceEquals(source, editor) || editor.IsVisualAncestorOf(source)) return;
            commitNumber?.Invoke();
            FocusManager?.ClearFocus();
        }, RoutingStrategies.Tunnel);
        KeyDown += async (_, e) => { if (e.Key == Key.Escape) await CloseAfterEdit(); };
        Deactivated += async (_, _) => { if (IsVisible && !Host.Testing) await CloseAfterEdit(); };
        if (OperatingSystem.IsWindows()) {
            Opened += (_, _) => mouseHook = new OutsidePointer(this, () => _ = CloseAfterEdit());
            Closed += (_, _) => mouseHook?.Dispose();
        }
    }

    OutsidePointer? mouseHook;

    internal async Task CloseAfterEdit()
    {
        if (dismissing) return;
        dismissing = true;
        commitNumber?.Invoke();
        await FlushSliderChanges();
        if (IsVisible) Close();
    }

    static void SquareButton(Button button)
    {
        button.Classes.Add("square");
        button.CornerRadius = new CornerRadius(0);
        button.HorizontalAlignment = HorizontalAlignment.Stretch;
    }

    static Control Section(Control heading, Slider slider, Control? footer = null)
    {
        slider.Margin = new Thickness(0, 6, 0, 0);
        var children = new StackPanel { Spacing = 0, Children = { heading, slider } };
        if (footer != null) {
            footer.Margin = new Thickness(0, 1, 0, 0);
            children.Children.Add(footer);
        }
        return new Border {
            BorderBrush = Ink, BorderThickness = new Thickness(0, 2, 0, 0),
            Padding = new Thickness(0, 12, 0, 12), Child = children,
        };
    }

    Control ControlHeading(string label, Slider slider, string unit)
    {
        var row = new Grid { ColumnDefinitions = new ColumnDefinitions("*,Auto") };
        var title = Label(label, 11, true);
        title.LetterSpacing = 1;
        row.Children.Add(title);
        var font = new FontFamily("Consolas, monospace");
        var value = new TextBox {
            Width = 62, MinWidth = 0, FontFamily = font, FontSize = 11, Padding = new Thickness(2, 0),
            MinHeight = 18, MaxLength = 12, Background = Brushes.Transparent, BorderThickness = new Thickness(0),
            CornerRadius = new CornerRadius(2), Foreground = Pale, CaretBrush = Pale,
            TextAlignment = TextAlignment.Right, HorizontalContentAlignment = HorizontalAlignment.Stretch,
            VerticalContentAlignment = VerticalAlignment.Center,
        };
        value.Resources["TextControlBackgroundPointerOver"] = Brushes.Transparent;
        value.Resources["TextControlBackgroundFocused"] = Brushes.Transparent;
        value.Resources["TextControlBackgroundDisabled"] = Brushes.Transparent;
        value.Resources["TextControlBorderBrushFocused"] = DeckDesign.TextSelection;
        value.Resources["TextControlBorderThemeThicknessFocused"] = new Thickness(1);
        Avalonia.Automation.AutomationProperties.SetName(value, label);
        var unitLabel = Label(unit, 11);
        unitLabel.FontFamily = font; unitLabel.Foreground = Pale;
        var pill = new Border {
            Child = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 5, Children = { value, unitLabel } },
            Background = Ink, Padding = new Thickness(7, 4), MinHeight = 25,
        };
        void PaintValue() => value.Text = slider.Value.ToString("0.##", CultureInfo.InvariantCulture);
        PaintValue();
        value.Bind(IsEnabledProperty, slider.GetObservable(IsEnabledProperty));
        slider.ValueChanged += (_, _) => { if (!value.IsFocused) PaintValue(); };
        void Commit() {
            if (activeNumber != value) return;
            activeNumber = null;
            commitNumber = null;
            if ((double.TryParse(value.Text, NumberStyles.Float, CultureInfo.InvariantCulture, out var number)
                || double.TryParse(value.Text, NumberStyles.Float, CultureInfo.CurrentCulture, out number)) && double.IsFinite(number))
                slider.Value = Math.Clamp(slider == size ? number : Math.Round(number), slider.Minimum, slider.Maximum);
            PaintValue();
        }
        value.GotFocus += (_, _) => {
            activeNumber = value;
            commitNumber = Commit;
        };
        value.LostFocus += (_, _) => Commit();
        value.KeyDown += (_, e) => {
            if (e.Key != Key.Enter && e.Key != Key.Escape) return;
            if (e.Key == Key.Escape) PaintValue();
            Commit();
            slider.Focus();
            e.Handled = true;
        };
        Grid.SetColumn(pill, 1); row.Children.Add(pill);
        return row;
    }

    static Control ToggleRow(string label, CheckBox control)
    {
        var row = new Grid { ColumnDefinitions = new ColumnDefinitions("*,Auto") };
        var text = Label(label, 11, true); text.LetterSpacing = .5;
        row.Children.Add(text);
        control.HorizontalAlignment = HorizontalAlignment.Right;
        Grid.SetColumn(control, 1); row.Children.Add(control);
        return row;
    }

    static Control Append(Control section, Control extra)
    {
        var border = (Border)section;
        if (border.Child is StackPanel stack) stack.Children.Add(extra);
        return border;
    }

    internal override async void Load()
    {
        try { Paint(await Call("controls-get")); ControlsLoaded = true; }
        catch (OperationCanceledException) { }
        catch (Exception error) { status.Text = error.Message; }
    }

    internal override void Receive(string channel, JsonElement value)
    {
        if (channel == "controls-state" && !HasPendingActions) Paint(value);
    }

    void Paint(JsonElement value)
    {
        if (value.ValueKind != JsonValueKind.Object) return;
        painting = true;
        try {
            state = value.Clone();
            name.Text = value.Text("name");
            name.TextTrimming = TextTrimming.CharacterEllipsis;
            format.Text = $"{value.Text("format").ToUpperInvariant()} / {(value.Flag("synced") ? "SYNCED" : "INDEPENDENT")}";
            double originalSize = Math.Max(1, value.Number("originalSize", 260));
            double scale = value.Number("size", originalSize) * 100 / originalSize;
            size.Minimum = 80 / originalSize * 100;
            size.Maximum = 5000 / originalSize * 100;
            size.Value = Math.Clamp(scale, size.Minimum, size.Maximum);
            int rate = value.Int("fps");
            fps.Value = rate > 0 ? rate : 30;
            opacity.Value = Math.Clamp(value.Number("opacity", 1) * 100, 0, 100);
            original.IsChecked = rate == 0; original.IsEnabled = !value.Flag("synced");
            locked.IsChecked = value.Flag("locked"); locked.IsEnabled = value.Flag("active");
            synced.IsChecked = value.Flag("synced"); synced.IsEnabled = value.Flag("active");
            flipX.IsChecked = value.Flag("flipX"); flipY.IsChecked = value.Flag("flipY");
            snap.IsChecked = value.Flag("snapAlignment");
            var old = target.SelectedItem as AlignmentTarget;
            var targets = value.Value("alignmentTargets").Items()
                .Select(item => new AlignmentTarget(item.Text("id"), item.Text("name"))).ToArray();
            target.ItemsSource = targets;
            target.SelectedItem = targets.FirstOrDefault(item => item.Id == old?.Id) ?? targets.FirstOrDefault();
            alignment.IsEnabled = value.Flag("active") && !value.Flag("locked") && targets.Length > 0;
            alignHint.Text = !value.Flag("active") ? "Add this character to the desktop first."
                : value.Flag("locked") ? "Turn off Click Through to align this character."
                : targets.Length == 0 ? "Add another character to align with."
                : "Matches the visible sprite, ignoring transparent padding.";
            restart.IsEnabled = value.Flag("active"); remove.IsEnabled = value.Flag("active");
            restart.Content = value.Flag("synced") ? "RESTART SYNCED GROUP" : "RESTART ANIMATION";
        } finally { painting = false; }
    }

    void QueueSliderChange(string action, double value)
    {
        queuedSliderValues[action] = value;
        _ = FlushSliderChanges();
    }

    async Task FlushSliderChanges()
    {
        if (flushingSliders) {
            await sliderFlush;
            return;
        }
        flushingSliders = true;
        var completion = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        sliderFlush = completion.Task;
        try {
            while (queuedSliderValues.Count > 0) {
                var (action, value) = queuedSliderValues.First();
                queuedSliderValues.Remove(action);
                await SendChange(action, value);
                if (queuedSliderValues.Count > 0) await Task.Delay(16);
            }
        } finally {
            flushingSliders = false;
            completion.TrySetResult();
        }
    }

    internal async Task Change(string action, object? value)
    {
        if ((action is "size" or "fps" or "opacity") && value is double sliderValue) {
            QueueSliderChange(action, sliderValue);
            await sliderFlush;
            return;
        }
        await FlushSliderChanges();
        await SendChange(action, value);
    }

    async Task SendChange(string action, object? value)
    {
        if (painting) return;
        int version = ++actionVersion;
        pendingActions++;
        try {
            var result = await Call("controls-action", action, value);
            if (version == actionVersion) {
                if (queuedSliderValues.Count == 0) Paint(result);
                status.Text = "";
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception error) { if (version == actionVersion) status.Text = error.Message; }
        finally { pendingActions--; }
    }

    sealed record AlignmentTarget(string Id, string Name) { public override string ToString() => Name; }
}
