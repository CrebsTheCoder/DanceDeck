using Avalonia;
using Avalonia.Controls;
using Avalonia.Controls.ApplicationLifetimes;
using Avalonia.Styling;
using Avalonia.Themes.Fluent;
using Avalonia.Threading;

namespace DanceDeck.NativeUi;

internal static class Program
{
    internal static string[] Arguments = [];

    [STAThread]
    public static void Main(string[] args)
    {
        Arguments = args;
        using var instance = new Mutex(true, "DanceDeck.Desktop" + (args.Contains("--self-test") ? ".Test" : ""), out bool first);
        if (!first) {
            if (OperatingSystem.IsWindows() && !args.Contains("--startup")) Platform.Signal("Show", args);
            return;
        }
        if (OperatingSystem.IsWindows()) Platform.SetAppId("com.dancedeck.desktop");
        AppBuilder.Configure<DesktopApplication>().UsePlatformDetect().StartWithClassicDesktopLifetime(args, ShutdownMode.OnExplicitShutdown);
        GC.KeepAlive(instance);
    }
}

internal sealed class DesktopApplication : Application
{
    public override void Initialize()
    {
        RequestedThemeVariant = ThemeVariant.Light;
        Styles.Add(new FluentTheme());
        Styles.Add(new Style(selector => selector.OfType<TextBox>()) {
            Setters = {
                new Setter(TextBox.SelectionBrushProperty, DeckDesign.TextSelection),
                new Setter(TextBox.SelectionForegroundBrushProperty, DeckDesign.Paper),
            },
        });
    }

    public override void OnFrameworkInitializationCompleted()
    {
        if (ApplicationLifetime is IClassicDesktopStyleApplicationLifetime lifetime) {
            var host = new DesktopHost(lifetime, this, Program.Arguments);
            lifetime.Exit += (_, _) => host.Dispose();
            Dispatcher.UIThread.Post(host.Start);
        }
        base.OnFrameworkInitializationCompleted();
    }
}
