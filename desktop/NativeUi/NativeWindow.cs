using System.Text.Json;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Layout;
using Avalonia.Media;

namespace DanceDeck.NativeUi;

internal abstract class NativeWindow : Window
{
    protected readonly DesktopHost Host;
    internal int Id { get; }
    protected static readonly IBrush Paper = Brush.Parse("#F5F0E6");
    protected static readonly IBrush Ink = DeckDesign.Ink;
    protected static readonly IBrush Green = DeckDesign.Green;
    protected static readonly IBrush Pale = DeckDesign.Paper;
    protected static readonly IBrush Red = DeckDesign.Red;

    protected NativeWindow(DesktopHost host, int id, JsonElement options, bool main)
    {
        Host = host; Id = id;
        Title = main ? "Dance Deck" : "Character controls";
        Icon = new WindowIcon(Path.Combine(DesktopHost.Root, "app", "assets", "icon.png"));
        Width = options.Int("width", 1220);
        Height = options.Int("height", 850);
        MinWidth = main ? 820 : 0; MinHeight = main ? 600 : 0;
        Background = main ? DeckDesign.Canvas : DeckDesign.Dotted; Foreground = Ink;
        FontFamily = new FontFamily("Arial, Helvetica, sans-serif");
        ShowInTaskbar = main;
        Topmost = !main;
        WindowStartupLocation = main ? WindowStartupLocation.CenterScreen : WindowStartupLocation.Manual;
        if (!main) {
            var position = new PixelPoint(options.Int("x"), options.Int("y"));
            var scale = Screens.ScreenFromPoint(position)?.Scaling ?? 1;
            Position = position; Width /= scale; Height /= scale;
            SystemDecorations = SystemDecorations.None;
            CanResize = false;
        }
        Opened += (_, _) => Host.Report(this, "show");
        Activated += (_, _) => Host.Report(this, "focus");
        Deactivated += (_, _) => Host.Report(this, "blur");
        Closed += (_, _) => Host.Closed(this);
        PositionChanged += (_, _) => Host.Report(this, "move");
        PropertyChanged += (_, e) => {
            if (e.Property == WindowStateProperty) Host.Report(this, WindowState == WindowState.Minimized ? "minimize" : "restore");
            if (e.Property == IsVisibleProperty) Host.Report(this, IsVisible ? "show" : "hide");
        };
    }

    internal abstract void Load();
    internal abstract void Receive(string channel, JsonElement value);
    protected Task<JsonElement> Call(string channel, params object?[] values) => Host.Call(this, channel, values);
    protected void Notify(string channel, params object?[] values) => Host.Notify(this, channel, values);

    protected static Button Action(string text, Func<Task> action, IBrush? background = null)
    {
        var button = new Button { Content = text.ToUpperInvariant(), Background = background ?? Pale, Foreground = Ink, BorderBrush = Ink,
            BorderThickness = new Thickness(2), FontWeight = FontWeight.Black, Padding = new Thickness(15, 11), FontSize = 12,
            MinHeight = 40, CornerRadius = new CornerRadius(10), Template = DeckDesign.ButtonTemplate,
            HorizontalContentAlignment = HorizontalAlignment.Center, VerticalContentAlignment = VerticalAlignment.Center,
            Cursor = new Cursor(StandardCursorType.Hand), ClipToBounds = false };
        button.Click += async (_, _) => await action();
        return button;
    }

    protected static Button IconAction(Control icon, string label, Func<Task> action)
    {
        var button = Action("", action);
        button.Content = icon;
        button.Width = 42;
        button.MinWidth = 42;
        button.Padding = new Thickness(0);
        Avalonia.Automation.AutomationProperties.SetName(button, label);
        ToolTip.SetTip(button, label);
        return button;
    }

    protected static Button IconLabelAction(string text, Control icon, Func<Task> action, IBrush? background = null)
    {
        var button = Action(text, action, background);
        button.Content = new StackPanel {
            Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center,
            Children = { icon, new TextBlock { Text = text.ToUpperInvariant(), FontWeight = FontWeight.Black, FontSize = 12 } },
        };
        button.HorizontalContentAlignment = HorizontalAlignment.Center;
        button.MinHeight = 44;
        ToolTip.SetTip(button, text);
        return button;
    }

    protected static Button MenuAction(Control icon, string label, Func<Task> action)
    {
        var fill = Brush.Parse("#EAE5DB");
        var button = new Button {
            Content = icon, Background = fill, Foreground = Ink, BorderBrush = Ink, BorderThickness = new Thickness(2),
            Padding = new Thickness(0), Width = 30, MinWidth = 30,
            Height = 26, MinHeight = 26, VerticalAlignment = VerticalAlignment.Top, CornerRadius = new CornerRadius(0),
            HorizontalContentAlignment = HorizontalAlignment.Center, VerticalContentAlignment = VerticalAlignment.Center,
            Template = DeckDesign.FlatButtonTemplate, Cursor = new Cursor(StandardCursorType.Hand),
        };
        Avalonia.Automation.AutomationProperties.SetName(button, label);
        button.PointerEntered += (_, _) => button.Background = Brush.Parse("#F1ECE2");
        button.PointerExited += (_, _) => button.Background = fill;
        button.Click += async (_, _) => await action();
        return button;
    }

    protected static TextBlock Label(string value, int size = 14, bool strong = false) => new() {
        Text = value, FontSize = size, FontWeight = strong ? FontWeight.Bold : FontWeight.Normal, Foreground = Ink,
        TextWrapping = TextWrapping.Wrap, VerticalAlignment = VerticalAlignment.Center,
    };

    internal async Task<string?> Prompt(string title, string description, string action, string? input = null, bool danger = false)
    {
        Notify("library-modal", true);
        var box = new TextBox { Text = input, MaxLength = 120 };
        var dialog = new Window { Title = title, Width = 390, SizeToContent = SizeToContent.Height, Background = Paper,
            CanResize = false, WindowStartupLocation = WindowStartupLocation.CenterOwner, ShowInTaskbar = false };
        var buttons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Spacing = 8 };
        buttons.Children.Add(Action("Cancel", () => { dialog.Close(null); return Task.CompletedTask; }));
        buttons.Children.Add(Action(action, () => { dialog.Close(input == null ? "yes" : box.Text?.Trim()); return Task.CompletedTask; }, danger ? Red : Green));
        var panel = new StackPanel { Margin = new Thickness(18), Spacing = 12, Children = { Label(description) } };
        if (input != null) {
            panel.Children.Add(box);
            dialog.Opened += (_, _) => { box.Focus(); box.SelectAll(); };
            box.KeyDown += (_, e) => { if (e.Key == Key.Enter) dialog.Close(box.Text?.Trim()); };
        }
        panel.Children.Add(buttons);
        dialog.Content = panel;
        try { return await dialog.ShowDialog<string?>(this); }
        finally { Notify("library-modal", false); }
    }
}
