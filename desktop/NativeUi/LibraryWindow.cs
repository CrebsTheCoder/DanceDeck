using System.Text.Json;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Controls.Primitives;
using Avalonia.Input;
using Avalonia.Layout;
using Avalonia.Media;
using Avalonia.Platform.Storage;
using Avalonia.Threading;

namespace DanceDeck.NativeUi;

internal sealed partial class LibraryWindow : NativeWindow
{
    const int PreviewConcurrency = 3, PosterConcurrency = 4;
    readonly CardGrid cards;
    readonly DockPanel root = new() { Margin = new Thickness(24, 24, 24, 0), MaxWidth = 1752, HorizontalAlignment = HorizontalAlignment.Center };
    readonly ContentControl content = new();
    readonly Grid toolbar = new() { ColumnDefinitions = new ColumnDefinitions("*,Auto"), Margin = new Thickness(0, 24, 0, 16) };
    readonly TextBox search = new();
    readonly Grid librarySurface = new();
    readonly Grid emptyLibrary;
    readonly TextBox itemId = new() { Watermark = "Workshop item ID", Width = 155 };
    readonly TextBlock workshopStatus = Label(""), noticeText = Label("", 13), stage = Label("0", strong: true);
    readonly StackPanel downloadNotices = new() { Spacing = 8, IsVisible = false };
    readonly ProgressBar workshopLoading = new() { Minimum = 0, Maximum = 1, IsIndeterminate = true, Width = 120, Height = 8, IsVisible = false };
    readonly ComboBox sort = new() { ItemsSource = new[] { "Newest", "Popular · all time" }, SelectedIndex = 0 };
    readonly StackPanel workshopActions = new() { Orientation = Orientation.Horizontal, Spacing = 8 };
    readonly StackPanel libraryActions = new() { Orientation = Orientation.Horizontal, Spacing = 8 };
    readonly CheckBox startup = new(), beat = new(), hideUpdatePrompt = new() { Content = "Turn off startup update prompts" };
    readonly CheckBox showWorkshopNsfw = new() { IsEnabled = false };
    readonly TextBlock beatStatus = Label("Match movement to system audio", 10);
    readonly ComboBox curve = new() { ItemsSource = new[] { "Auto - follows the music", "Hero - smooth rise & fall", "Bullet - burst & slow motion", "Jump Cut - hit & hold" } };
    readonly Slider intensity = new() { Minimum = 0, Maximum = 100, TickFrequency = 1, IsSnapToTickEnabled = true };
    readonly Slider offset = new() { Minimum = -250, Maximum = 250, TickFrequency = 10, IsSnapToTickEnabled = true };
    readonly SemaphoreSlim previewSlots = new(PreviewConcurrency);
    readonly SemaphoreSlim posterSlots = new(PosterConcurrency);
    readonly SemaphoreSlim workshopAnimationSlots = new(8);
    readonly DispatcherTimer searchDelay = new() { Interval = TimeSpan.FromMilliseconds(400) };
    readonly DispatcherTimer reloadTimer = new() { Interval = TimeSpan.FromSeconds(5) };
    readonly DispatcherTimer memoryTrimTimer = new() { Interval = TimeSpan.FromMilliseconds(900) };
    readonly DispatcherTimer progressTimer = new() { Interval = TimeSpan.FromMilliseconds(140) };
    readonly DispatcherTimer noticeTimer = new() { Interval = TimeSpan.FromSeconds(7) };
    readonly HashSet<string> selected = [], busyItems = [];
    readonly Dictionary<string, (StackPanel Row, TextBlock Detail)> downloadProgress = [];
    readonly Dictionary<string, (Button Button, bool Workshop, double? Fraction)> activeButtons = [];
    readonly Dictionary<string, Button> tabs = [];
    IReadOnlyList<CardItem> local = [];
    readonly SortedDictionary<int, JsonElement> workshop = [];
    readonly Button removeSelected, clearSelection, retryWorkshop;
    readonly Popup settingsPopup;
    readonly Border notice;
    string tab = "local";
    int feed, loadingPage;
    readonly HashSet<int> requestedPages = [];
    bool hidden, started, settingOptions, workshopError, libraryBusy;
    bool workshopShowNsfw;
    bool downloadNoticesDismissed;
    int progressPhase;
    bool CompactCards => Host.Testing;
    internal CardGrid TestGrid => cards;
    internal string? BeatStatus => beatStatus.Text;
    internal bool Ready => started;

    public LibraryWindow(DesktopHost host, int id, JsonElement options) : base(host, id, options, true)
    {
        root.Width = Math.Min(Math.Max(0, Width - 48), 1752);
        SizeChanged += (_, _) => {
            if (Bounds.Width > 0) root.Width = Math.Min(Math.Max(0, Bounds.Width - 48), 1752);
        };
        cards = new CardGrid(CreateCard, host.Testing);
        cards.NearEnd = () => { if (tab == "workshop") _ = NextWorkshopPage(); };
        var emptyMessage = Label("No matching animations. Drop media here or add a folder.", 16);
        emptyMessage.Foreground = Brush.Parse("#625D56");
        emptyMessage.HorizontalAlignment = HorizontalAlignment.Center;
        emptyLibrary = DashedPanel(new Border { Padding = new Thickness(53), Background = Brush.Parse("#E8FFFDF7"), Child = emptyMessage }, "#171717", 0, 3);
        emptyLibrary.VerticalAlignment = VerticalAlignment.Top;
        emptyLibrary.IsVisible = false;
        librarySurface.Children.Add(cards.View);
        librarySurface.Children.Add(emptyLibrary);
        var nav = new DockPanel { LastChildFill = false, Margin = new Thickness(18, 16, 18, 20) };
        var tabRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 12 };
        foreach (var (key, text) in new[] { ("local", "My Library"), ("workshop", "Workshop"), ("tools", "Tools") }) {
            var button = Action(text, () => SetTab(key));
            tabs.Add(key, button); tabRow.Children.Add(button);
        }
        tabRow.Children.Add(Action("Add folder", async () => await Run(async () => SetLibrary(await Call("add-folder"))), Green));
        DockPanel.SetDock(tabRow, Dock.Left); nav.Children.Add(tabRow);
        var settingsButton = IconAction(DeckDesign.GearIcon(), "Settings", ToggleSettings);
        settingsPopup = BuildSettings(settingsButton);
        settingsButton.Margin = new Thickness(12, 0, 0, 0);
        settingsButton.Height = settingsButton.MinHeight = 40;
        settingsButton.VerticalAlignment = VerticalAlignment.Center;
        settingsButton.Background = DeckDesign.Muted;
        DockPanel.SetDock(settingsButton, Dock.Right); nav.Children.Add(settingsButton);
        stage.Foreground = Ink; stage.FontSize = 14; stage.HorizontalAlignment = HorizontalAlignment.Center;
        var count = new Border {
            Width = 30, Height = 30, CornerRadius = new CornerRadius(15), Background = Pale, BorderBrush = Ink,
            BorderThickness = new Thickness(2), BoxShadow = BoxShadows.Parse("0 2 0 #171717"), Child = stage,
        };
        var stageGroup = new StackPanel {
            Orientation = Orientation.Horizontal, Spacing = 10, VerticalAlignment = VerticalAlignment.Center,
            Children = { Label("ON SCREEN", 11, true), count },
        };
        foreach (var label in stageGroup.Children.OfType<TextBlock>()) { label.Foreground = Pale; label.LetterSpacing = .66; }
        DockPanel.SetDock(stageGroup, Dock.Right); nav.Children.Add(stageGroup);
        var header = new Border { Background = Ink, BorderBrush = Ink, BorderThickness = new Thickness(2, 2, 2, 3),
            CornerRadius = new CornerRadius(14), Child = DeckDesign.HeaderSurface(nav) };
        var headerShadow = new Border { Background = Ink, CornerRadius = new CornerRadius(14),
            RenderTransform = new TranslateTransform(4, 5), IsHitTestVisible = false };
        var headerFrame = new Grid { Children = { headerShadow, header } };
        DockPanel.SetDock(headerFrame, Dock.Top); root.Children.Add(headerFrame);
        tabs["local"].Background = DeckDesign.ActiveTab;

        search.Watermark = "Search characters by name…";
        search.MinWidth = 120; search.HorizontalAlignment = HorizontalAlignment.Stretch;
        DeckDesign.StyleField(search);
        search.FontSize = 16; search.Height = 46; search.Padding = new Thickness(13);
        search.VerticalContentAlignment = VerticalAlignment.Center;
        search.CornerRadius = new CornerRadius(10);
        DeckDesign.StyleField(sort);
        var searchFrame = new Border {
            BoxShadow = DeckDesign.FieldShadow, CornerRadius = new CornerRadius(10), Background = Pale,
            Child = search,
        };
        toolbar.Children.Add(searchFrame);
        Grid.SetColumn(searchFrame, 0);
        Grid.SetColumn(workshopActions, 1);
        toolbar.Children.Add(workshopActions);
        removeSelected = Action("Delete selected", DeleteSelected, Red); removeSelected.IsVisible = false;
        clearSelection = Action("Clear selection", ClearSelection);
        clearSelection.IsVisible = false;
        libraryActions.Children.Add(removeSelected); libraryActions.Children.Add(clearSelection);
        libraryActions.IsVisible = false;
        var selectionBar = new Border {
            Child = libraryActions, Background = DeckDesign.Dotted, BorderBrush = Ink, BorderThickness = new Thickness(2),
            BoxShadow = DeckDesign.FieldShadow, Padding = new Thickness(6), Margin = new Thickness(18),
            HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Bottom,
        };
        selectionBar.Bind(IsVisibleProperty, libraryActions.GetObservable(IsVisibleProperty));
        workshopActions.Children.Add(sort);
        sort.MinWidth = 204; sort.MinHeight = 47; sort.FontSize = 13; sort.FontWeight = FontWeight.Bold;
        workshopActions.Margin = new Thickness(12, 0, 0, 0);
        workshopActions.Spacing = 12;
        var find = IconLabelAction("Search", DeckDesign.SearchIcon(), StartWorkshop, Green);
        find.MinWidth = 127; find.MinHeight = 47;
        workshopActions.Children.Add(find);
        var upload = IconLabelAction("Upload to Workshop", DeckDesign.UploadIcon(), () => OpenWorkshopEditor(false), DeckDesign.Yellow);
        upload.MinWidth = 233; upload.MinHeight = 47;
        workshopActions.Children.Add(upload);
        workshopActions.IsVisible = false;
        DockPanel.SetDock(toolbar, Dock.Top); root.Children.Add(toolbar);
        retryWorkshop = Action("Retry", StartWorkshop); retryWorkshop.IsVisible = false;
        var statusRow = new StackPanel {
            Orientation = Orientation.Horizontal, Spacing = 10, Margin = new Thickness(0, 8),
            HorizontalAlignment = HorizontalAlignment.Center, Children = { workshopStatus, workshopLoading, retryWorkshop },
        };
        workshopStatus.IsVisible = false;
        statusRow.Bind(IsVisibleProperty, workshopStatus.GetObservable(IsVisibleProperty));
        DockPanel.SetDock(statusRow, Dock.Bottom); root.Children.Add(statusRow);
        content.Content = librarySurface; root.Children.Add(content);
        var dismissNotice = MenuAction(DeckDesign.CloseIcon(9), "Dismiss notification", () => { DismissNotice(); return Task.CompletedTask; });
        Avalonia.Automation.AutomationProperties.SetLiveSetting(noticeText, Avalonia.Automation.AutomationLiveSetting.Polite);
        noticeText.IsVisible = false;
        var noticeRow = new Grid {
            ColumnDefinitions = new ColumnDefinitions("*,Auto"), ColumnSpacing = 12,
            Children = { new StackPanel { Spacing = 8, Children = { noticeText, downloadNotices } }, dismissNotice },
        };
        Grid.SetColumn(dismissNotice, 1);
        notice = new Border {
            Name = "LibraryNotice", Child = noticeRow, IsVisible = false, Width = 350, Margin = new Thickness(18), Padding = new Thickness(12),
            Background = DeckDesign.Dotted, BorderBrush = Ink, BorderThickness = new Thickness(2),
            BoxShadow = DeckDesign.FieldShadow, CornerRadius = new CornerRadius(8),
            HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Bottom,
        };
        noticeTimer.Tick += (_, _) => ClearStatus();
        notice.PointerEntered += (_, _) => noticeTimer.Stop();
        notice.PointerExited += (_, _) => { if (noticeText.IsVisible) noticeTimer.Start(); };
        Content = new Grid { Children = { root, selectionBar, notice, settingsPopup, updateOverlay } };

        search.TextChanged += (_, _) => {
            if (tab == "local") PaintLocal(true);
            if (tab == "workshop") { searchDelay.Stop(); searchDelay.Start(); }
        };
        search.KeyDown += (_, e) => { if (e.Key == Key.Enter && tab == "workshop") { searchDelay.Stop(); _ = StartWorkshop(); } };
        sort.SelectionChanged += (_, _) => { if (tab == "workshop") _ = StartWorkshop(); };
        searchDelay.Tick += (_, _) => { searchDelay.Stop(); if (tab == "workshop") _ = StartWorkshop(); };
        reloadTimer.Tick += (_, _) => { if (tab == "local" && !hidden && IsVisible) _ = ReloadLibrary(); };
        memoryTrimTimer.Tick += async (_, _) => {
            memoryTrimTimer.Stop();
            if (!hidden) return;
            if (previewSlots.CurrentCount < PreviewConcurrency || posterSlots.CurrentCount < PosterConcurrency) {
                memoryTrimTimer.Start();
                return;
            }
            SkiaSharp.SKGraphics.PurgeResourceCache();
            await Task.Run(() => GC.Collect(GC.MaxGeneration, GCCollectionMode.Forced, blocking: true, compacting: true));
            if (!hidden) return;
            Host.TrimBackendMemory();
            await Task.Delay(250);
            if (!hidden) return;
            Platform.TrimWorkingSet(Environment.ProcessId);
            if (Host.BackendProcessId is { } backendId) Platform.TrimWorkingSet(backendId);
        };
        progressTimer.Tick += (_, _) => {
            if (activeButtons.Count == 0) { progressTimer.Stop(); return; }
            progressPhase = (progressPhase + 1) % 12;
            foreach (var progress in activeButtons.Values.Where(progress => progress.Fraction == null))
                PaintButtonProgress(progress.Button, progress.Workshop, null);
        };
        Closing += (_, e) => {
            if (Host.CanHide) { e.Cancel = true; Hide(); }
            else if (!Host.IsQuitting) { e.Cancel = true; _ = Host.Quit(); }
        };
        Closed += (_, _) => { cards.Dispose(); reloadTimer.Stop(); searchDelay.Stop(); memoryTrimTimer.Stop(); progressTimer.Stop(); noticeTimer.Stop(); };
        Activated += (_, _) => {
            if (started && tab == "local") _ = ReloadLibrary();
            TryShowStartupUpdate();
        };
        DragDrop.SetAllowDrop(this, true);
        AddHandler(DragDrop.DragOverEvent, (_, e) => e.DragEffects = e.DataTransfer.Contains(DataFormat.File) ? DragDropEffects.Copy : DragDropEffects.None);
        AddHandler(DragDrop.DropEvent, async (_, e) => {
            var files = e.DataTransfer.TryGetFiles()?.Select(file => file.TryGetLocalPath()).OfType<string>().ToArray() ?? [];
            if (files.Length > 0) await Import(files);
        });
    }

    Popup BuildSettings(Button anchor)
    {
        DeckDesign.StyleField(curve);
        curve.FontSize = 12; curve.MinHeight = 36; curve.Padding = new Thickness(11, 5);
        curve.HorizontalAlignment = HorizontalAlignment.Stretch;
        var description = Label("Automatically follows the music. Manual curves are optional.", 10);
        description.Foreground = Brush.Parse("#625D56");
        var panel = new StackPanel { Spacing = 14 };
        panel.Children.Add(SettingsSection(SwitchRow("Run on startup", "Start quietly in the tray", startup), 14));
        panel.Children.Add(SettingsSection(SwitchRow("Show NSFW Workshop items", "Include items with adult titles or tags", showWorkshopNsfw), 14));
        panel.Children.Add(SettingsSection(SwitchRow("Beat Sync", beatStatus, beat), 14));
        var beatPanel = new StackPanel { Spacing = 10, Children = {
            Label("SPEED CURVE", 10, true), curve, description, SliderRow("INTENSITY", intensity, "%"),
            SliderRow("TIMING", offset, " ms"), Label("If hits feel late, move right. If early, move left.", 10),
        } };
        panel.Children.Add(SettingsSection(beatPanel, 16));
        var updates = new StackPanel { Spacing = 10, Children = {
            FullAction("Check for updates", () => CheckUpdates(false)), hideUpdatePrompt,
        } };
        hideUpdatePrompt.FontSize = 12;
        hideUpdatePrompt.FontWeight = FontWeight.Bold;
        hideUpdatePrompt.Template = DeckDesign.UpdateCheckBoxTemplate;
        hideUpdatePrompt.Padding = new Thickness(0);
        hideUpdatePrompt.MinHeight = 16; hideUpdatePrompt.Height = 16;
        panel.Children.Add(SettingsSection(updates, 12));
        var unlock = FullAction("Unlock all", () => Run(async () => { await Call("stage", "unlock"); }));
        var clear = FullAction("Clear all", () => Run(async () => { await Call("stage", "clear"); }), Red);
        unlock.FontSize = clear.FontSize = 10;
        panel.Children.Add(unlock); panel.Children.Add(clear);
        startup.IsEnabled = beat.IsEnabled = OperatingSystem.IsWindows();
        startup.IsCheckedChanged += async (_, _) => { if (!settingOptions) await Run(async () => { await Call("startup-set", startup.IsChecked == true); }); };
        showWorkshopNsfw.IsCheckedChanged += async (_, _) => {
            if (!showWorkshopNsfw.IsEnabled) return;
            showWorkshopNsfw.IsEnabled = false;
            try {
                await Run(async () => ApplyWorkshopPreference((await Call("workshop-nsfw-set", showWorkshopNsfw.IsChecked == true)).ValueKind == JsonValueKind.True));
            } finally {
                showWorkshopNsfw.IsChecked = workshopShowNsfw;
                showWorkshopNsfw.IsEnabled = true;
            }
        };
        beat.IsCheckedChanged += async (_, _) => { if (!settingOptions) await Run(async () => {
            Host.SetAudio(beat.IsChecked == true, Id); await Call("beat-enabled-set", beat.IsChecked == true);
        }); };
        hideUpdatePrompt.IsCheckedChanged += async (_, _) => {
            if (!settingOptions) await SaveUpdatePreference(hideUpdatePrompt);
        };
        curve.SelectionChanged += (_, _) => {
            description.Text = curve.SelectedIndex switch {
                1 => "A smooth rise and fall around each beat.",
                2 => "A quick burst followed by slow motion.",
                3 => "A short hit with a hold between beats.",
                _ => "Automatically follows the music. Manual curves are optional.",
            };
            _ = SaveBeatOptions();
        };
        intensity.ValueChanged += (_, _) => _ = SaveBeatOptions();
        offset.ValueChanged += (_, _) => _ = SaveBeatOptions();
        var surface = new Border {
            Width = 320, Margin = new Thickness(0, 0, 5, 5), Background = DeckDesign.Dotted, BorderBrush = Ink,
            BorderThickness = new Thickness(3), CornerRadius = new CornerRadius(14), BoxShadow = DeckDesign.CardShadow,
            Padding = new Thickness(16), Child = new ScrollViewer {
                Content = panel, VerticalScrollBarVisibility = ScrollBarVisibility.Hidden, Padding = new Thickness(0, 0, 0, 4),
            },
        };
        return new Popup {
            Child = surface, PlacementTarget = anchor, Placement = PlacementMode.BottomEdgeAlignedRight,
            HorizontalOffset = 5, VerticalOffset = 10, ShouldUseOverlayLayer = true,
            IsLightDismissEnabled = true, OverlayDismissEventPassThrough = true,
        };
    }

    async Task ToggleSettings()
    {
        settingsPopup.MaxHeight = Math.Max(100, Bounds.Height - 120);
        settingsPopup.IsOpen = !settingsPopup.IsOpen;
        if (settingsPopup.IsOpen) await Run(ReadSettings);
    }

    static Button FullAction(string label, Func<Task> action, IBrush? brush = null)
    {
        var button = Action(label, action, brush);
        button.HorizontalAlignment = HorizontalAlignment.Stretch;
        button.FontSize = 11;
        return button;
    }

    static Border SettingsSection(Control child, int padding) => new() {
        Child = child, BorderBrush = Ink, BorderThickness = new Thickness(0, 0, 0, 2), Padding = new Thickness(0, 0, 0, padding),
    };

    static Control SwitchRow(string title, string hint, CheckBox toggle) => SwitchRow(title, Label(hint, 10), toggle);

    static Control SwitchRow(string title, TextBlock detail, CheckBox toggle)
    {
        toggle.Template = DeckDesign.SwitchTemplate;
        toggle.Cursor = new Cursor(StandardCursorType.Hand);
        Avalonia.Automation.AutomationProperties.SetName(toggle, title);
        detail.Foreground = Brush.Parse("#625D56");
        var copy = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Spacing = 4, Children = { Label(title, 12, true), detail } };
        copy.PointerPressed += (_, e) => { if (toggle.IsEnabled && e.GetCurrentPoint(copy).Properties.IsLeftButtonPressed) toggle.IsChecked = toggle.IsChecked != true; };
        var row = new Grid { ColumnDefinitions = new ColumnDefinitions("*,56"), MinHeight = 40, Children = { copy, toggle } };
        Grid.SetColumn(toggle, 1);
        return row;
    }

    static Control SliderRow(string title, Slider slider, string unit)
    {
        slider.Template = DeckDesign.SettingsSliderTemplate;
        slider.Height = slider.MinHeight = 16;
        slider.Cursor = new Cursor(StandardCursorType.Hand);
        var value = Label("", 10, true);
        value.HorizontalAlignment = HorizontalAlignment.Right;
        void Paint() => value.Text = $"{slider.Value:0}{unit}";
        slider.ValueChanged += (_, _) => Paint();
        Paint();
        Avalonia.Automation.AutomationProperties.SetName(slider, title);
        var row = new Grid { ColumnDefinitions = new ColumnDefinitions("*,Auto"), Children = { Label(title, 10, true), value } };
        Grid.SetColumn(value, 1);
        return new StackPanel { Spacing = 10, Children = { row, slider } };
    }

    async Task SaveBeatOptions()
    {
        if (settingOptions || curve.SelectedIndex < 0) return;
        await Run(async () => { await Call("beat-settings-set", new { curve = new[] { "auto", "hero", "bullet", "jump" }[curve.SelectedIndex],
            intensity = intensity.Value / 100, offset = offset.Value }); });
    }

    async Task ReadSettings()
    {
        var config = await Call("beat-settings-get");
        settingOptions = true;
        try {
            curve.SelectedIndex = Array.IndexOf(new[] { "auto", "hero", "bullet", "jump" }, config.Text("curve"));
            intensity.Value = Math.Round(config.Number("intensity", .9) * 100);
            offset.Value = config.Number("offset");
            hideUpdatePrompt.IsChecked = (await Call("app-updates", "preference")).ValueKind == JsonValueKind.True;
            if (OperatingSystem.IsWindows()) {
                startup.IsChecked = (await Call("startup-get")).ValueKind == JsonValueKind.True;
                beat.IsChecked = (await Call("beat-enabled-get")).ValueKind == JsonValueKind.True;
                if (beat.IsChecked == true) Host.SetAudio(true, Id);
            }
        } finally { settingOptions = false; }
    }

    void ApplyWorkshopPreference(bool showNsfw)
    {
        if (workshopShowNsfw == showNsfw) return;
        workshopShowNsfw = showNsfw;
        if (tab == "workshop") _ = StartWorkshop();
    }

    internal override void Load()
    {
        if (started) return;
        started = true;
        cards.SetActive(IsVisible && !hidden);
        reloadTimer.Start();
        _ = ReloadLibrary();
        _ = Run(ReadSettings);
        _ = Run(async () => {
            try {
                ApplyWorkshopPreference((await Call("workshop-nsfw-get")).ValueKind == JsonValueKind.True);
            } finally {
                showWorkshopNsfw.IsChecked = workshopShowNsfw;
                showWorkshopNsfw.IsEnabled = true;
            }
        });
        if (!Host.Testing && IsVisible) _ = CheckUpdates(true);
    }

    internal override void Receive(string channel, JsonElement value)
    {
        switch (channel) {
            case "library-hidden":
                hidden = value.ValueKind == JsonValueKind.True;
                cards.SetActive(!hidden && tab != "tools");
                if (hidden) { ReleaseToolPreview(); ScheduleMemoryTrim(); }
                else if (started && !Host.Testing) _ = CheckUpdates(true);
                break;
            case "dancers-changed": stage.Text = value.Items().Count().ToString(); break;
            case "beat-state":
                double bpm = value.Number("bpm");
                beatStatus.Text = !value.Flag("enabled") ? "Match movement to system audio"
                    : bpm > 0 ? $"{bpm:0} BPM" : "Listening for rhythm…";
                break;
            case "native-error": Status(value.GetString() ?? "Playback failed."); break;
            case "prepare-progress":
                UpdateActiveButton(value.Text("id"), value.Number("progress"));
                break;
            case "download-progress": {
                string itemId = value.Text("id"), message = value.Text("message");
                if (downloadProgress.TryGetValue(itemId, out var download)) download.Detail.Text = message;
                var match = System.Text.RegularExpressions.Regex.Match(message, @"(\d+(?:\.\d+)?)%");
                UpdateActiveButton(itemId, match.Success && double.TryParse(match.Groups[1].Value, out var percent) ? percent / 100 : null);
                break;
            }
            case "workshop-updated":
                var options = value.Value("options");
                if (tab == "workshop" && options.Flag("showNsfw") == workshopShowNsfw &&
                    options.Text("query") == Query && options.Text("sort") == Sort && requestedPages.Contains(options.Int("page")))
                    ApplyWorkshopPage(options.Int("page"), value.Value("result"));
                break;
            case "media-tool-progress": ShowToolProgress(value); break;
        }
    }

    internal void Status(string message)
    {
        if (message.Length == 0) { ClearStatus(); return; }
        noticeText.Text = message;
        noticeText.IsVisible = true;
        UpdateNoticeVisibility();
        noticeTimer.Stop();
        if (!notice.IsPointerOver) noticeTimer.Start();
    }

    void DismissNotice()
    {
        downloadNoticesDismissed = true;
        ClearStatus();
    }

    void ClearStatus()
    {
        noticeTimer.Stop();
        noticeText.IsVisible = false;
        UpdateNoticeVisibility();
    }

    internal void BeginDownloadNotice(string id, string name)
    {
        var detail = Label("Connecting to your Steam client…", 13);
        var row = new StackPanel { Spacing = 3, Children = { Label(name, 13, true), detail } };
        downloadProgress.Add(id, (row, detail));
        downloadNotices.Children.Add(row);
        downloadNoticesDismissed = false;
        UpdateNoticeVisibility();
    }

    internal void EndDownloadNotice(string id)
    {
        if (downloadProgress.Remove(id, out var entry)) downloadNotices.Children.Remove(entry.Row);
        UpdateNoticeVisibility();
    }

    void UpdateNoticeVisibility()
    {
        downloadNotices.IsVisible = !downloadNoticesDismissed && downloadProgress.Count > 0;
        notice.IsVisible = noticeText.IsVisible || downloadNotices.IsVisible;
    }

    void SetWorkshopStatus(string message, bool loading = false)
    {
        workshopStatus.Text = message;
        workshopStatus.IsVisible = message.Length != 0;
        workshopLoading.IsVisible = loading;
    }
    void ScheduleMemoryTrim() { memoryTrimTimer.Stop(); memoryTrimTimer.Start(); }
    void UpdateActiveButton(string id, double? fraction)
    {
        if (!activeButtons.TryGetValue(id, out var current)) return;
        if (fraction is { } value) fraction = Math.Clamp(value, 0, 1);
        activeButtons[id] = (current.Button, current.Workshop, fraction);
        PaintButtonProgress(current.Button, current.Workshop, fraction);
        if (activeButtons.Values.Any(progress => progress.Fraction == null)) progressTimer.Start();
        else progressTimer.Stop();
    }

    void PaintButtonProgress(Button button, bool workshopItem, double? fraction)
    {
        string title = workshopItem ? "DOWNLOADING" : "PREPARING";
        button.Content = fraction is { } value ? $"{title} {value:P0}" : $"{title}…";
        if (fraction is { } progress) {
            if (progress >= 1) button.Background = Brush.Parse("#8BD236");
            else {
                var gradient = new LinearGradientBrush {
                    StartPoint = new RelativePoint(0, 0, RelativeUnit.Relative),
                    EndPoint = new RelativePoint(1, 0, RelativeUnit.Relative),
                };
                gradient.GradientStops.Add(new GradientStop(Color.Parse("#8BD236"), 0));
                gradient.GradientStops.Add(new GradientStop(Color.Parse("#8BD236"), progress));
                gradient.GradientStops.Add(new GradientStop(Color.Parse("#EAE5DB"), progress));
                gradient.GradientStops.Add(new GradientStop(Color.Parse("#EAE5DB"), 1));
                button.Background = gradient;
            }
        } else {
            var stops = new GradientStops();
            for (int i = 0; i <= 12; i++) {
                var color = (i + progressPhase) % 2 == 0 ? Color.Parse("#C7FB65") : Color.Parse("#EAE5DB");
                stops.Add(new GradientStop(color, i / 12d));
            }
            button.Background = new LinearGradientBrush {
                StartPoint = new RelativePoint(0, 0, RelativeUnit.Relative),
                EndPoint = new RelativePoint(1, 0, RelativeUnit.Relative),
                GradientStops = stops,
            };
        }
    }

    async Task Run(Func<Task> work)
    {
        try { await work(); }
        catch (OperationCanceledException) { }
        catch (Exception error) { Status(error.Message); }
    }

    internal async Task SetTab(string value)
    {
        if (tab == value) return;
        cards.SetActive(false);
        if (tab == "tools") ReleaseToolPreview();
        tab = value;
        foreach (var (key, button) in tabs) button.Background = key == tab ? DeckDesign.ActiveTab : Pale;
        searchDelay.Stop();
        search.Text = "";
        toolbar.IsVisible = value != "tools";
        workshopActions.IsVisible = value == "workshop";
        PaintSelection();
        ClearStatus();
        SetWorkshopStatus("");
        if (value == "tools") { content.Content = BuildTools(); return; }
        content.Content = librarySurface;
        emptyLibrary.IsVisible = false;
        cards.SetItems([], true);
        cards.SetActive(!hidden);
        if (value == "local") { PaintLocal(true); await ReloadLibrary(); }
        else { searchDelay.Stop(); await StartWorkshop(); }
    }

    async Task ReloadLibrary()
    {
        if (libraryBusy) return;
        libraryBusy = true;
        try { await Run(async () => SetLibrary(await Call("library"))); }
        finally { libraryBusy = false; }
    }

    void SetLibrary(JsonElement result)
    {
        local = result.Items().Select(item => ReadCard(item, false)).ToArray();
        selected.IntersectWith(local.Select(item => item.Id));
        PaintSelection();
        if (tab == "local") PaintLocal(false);
    }

    void PaintLocal(bool reset)
    {
        var items = local.Where(item => item.Name.Contains(Query, StringComparison.OrdinalIgnoreCase)).ToArray();
        emptyLibrary.IsVisible = items.Length == 0;
        cards.SetItems(items, reset);
    }
    void PaintSelection()
    {
        libraryActions.IsVisible = tab == "local" && selected.Count != 0;
        removeSelected.IsVisible = clearSelection.IsVisible = selected.Count != 0;
        removeSelected.Content = $"Delete selected ({selected.Count})";
    }

    Task ClearSelection()
    {
        selected.Clear();
        cards.Reload();
        PaintSelection();
        return Task.CompletedTask;
    }
    string Query => search.Text?.Trim() ?? "";
    string Sort => sort.SelectedIndex == 1 ? "popular" : "recent";

    static CardItem ReadCard(JsonElement item, bool steam)
    {
        int subscribers = item.Int("subscribers", -1);
        double bytes = item.Number("bytes");
        string stats = subscribers < 0 ? "" : $"{subscribers:N0} subscribers";
        if (bytes > 0) stats += $"{(stats.Length == 0 ? "" : " · ")}{bytes / 1048576:0.0} MB";
        return new CardItem(item.Text("id"), item.Text(steam ? "title" : "name"), item.Text("format"),
            item.Text(steam ? "preview" : "url"), stats, steam);
    }

    async Task StartWorkshop()
    {
        feed++;
        loadingPage = 0; workshopError = false; retryWorkshop.IsVisible = false; requestedPages.Clear(); workshop.Clear();
        cards.SetItems([], true);
        await NextWorkshopPage();
    }

    async Task NextWorkshopPage()
    {
        if (hidden || loadingPage != 0 || workshopError || tab != "workshop") return;
        if (workshop.Count > 0 && !workshop.Values.Last().Flag("hasMore")) return;
        int page = workshop.Count == 0 ? 1 : workshop.Keys.Last() + 1;
        int generation = feed;
        string query = Query, order = Sort;
        try {
            if (page == 1) SetWorkshopStatus("Loading Workshop…", loading: true);
            while (!hidden) {
                loadingPage = page;
                requestedPages.Add(page);
                JsonElement result = await Call("workshop-search", new { query, page, sort = order, showNsfw = workshopShowNsfw });
                if (feed != generation || tab != "workshop" || query != Query || order != Sort) return;
                if (!workshop.ContainsKey(page)) ApplyWorkshopPage(page, result);
                var current = workshop[page];
                if (current.Value("items").Items().Any() || !current.Flag("hasMore")) break;
                page++;
            }
        } catch (Exception error) { if (feed == generation && tab == "workshop") { workshopError = true; SetWorkshopStatus(error.Message); retryWorkshop.IsVisible = true; } }
        finally { if (feed == generation) loadingPage = 0; }
    }

    void ApplyWorkshopPage(int page, JsonElement result)
    {
        workshop[page] = result.Clone();
        var visible = workshop.Values.SelectMany(item => item.Value("items").Items()).Select(item => ReadCard(item, true)).DistinctBy(item => item.Id).ToArray();
        cards.SetItems(visible);
        if (!workshopError) {
            bool searching = visible.Length == 0 && workshop.Values.Last().Flag("hasMore");
            SetWorkshopStatus(visible.Length > 0 ? "" : searching ? "Loading Workshop…" : "No Workshop items found.", loading: searching);
        }
    }

    async Task ImportFiles()
    {
        await Run(async () => {
            var files = await StorageProvider.OpenFilePickerAsync(new FilePickerOpenOptions { Title = "Import animations", AllowMultiple = true,
                FileTypeFilter = [new FilePickerFileType("Animations and videos") { Patterns = ["*.gif", "*.apng", "*.webp", "*.png", "*.mp4", "*.webm", "*.m4v"] }] });
            if (files.Count > 0) await Import(files.Select(file => file.TryGetLocalPath()).OfType<string>().ToArray());
        });
    }

    async Task Import(string[] files)
    {
        await Run(async () => {
            var result = await Call("library-import-media", (object)files);
            await SetTab("local"); await ReloadLibrary();
            Status($"Imported {result.Int("imported")} · Skipped {result.Int("skipped")}");
        });
    }

    async Task DeleteSelected()
    {
        var ids = selected.ToArray();
        if (ids.Length == 0 || await Prompt("Delete from library", $"Move {ids.Length} selected files to the Recycle Bin?", "Delete", danger: true) == null) return;
        await Run(async () => {
            try { foreach (string id in ids) await Call("library-delete", id); }
            finally { await ReloadLibrary(); }
        });
    }

    async Task Download(CardItem item)
    {
        BeginDownloadNotice(item.Id, item.Name);
        JsonElement result;
        try { result = await Call("download-item", item.Id); }
        finally { EndDownloadNotice(item.Id); }
        Status($"Downloaded {result.Int("count")} animations.");
        await ReloadLibrary();
    }

    CardVisual CreateCard(CardItem item)
    {
        var image = new Image { Margin = new Thickness(10), Stretch = Stretch.Uniform, Height = CompactCards ? 92 : 170 };
        var formatText = Label(item.Format.ToUpperInvariant(), 10);
        formatText.FontFamily = new FontFamily("Consolas, monospace");
        var formatBadge = new Border {
            Child = formatText, Background = DeckDesign.Yellow, BorderBrush = Ink, BorderThickness = new Thickness(1),
            Padding = new Thickness(5, 3), HorizontalAlignment = HorizontalAlignment.Left,
        };
        formatBadge.IsVisible = !string.IsNullOrWhiteSpace(item.Format);
        var fpsText = Label("", 10);
        fpsText.FontFamily = new FontFamily("Consolas, monospace");
        fpsText.Foreground = Pale;
        var fpsBadge = new Border {
            Child = fpsText, Background = Ink, BorderBrush = Ink, BorderThickness = new Thickness(1),
            Padding = new Thickness(5, 3), HorizontalAlignment = HorizontalAlignment.Left,
        };
        fpsBadge.IsVisible = false;
        var metadata = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 5, Children = { formatBadge, fpsBadge } };
        var preview = new Border { Background = DeckDesign.Preview, BorderBrush = Ink, BorderThickness = new Thickness(0, 0, 0, 3),
            Height = CompactCards ? 100 : 200, ClipToBounds = true, Child = image };
        preview.SizeChanged += (_, _) => image.Width = preview.Bounds.Width * .9;
        DockPanel.SetDock(preview, Dock.Top);
        var name = Label(item.Name, strong: true); name.TextTrimming = TextTrimming.CharacterEllipsis; name.TextWrapping = TextWrapping.NoWrap;
        name.FontSize = 15;
        ToolTip.SetTip(name, item.Name);
        var heading = new Grid { ColumnDefinitions = new ColumnDefinitions("*,Auto,Auto"), ColumnSpacing = 8 };
        var identity = new StackPanel { Spacing = 5, Children = { name, metadata } };
        Grid.SetColumn(identity, 0); heading.Children.Add(identity);
        var stats = Label(item.Stats, 10);
        stats.FontFamily = new FontFamily("Consolas, monospace");
        stats.Foreground = Brush.Parse("#625D56");
        stats.IsVisible = item.Stats.Length > 0;
        Button? progressButton = null;
        var primary = Action(item.Workshop ? "Download" : "Add to desktop", async () => await Run(async () => {
            if (!busyItems.Add(item.Id)) return;
            var button = progressButton;
            if (button == null) return;
            activeButtons[item.Id] = (button, item.Workshop, null);
            button.Classes.Add("busy");
            PaintButtonProgress(button, item.Workshop, null);
            button.IsEnabled = false;
            progressTimer.Start();
            try { if (item.Workshop) await Download(item); else await Call("spawn", item.Id); }
            finally {
                activeButtons.Remove(item.Id); busyItems.Remove(item.Id);
                button.Classes.Remove("busy");
                button.IsEnabled = OperatingSystem.IsWindows();
                button.Content = item.Workshop ? "DOWNLOAD" : "ADD TO DESKTOP";
                button.Background = Green;
                if (activeButtons.Count == 0) progressTimer.Stop();
            }
        }), Green);
        progressButton = primary;
        primary.HorizontalAlignment = HorizontalAlignment.Stretch; primary.HorizontalContentAlignment = HorizontalAlignment.Center;
        primary.FontSize = 11; primary.MinHeight = 39; primary.Padding = new Thickness(15, 11);
        var border = new Border { Background = DeckDesign.Dotted, BorderBrush = Ink,
            BorderThickness = new Thickness(3), BoxShadow = DeckDesign.CardShadow };
        void PaintCardSelection() {
            bool isSelected = selected.Contains(item.Id);
            border.BorderBrush = isSelected ? Brush.Parse("#235315") : Ink;
            border.BoxShadow = isSelected ? BoxShadows.Parse("5 5 0 #235315") : DeckDesign.CardShadow;
        }
        if (!item.Workshop) {
            primary.IsEnabled = OperatingSystem.IsWindows();
            var menu = new ContextMenu();
            void Menu(string title, Func<Task> action) { var entry = new MenuItem { Header = title }; entry.Click += async (_, _) => await Run(action); menu.Items.Add(entry); }
            Menu("Character controls", async () => { await Call("library-configure", item.Id); });
            Menu("Rename", async () => {
                var newName = await Prompt("Rename character", "Enter a new name.", "Save", item.Name);
                if (!string.IsNullOrWhiteSpace(newName)) { await Call("library-rename", item.Id, newName); await ReloadLibrary(); }
            });
            if (OperatingSystem.IsWindows()) Menu("Delete", async () => {
                if (await Prompt("Delete from library", $"Move {item.Name} to the Recycle Bin?", "Delete", danger: true) != null) { await Call("library-delete", item.Id); await ReloadLibrary(); }
            });
            var more = MenuAction(DeckDesign.MoreIcon(), "Animation options", () => Task.CompletedTask);
            ToolTip.SetTip(more, "Animation options");
            more.ContextMenu = menu;
            more.Click += (_, _) => menu.Open(more);
            Grid.SetColumn(more, 2); heading.Children.Add(more);
            var select = new CheckBox {
                IsChecked = selected.Contains(item.Id), Width = 26, Height = 26,
                MinWidth = 26, MinHeight = 26, VerticalAlignment = VerticalAlignment.Top,
            };
            select.Template = DeckDesign.CardCheckBoxTemplate;
            ToolTip.SetTip(select, "Select " + item.Name);
            select.IsCheckedChanged += (_, _) => {
                if (select.IsChecked == true) selected.Add(item.Id); else selected.Remove(item.Id);
                PaintSelection();
                PaintCardSelection();
            };
            Grid.SetColumn(select, 1); heading.Children.Add(select);
        } else {
            primary.IsEnabled = OperatingSystem.IsWindows();
            var view = new MenuItem { Header = "View on Steam" };
            view.Click += async (_, _) => await Run(async () => { await Call("workshop-open", item.Id); });
            border.ContextMenu = new ContextMenu { Items = { view } };
        }
        var body = new StackPanel { Margin = new Thickness(CompactCards ? 8 : 14, CompactCards ? 4 : 14),
            Children = { heading, stats, primary } };
        stats.Margin = new Thickness(0, 8, 0, 0);
        primary.Margin = new Thickness(0, CompactCards ? 2 : 12, 0, 0);
        var dock = new DockPanel { Children = { preview, body } };
        border.Child = dock;
        PaintCardSelection();
        var card = new CardVisual(item, border, preview, image);
        if (!item.Workshop) _ = LoadPoster(card);
        _ = LoadPreview(card, formatText, formatBadge, fpsText, fpsBadge);
        return card;
    }

    async Task LoadPoster(CardVisual card)
    {
        var token = card.Stop.Token;
        try {
            await posterSlots.WaitAsync(token);
            try {
                if (card.Preview != null) return;
                string? source = Uri.TryCreate(card.Item.Preview, UriKind.Absolute, out var url) && url.IsFile ? url.LocalPath : null;
                PreviewImage? poster = null;
                if (source != null && card.Item.Format is "GIF" or "APNG" or "PNG" or "WEBP")
                    poster = await PreviewImage.OpenLocal(source, token, animate: false);
                if (poster == null && card.Preview == null && !token.IsCancellationRequested) {
                    var cached = (await Call("media-poster", card.Item.Id)).FilePath();
                    token.ThrowIfCancellationRequested();
                    if (cached != null && card.Preview == null)
                        poster = await PreviewImage.OpenLocal(cached, token, animate: false);
                }
                if (poster != null) {
                    if (card.Preview != null || token.IsCancellationRequested) poster.Dispose();
                    else {
                        card.ShowPreview(poster);
                        StylePreview(card, poster);
                    }
                }
            } finally { posterSlots.Release(); }
        } catch (OperationCanceledException) { }
        catch (Exception error) { if (!token.IsCancellationRequested && card.Preview == null) ToolTip.SetTip(card.Control, error.Message); }
    }

    static void StylePreview(CardVisual card, PreviewImage preview)
    {
        if (card.Styled || preview.Colors() is not { } tone) return;
        card.Frame.Background = DeckDesign.Checker(tone.Light, tone.Dark, 24);
        if (tone.Scale > 1) card.Image.RenderTransform = new ScaleTransform(tone.Scale, tone.Scale);
        card.Styled = true;
    }

    async Task LoadPreview(CardVisual card, TextBlock formatText, Border formatBadge, TextBlock fpsText, Border fpsBadge)
    {
        var token = card.Stop.Token;
        try {
            await previewSlots.WaitAsync(token);
            bool workshopSlot = false, slotTransferred = false;
            try {
                PreviewImage? preview;
                if (card.Item.Workshop) {
                    if (Host.Testing && Uri.TryCreate(card.Item.Preview, UriKind.Absolute, out var fixture) && fixture.IsFile) {
                        workshopSlot = await workshopAnimationSlots.WaitAsync(0, token);
                        preview = await PreviewImage.OpenLocal(fixture.LocalPath, token, workshopSlot);
                    }
                    else {
                        workshopSlot = await workshopAnimationSlots.WaitAsync(0, token);
                        preview = await PreviewImage.OpenRemote(card.Item.Preview, token, workshopSlot);
                    }
                }
                else {
                    var media = await Call("media-source", card.Item.Id, true, PreviewImage.Edge);
                    token.ThrowIfCancellationRequested();
                    string? path = media.Value("url").FilePath();
                    preview = path == null ? null : await PreviewImage.OpenLocal(path, token);
                    var timing = media.Value("sourceTiming");
                    var fps = timing.Number("rate");
                    var format = media.Text("originalFormat");
                    if (!string.IsNullOrWhiteSpace(format)) {
                        formatText.Text = format.ToUpperInvariant();
                        formatBadge.IsVisible = true;
                    }
                    if (fps > 0) {
                        fpsText.Text = $"{fps:0.##} FPS{(timing.Flag("average") ? " AVG" : "")}";
                        fpsBadge.IsVisible = true;
                    } else if (media.Int("frameCount") == 1) {
                        fpsText.Text = "STILL IMAGE";
                        fpsBadge.IsVisible = true;
                    }
                }
                if (preview == null) return;
                if (token.IsCancellationRequested) { preview.Dispose(); return; }
                if (workshopSlot && preview.Animated) {
                    card.ReleaseAnimationSlot = () => { workshopAnimationSlots.Release(); };
                    slotTransferred = true;
                }
                card.ShowPreview(preview);
                if (!card.Item.Workshop) StylePreview(card, preview);
                if (preview.Animated) cards.StartAnimation();
            } finally {
                if (workshopSlot && !slotTransferred) workshopAnimationSlots.Release();
                previewSlots.Release();
            }
        } catch (OperationCanceledException) { }
        catch (Exception error) { if (!token.IsCancellationRequested) ToolTip.SetTip(card.Control, error.Message); }
    }
}
