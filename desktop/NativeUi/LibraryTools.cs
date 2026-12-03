using System.Runtime.InteropServices;
using System.Text.Json;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Layout;
using Avalonia.Media;
using Avalonia.Media.Imaging;
using Avalonia.Platform;

namespace DanceDeck.NativeUi;

internal sealed partial class LibraryWindow
{
    readonly Dictionary<string, (TextBlock Status, ProgressBar Progress, Button Cancel)> toolProgress = [];
    readonly HashSet<string> toolJobs = [];
    readonly Image toolImage = new() { Height = 160, Stretch = Stretch.Uniform, IsVisible = false };
    Border? setupPanel;
    StackPanel? backgroundFields;
    ComboBox? selectedModel;
    TextBlock? modelSize;
    Button? updateDownloader;
    WriteableBitmap? toolBitmap;
    ScrollViewer? tools;
    internal Window? ToolDialog { get; private set; }

    Control BuildTools()
    {
        if (tools != null) return tools;
        var model = new ComboBox { ItemsSource = new[] { "General (BiRefNet Lite)", "Detailed (BEN2)", "Anime (IS-Net)" }, SelectedIndex = 0 };
        selectedModel = model;
        var mode = new ComboBox { ItemsSource = new[] { "Transparent WebM", "Transparent APNG", "Solid color MP4", "Image background MP4", "Video background MP4" }, SelectedIndex = 0 };
        var speed = new ComboBox { ItemsSource = new[] { "Quality", "Fast" }, SelectedIndex = 0 };
        var stripes = new CheckBox { Content = "Remove moving diagonal stripes" };
        var color = new TextBox { Text = "#00FF00", IsVisible = false, Width = 70 };
        string[] modelIds = ["general", "ben2", "anime"], modes = ["transparent", "apng", "color", "image", "video"];
        var backgroundFiles = new Dictionary<string, string>();
        var sourceName = Label("No video selected", 13);
        var replacement = Label("");
        foreach (var picker in new[] { model, mode, speed }) DeckDesign.StyleField(picker);
        model.FontSize = 12; model.MinHeight = 36; model.HorizontalAlignment = HorizontalAlignment.Stretch;
        DeckDesign.StyleField(color);
        DeckDesign.StyleCheckBox(stripes);
        modelSize = Label("Download the 192 MB model once to use it offline.", 13);
        setupPanel = new Border {
            Background = Brush.Parse("#F5F0E6"), CornerRadius = new CornerRadius(10),
            Padding = new Thickness(16, 15, 16, 17),
            Child = new StackPanel { Spacing = 10 },
        };
        var setup = Action("Download & set up", () => ToolRun("background", async () => {
            var result = await Call("media-tool", "setup", modelIds[model.SelectedIndex]);
            await RefreshToolStatus(result);
            return result;
        }), Green);
        setup.HorizontalAlignment = HorizontalAlignment.Left;
        setup.FontSize = 11; setup.MinHeight = 42;
        ((StackPanel)setupPanel.Child!).Children.Add(modelSize);
        ((StackPanel)setupPanel.Child!).Children.Add(setup);
        backgroundFields = new StackPanel { Spacing = 14, IsVisible = false };
        var replacementRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10, IsVisible = false };
        var process = Action("Remove background", () => ToolRun("background", async () => await Call("media-tool", "process", new {
            mode = modes[mode.SelectedIndex], color = color.Text, cleanStripes = stripes.IsChecked == true,
            modelId = modelIds[model.SelectedIndex], speed = speed.SelectedIndex == 1 ? "fast" : "quality",
        })), Green);
        process.IsEnabled = false;
        void SyncBackground() {
            var selected = mode.SelectedIndex >= 0 ? modes[mode.SelectedIndex] : "transparent";
            bool needsReplacement = selected is "image" or "video";
            color.IsVisible = selected == "color";
            replacementRow.IsVisible = needsReplacement;
            replacement.Text = backgroundFiles.GetValueOrDefault(selected, $"No background {selected} selected");
            process.IsEnabled = backgroundFiles.ContainsKey("source") && (!needsReplacement || backgroundFiles.ContainsKey(selected));
            sourceName.Text = backgroundFiles.GetValueOrDefault("source", "No video selected");
        }
        var sourcePick = Action("Choose video", async () => await Run(async () => {
            var file = await Call("media-tool", "pick", "source");
            if (file.ValueKind == JsonValueKind.String) { sourceName.Text = file.GetString(); backgroundFiles["source"] = sourceName.Text!; SyncBackground(); }
        }));
        var sourceFile = new Border {
            Background = Brush.Parse("#F5F0E6"), BorderBrush = Brush.Parse("#AAA093"),
            BorderThickness = new Thickness(2), Padding = new Thickness(10),
            Child = new WrapPanel { Orientation = Orientation.Horizontal, Children = { sourcePick, sourceName } },
        };
        var pickReplacement = Action("Choose background", async () => await Run(async () => {
            var key = modes[mode.SelectedIndex];
            var name = await Call("media-tool", "pick", key);
            if (name.ValueKind == JsonValueKind.String) { replacement.Text = backgroundFiles[key] = name.GetString()!; SyncBackground(); }
        }));
        replacementRow.Children.Add(pickReplacement); replacementRow.Children.Add(replacement);
        var options = new Grid {
            ColumnDefinitions = new ColumnDefinitions("*,*"), ColumnSpacing = 14,
            Children = {
                new StackPanel { Spacing = 7, Children = { Label("Output background", 13, true), mode, color, replacementRow } },
                new StackPanel { Spacing = 7, Children = { Label("Processing", 13, true), speed } },
            },
        };
        Grid.SetColumn(options.Children[1], 1);
        mode.SelectionChanged += (_, _) => SyncBackground();
        backgroundFields.Children.Add(sourceFile);
        backgroundFields.Children.Add(options);
        backgroundFields.Children.Add(stripes);
        backgroundFields.Children.Add(process);
        backgroundFields.Children.Add(toolImage);
        AddToolProgress(backgroundFields, "background");

        var download = new StackPanel { Spacing = 13 };
        var link = new TextBox { Watermark = "https://…", MinHeight = 42 };
        DeckDesign.StyleField(link);
        var downloadStatus = Label("Save a YouTube video, Short, or public Instagram video as an MP4. The first download sets up yt-dlp and uses the included FFmpeg.", 14);
        downloadStatus.TextWrapping = TextWrapping.Wrap;
        updateDownloader = Action("Update downloader", () => ToolRun("download", async () => {
            var result = await Call("media-tool", "update");
            await RefreshToolStatus(result);
            return result;
        }));
        updateDownloader.IsVisible = false;
        var downloadButton = Action("Download MP4", () => ToolRun("download", async () => await Call("media-tool", "download", link.Text ?? "")), Green);
        download.Children.Add(downloadStatus);
        download.Children.Add(Label("Video link", 13, true));
        download.Children.Add(link);
        download.Children.Add(downloadButton);
        downloadButton.FontSize = 11; downloadButton.MinHeight = 42;
        download.Children.Add(updateDownloader);
        AddToolProgress(download, "download");

        var layout = new Grid { ColumnDefinitions = new ColumnDefinitions("*,*"), ColumnSpacing = 22 };
        var modelField = Labeled("AI model", model);
        var backgroundCard = ToolCard("Background remover", new StackPanel {
            Spacing = 18,
            Children = {
                modelField,
                DashedPanel(setupPanel, "#8A8075"),
                backgroundFields,
            },
        });
        modelField.HorizontalAlignment = HorizontalAlignment.Left;
        backgroundCard.SizeChanged += (_, _) => {
            double innerWidth = backgroundCard.Bounds.Width - 48;
            modelField.Width = Math.Max(0, innerWidth >= 390 ? (innerWidth - 14) / 2 : innerWidth);
        };
        var downloadCard = ToolCard("Video downloader", download);
        Grid.SetColumn(backgroundCard, 0); Grid.SetColumn(downloadCard, 1);
        layout.Children.Add(backgroundCard); layout.Children.Add(downloadCard);
        var downloads = Action("Open Downloads", () => Run(async () => { await Call("media-tool", "downloads"); }));
        downloads.FontSize = 11; downloads.MinHeight = 42;
        var pageHeader = new Grid { ColumnDefinitions = new ColumnDefinitions("*,Auto"), Margin = new Thickness(0, 30, 0, 0) };
        var toolsTitle = Label("Tools", 34, true);
        pageHeader.Children.Add(toolsTitle);
        Grid.SetColumn(downloads, 1); pageHeader.Children.Add(downloads);
        var page = new StackPanel { Spacing = 22, Children = { pageHeader, layout } };
        if (!OperatingSystem.IsWindows()) { layout.IsEnabled = false; Status("Media tools currently require Windows."); }
        model.SelectionChanged += (_, _) => {
            if (modelSize != null) {
                int[] sizes = [192, 223, 176];
                modelSize.Text = $"Download the {sizes[Math.Clamp(model.SelectedIndex, 0, 2)]} MB model once to use it offline.";
            }
            _ = RefreshToolStatus();
        };
        _ = RefreshToolStatus();
        tools = new ScrollViewer {
            Content = page, Margin = new Thickness(0, 0, -5, 0), Padding = new Thickness(0, 0, 5, 24),
            VerticalScrollBarVisibility = Avalonia.Controls.Primitives.ScrollBarVisibility.Hidden,
        };
        return tools;
    }

    static Grid DashedPanel(Border surface, string stroke, double radius = 10, double thickness = 2)
    {
        var outline = new Avalonia.Controls.Shapes.Rectangle {
            RadiusX = radius, RadiusY = radius, Stroke = Brush.Parse(stroke), StrokeThickness = thickness,
            StrokeDashArray = [2, 2], IsHitTestVisible = false,
        };
        var panel = new Grid { Children = { surface, outline } };
        panel.Bind(IsVisibleProperty, surface.GetObservable(IsVisibleProperty));
        return panel;
    }

    static Control Labeled(string title, Control field) => new StackPanel {
        Spacing = 7, Children = { Label(title, 13, true), field },
    };

    static Control ToolCard(string title, Control content)
    {
        var heading = Label(title, 21, true);
        var body = new StackPanel { Spacing = 12, Children = { heading, content } };
        return new Border {
            Background = DeckDesign.Dotted, BorderBrush = DeckDesign.Ink, BorderThickness = new Thickness(2),
            CornerRadius = new CornerRadius(14), BoxShadow = DeckDesign.Shadow, Padding = new Thickness(22),
            Child = body, Margin = new Thickness(0, 0, 0, 6),
        };
    }

    async Task<JsonElement> RefreshToolStatus(JsonElement? known = null)
    {
        var result = known ?? await Call("media-tool", "status");
        var readiness = result.Value("modelReady");
        string modelId = new[] { "general", "ben2", "anime" }[Math.Clamp(selectedModel?.SelectedIndex ?? 0, 0, 2)];
        bool ready = readiness.ValueKind == JsonValueKind.Object
            && readiness.TryGetProperty(modelId, out var model)
            && model.ValueKind == JsonValueKind.True;
        if (setupPanel != null) setupPanel.IsVisible = !ready;
        if (backgroundFields != null) backgroundFields.IsVisible = ready;
        if (updateDownloader != null) updateDownloader.IsVisible = result.Flag("downloaderReady");
        return result;
    }

    void AddToolProgress(Panel panel, string tool)
    {
        var bar = new ProgressBar { Minimum = 0, Maximum = 1, IsVisible = false };
        var message = Label("");
        message.IsVisible = false;
        message.PropertyChanged += (_, change) => {
            if (change.Property == TextBlock.TextProperty) message.IsVisible = !string.IsNullOrEmpty(message.Text);
        };
        var cancel = Action("Cancel", () => Run(async () => { await Call("media-tool", "cancel", tool); }));
        cancel.IsVisible = false;
        toolProgress[tool] = (message, bar, cancel);
        panel.Children.Add(cancel);
        panel.Children.Add(bar); panel.Children.Add(message);
    }

    async Task ToolRun(string tool, Func<Task<JsonElement>> work)
    {
        if (!toolJobs.Add(tool)) return;
        var (message, bar, cancel) = toolProgress[tool];
        try {
            bar.IsVisible = cancel.IsVisible = true; bar.IsIndeterminate = true; message.Text = "Starting…";
            var result = await work();
            message.Text = result.ValueKind switch {
                JsonValueKind.String => result.GetString(),
                JsonValueKind.Array => string.Join(Environment.NewLine, result.Items().Select(item => item.GetString())),
                _ => "Done.",
            };
        } catch (Exception error) { message.Text = error.Message; }
        finally { toolJobs.Remove(tool); bar.IsVisible = cancel.IsVisible = false; }
    }

    void ShowToolProgress(JsonElement value)
    {
        if (!toolProgress.TryGetValue(value.Text("tool"), out var progress)) return;
        progress.Status.Text = value.Text("message");
        var fraction = value.Value("fraction");
        progress.Progress.IsIndeterminate = fraction.ValueKind != JsonValueKind.Number;
        if (fraction.ValueKind == JsonValueKind.Number) progress.Progress.Value = fraction.GetDouble();
        if (tab != "tools" || hidden) return;
        var preview = value.Value("preview");
        int w = preview.Int("width"), h = preview.Int("height");
        if (w <= 0 || h <= 0 || w > 256 || h > 256) return;
        var rgba = Convert.FromBase64String(preview.Text("rgba"));
        if (rgba.Length != w * h * 4) return;
        if (toolBitmap?.PixelSize != new PixelSize(w, h)) {
            toolImage.Source = null; toolBitmap?.Dispose();
            toolBitmap = new WriteableBitmap(new PixelSize(w, h), new Vector(96, 96), PixelFormat.Rgba8888, AlphaFormat.Premul);
            toolImage.Source = toolBitmap;
        }
        for (int i = 0; i < rgba.Length; i += 4) {
            int alpha = rgba[i + 3];
            rgba[i] = (byte)(rgba[i] * alpha / 255); rgba[i + 1] = (byte)(rgba[i + 1] * alpha / 255); rgba[i + 2] = (byte)(rgba[i + 2] * alpha / 255);
        }
        using (var frame = toolBitmap.Lock()) for (int y = 0; y < h; y++) Marshal.Copy(rgba, y * w * 4, frame.Address + y * frame.RowBytes, w * 4);
        toolImage.IsVisible = true; toolImage.InvalidateVisual();
    }

    void ReleaseToolPreview()
    {
        toolImage.Source = null;
        toolBitmap?.Dispose();
        toolBitmap = null;
        toolImage.IsVisible = false;
    }

    async Task OpenWorkshopEditor(bool updating)
    {
        if (!OperatingSystem.IsWindows()) { Status("Workshop uploads currently require Windows."); return; }
        await Run(async () => {
            await Call("workshop-upload", "reset");
            var dialog = new Window { Title = updating ? "Update Workshop item" : "Upload to Workshop", Width = 500,
                SizeToContent = SizeToContent.Height, MaxHeight = 690, Background = Paper, WindowStartupLocation = WindowStartupLocation.CenterOwner, ShowInTaskbar = false };
            var fields = new StackPanel { Spacing = 8, Margin = new Thickness(17) };
            var mode = new ComboBox { ItemsSource = new[] { "Create new item", "Update existing item" }, SelectedIndex = updating ? 1 : 0 };
            DeckDesign.StyleField(mode);
            var id = new TextBox { Text = itemId.Text, Watermark = "Workshop item ID", MaxLength = 20, IsVisible = updating };
            DeckDesign.StyleField(id);
            var title = new TextBox { Watermark = "Title", MaxLength = 128 };
            var description = new TextBox { Watermark = "Description", AcceptsReturn = true, MinHeight = 85, MaxLength = 7999, TextWrapping = TextWrapping.Wrap };
            var visibility = new ComboBox { ItemsSource = updating ? new[] { "Keep current", "Public", "Friends only", "Private", "Unlisted" } : new[] { "Public", "Friends only", "Private", "Unlisted" }, SelectedIndex = updating ? 0 : 2 };
            DeckDesign.StyleField(title); DeckDesign.StyleField(description); DeckDesign.StyleField(visibility);
            var message = Label(""); bool busy = false;
            var buttons = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
            async Task Choose(string name, Button button) {
                try { var file = await Call("workshop-upload", name); if (file.ValueKind == JsonValueKind.String) button.Content = file.GetString(); }
                catch (Exception error) { message.Text = error.Message; }
            }
            var animation = new Button { Content = "Choose animation" };
            var preview = new Button { Content = "Choose preview" };
            animation.Click += async (_, _) => await Choose("content", animation);
            preview.Click += async (_, _) => await Choose("preview", preview);
            buttons.Children.Add(animation); buttons.Children.Add(preview);
            fields.Children.Add(Label("Publish mode", 13, true)); fields.Children.Add(mode);
            fields.Children.Add(id); fields.Children.Add(buttons); fields.Children.Add(title); fields.Children.Add(description); fields.Children.Add(visibility);
            fields.Children.Add(Action("Steam Workshop Agreement", () => Run(async () => { await Call("workshop-upload", "agreement"); })));
            var publish = Action(updating ? "Update" : "Upload", async () => {
                if (busy) return;
                updating = mode.SelectedIndex == 1;
                busy = true; message.Text = "Waiting for Steam…";
                try {
                    int? access = updating ? visibility.SelectedIndex == 0 ? null : visibility.SelectedIndex - 1 : visibility.SelectedIndex;
                    await Call("workshop-upload", updating ? "update" : "publish", new { id = id.Text?.Trim(), title = title.Text, description = description.Text, visibility = access });
                    message.Text = updating ? "Workshop item updated." : "Workshop item uploaded.";
                    fields.Children.Add(Action("View on Steam", () => Run(async () => { await Call("workshop-upload", "view"); }), Green));
                } catch (Exception error) { message.Text = error.Message; }
                finally { busy = false; }
            }, Green);
            mode.SelectionChanged += (_, _) => {
                updating = mode.SelectedIndex == 1;
                id.IsVisible = updating;
                visibility.ItemsSource = updating
                    ? new[] { "Keep current", "Public", "Friends only", "Private", "Unlisted" }
                    : new[] { "Public", "Friends only", "Private", "Unlisted" };
                visibility.SelectedIndex = updating ? 0 : 2;
                publish.Content = updating ? "UPDATE" : "UPLOAD";
                dialog.Title = updating ? "Update Workshop item" : "Upload to Workshop";
            };
            fields.Children.Add(publish); fields.Children.Add(message);
            fields.Children.Add(Action("Close", () => { if (!busy) dialog.Close(); return Task.CompletedTask; }));
            dialog.Closing += (_, e) => { if (busy) e.Cancel = true; };
            dialog.Content = new ScrollViewer { Content = fields };
            ToolDialog = dialog; Notify("library-modal", true);
            try { await dialog.ShowDialog(this); }
            finally { ToolDialog = null; Notify("library-modal", false); }
        });
    }
}
