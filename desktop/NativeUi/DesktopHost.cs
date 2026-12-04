using System.Diagnostics;
using System.Text;
using System.Text.Json;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Controls.ApplicationLifetimes;
using Avalonia.Platform.Storage;
using Avalonia.Threading;
using Microsoft.VisualBasic.FileIO;

namespace DanceDeck.NativeUi;

internal sealed partial class DesktopHost(IClassicDesktopStyleApplicationLifetime lifetime, Application application, string[] args) : IDisposable
{
    readonly Dictionary<int, NativeWindow> windows = [];
    readonly Dictionary<int, (int Window, TaskCompletionSource<JsonElement> Result)> pending = [];
    readonly DispatcherTimer desktopTimer = new() { Interval = TimeSpan.FromMilliseconds(250) };
    readonly List<IDisposable> signals = [];
    readonly object writeLock = new();
    readonly TaskCompletionSource exited = new(TaskCreationOptions.RunContinuationsAsynchronously);
    Process? backend;
    TrayIcon? tray;
    BeatCapture? capture;
    nint job;
    int next;
    bool quitting, disposed;
    internal static string Root => AppContext.BaseDirectory;
    internal LibraryWindow? Library => windows.Values.OfType<LibraryWindow>().FirstOrDefault();
    internal bool Testing => args.Contains("--self-test");
    internal bool IsQuitting => quitting;
    internal bool CanHide => !quitting && tray != null && (OperatingSystem.IsWindows() || OperatingSystem.IsMacOS());
    internal int? BackendProcessId => backend is { HasExited: false } ? backend.Id : null;
    internal void TrimBackendMemory() => Send(new { type = "trim-memory" });

    internal void Start()
    {
        try {
            string bin = Path.Combine(Root, "app", OperatingSystem.IsWindows() ? "dance-deck-backend.exe" : "dance-deck-backend");
            if (!File.Exists(bin)) throw new FileNotFoundException("The Dance Deck Rust backend is missing.", bin);
            var start = new ProcessStartInfo(bin) {
                WorkingDirectory = Path.Combine(Root, "app"), UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardInputEncoding = new UTF8Encoding(false), StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
            };
            foreach (var arg in args) start.ArgumentList.Add(arg);
            start.Environment["DANCEDECK_DESKTOP_EXE"] = Environment.ProcessPath!;
            start.Environment["SteamAppId"] = "3474900";
            start.Environment["SteamGameId"] = "3474900";
            backend = new Process { StartInfo = start, EnableRaisingEvents = true };
            backend.OutputDataReceived += (_, e) => { if (e.Data is { } line) Dispatcher.UIThread.Post(() => _ = Handle(line)); };
            backend.ErrorDataReceived += (_, e) => { if (e.Data is { } line) Log(line); };
            backend.Exited += (_, _) => { exited.TrySetResult(); Dispatcher.UIThread.Post(() => { if (!quitting) lifetime.Shutdown(1); }); };
            backend.Start();
            job = Platform.Supervise(backend.Handle);
            backend.BeginOutputReadLine(); backend.BeginErrorReadLine();
            Send(new { type = "init", desktop = DesktopState() });
            desktopTimer.Tick += (_, _) => Send(new { type = "desktop", value = DesktopState() });
            desktopTimer.Start();
            if (OperatingSystem.IsWindows()) {
                Listen("Show", () => { ShowLibrary(); Send(new { type = "second-instance" }); });
                Listen("Quit", () => _ = Quit());
            }
            if (Testing) _ = SelfTest();
        } catch (Exception error) { Log(error.ToString()); lifetime.Shutdown(1); }
    }

    void Listen(string name, Action callback)
    {
        var signal = new EventWaitHandle(false, EventResetMode.AutoReset, Platform.EventName(name, args));
        signals.Add(signal);
        ThreadPool.RegisterWaitForSingleObject(signal, (_, _) => Dispatcher.UIThread.Post(callback), null, Timeout.Infinite, false);
    }

    internal void ShowLibrary()
    {
        if (Library is not { } window) return;
        window.Show();
        window.WindowState = WindowState.Normal;
        window.Activate();
    }

    object DesktopState()
    {
        var point = Platform.Cursor(Library);
        return new { cursor = new { x = point.X, y = point.Y }, displays = Library?.Screens.All.Select(screen => new { bounds = Platform.Geometry(screen.Bounds), workArea = Platform.Geometry(screen.WorkingArea) }) ?? [] };
    }

    internal void Report(NativeWindow window, string name) => Send(new {
        type = "window", window = window.Id, @event = name,
        state = new { bounds = Platform.Geometry(Platform.Bounds(window)), visible = window.IsVisible, focused = window.IsActive,
            minimized = window.WindowState == WindowState.Minimized, hwnd = (window.TryGetPlatformHandle()?.Handle ?? 0).ToInt64().ToString() },
    });

    internal void Closed(NativeWindow window)
    {
        windows.Remove(window.Id);
        foreach (var pair in pending.Where(pair => pair.Value.Window == window.Id).ToArray()) {
            pending.Remove(pair.Key);
            pair.Value.Result.TrySetCanceled();
        }
        Send(new { type = "window", window = window.Id, @event = "closed" });
    }

    internal void Notify(NativeWindow window, string channel, params object?[] values) => Send(new { type = "ipc", window = window.Id, channel, args = values });

    internal async Task<JsonElement> Call(NativeWindow window, string channel, params object?[] values)
    {
        int id = ++next;
        var result = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        pending.Add(id, (window.Id, result));
        try {
            Send(new { type = "ipc", window = window.Id, id, channel, invoke = true, args = values });
            return await result.Task;
        } finally { pending.Remove(id); }
    }

    void Send(object message)
    {
        lock (writeLock) {
            try { if (backend is { HasExited: false }) backend.StandardInput.WriteLine(JsonSerializer.Serialize(message)); }
            catch (IOException) { }
        }
    }

    async Task Handle(string line)
    {
        int request = 0;
        try {
            using var doc = JsonDocument.Parse(line);
            var message = doc.RootElement;
            if (message.Text("type") == "result") {
                if (pending.Remove(message.Int("id"), out var call)) {
                    if (message.Text("error") is { Length: > 0 } error) call.Result.TrySetException(new InvalidOperationException(error));
                    else call.Result.TrySetResult(message.Value("value").ValueKind == JsonValueKind.Undefined ? default : message.Value("value").Clone());
                }
                return;
            }
            if (message.Text("type") != "host") return;
            request = message.Int("id");
            int id = message.Int("window");
            windows.TryGetValue(id, out var window);
            string op = message.Text("op");
            object? result = null;
            switch (op) {
                case "create":
                    var options = message.Value("options");
                    bool main = options.Value("frame").ValueKind != JsonValueKind.False;
                    window = main ? new LibraryWindow(this, id, options) : new CharacterWindow(this, id, options);
                    windows.Add(id, window);
                    if (main) lifetime.MainWindow = window;
                    if (options.Flag("show")) window.Show();
                    result = new { hwnd = (window.TryGetPlatformHandle()?.Handle ?? 0).ToInt64().ToString(), bounds = Platform.Geometry(Platform.Bounds(window)) };
                    break;
                case "navigate":
                    if (window != null) { Report(window, "dom-ready"); Dispatcher.UIThread.Post(window.Load); }
                    break;
                case "event": window?.Receive(message.Text("channel"), message.Value("value")); break;
                case "show": window?.Show(); break;
                case "hide": window?.Hide(); break;
                case "restore": if (window != null) window.WindowState = WindowState.Normal; break;
                case "focus": window?.Activate(); break;
                case "close": window?.Close(); break;
                case "topmost": if (window != null) window.Topmost = message.Flag("value"); break;
                case "raise": if (window != null) Platform.Raise(window); break;
                case "folder":
                    var folders = await window!.StorageProvider.OpenFolderPickerAsync(new FolderPickerOpenOptions { Title = "Add a character folder" });
                    result = new { canceled = folders.Count == 0, filePaths = folders.Select(f => f.TryGetLocalPath()).OfType<string>().ToArray() };
                    break;
                case "tool-file": result = await Pick(Library?.ToolDialog ?? window!, message.Text("kind")); break;
                case "downloads-path":
                case "open-downloads":
                    var downloads = Platform.Downloads(); Directory.CreateDirectory(downloads);
                    if (op == "open-downloads") Open(downloads);
                    result = downloads;
                    break;
                case "open-release-page":
                    string tag = message.Text("tag");
                    Open("https://github.com/CrebsTheCoder/DanceDeck/releases" + (tag.Length == 0 ? "" : "/tag/" + Uri.EscapeDataString(tag)));
                    break;
                case "open-workshop-page":
                    string target = message.Text("target");
                    Open(target == "agreement" ? "https://steamcommunity.com/sharedfiles/workshoplegalagreement" : ulong.TryParse(target, out var item)
                        ? $"https://steamcommunity.com/sharedfiles/filedetails/?id={item}" : throw new ArgumentException("Invalid Workshop item."));
                    break;
                case "trash":
                    if (!OperatingSystem.IsWindows()) throw new NotSupportedException("Moving files to Trash is currently available on Windows.");
                    FileSystem.DeleteFile(message.Text("file"), UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin, UICancelOption.ThrowException);
                    break;
                case "tray": SetTray(message.Value("items")); break;
                case "exit": quitting = true; lifetime.Shutdown(); break;
                default: throw new InvalidOperationException("Unknown desktop action.");
            }
            if (request != 0) Send(new { type = "reply", id = request, value = result });
        } catch (Exception error) {
            Log(error.ToString());
            if (request != 0) Send(new { type = "reply", id = request, error = error.Message });
        }
    }

    static void Open(string target) => Process.Start(new ProcessStartInfo(target) { UseShellExecute = true });

    static async Task<string?> Pick(Window window, string kind)
    {
        string[] patterns = kind switch {
            "source" or "video" => ["*.mp4", "*.m4v", "*.mov", "*.webm", "*.mkv", "*.avi"],
            "image" => ["*.png", "*.jpg", "*.jpeg", "*.webp", "*.bmp"],
            "workshop-content" => ["*.gif", "*.apng", "*.webp", "*.png", "*.mp4", "*.webm", "*.m4v"],
            "workshop-preview" => ["*.png", "*.jpg", "*.jpeg", "*.gif"],
            _ => throw new ArgumentException("Unknown media type."),
        };
        var files = await window.StorageProvider.OpenFilePickerAsync(new FilePickerOpenOptions {
            Title = "Choose media", FileTypeFilter = [new FilePickerFileType("Supported files") { Patterns = patterns }],
        });
        return files.FirstOrDefault()?.TryGetLocalPath();
    }

    void SetTray(JsonElement items)
    {
        if (tray == null) {
            tray = new TrayIcon { Icon = new WindowIcon(Path.Combine(Root, "app", "assets", "icon.png")), ToolTipText = "Dance Deck", IsVisible = true };
            tray.Clicked += (_, _) => ShowLibrary();
            TrayIcon.SetIcons(application, new TrayIcons { tray });
        }
        var menu = new NativeMenu();
        foreach (var (item, index) in items.Items().Select((item, index) => (item, index))) {
            if (item.Text("type") == "separator") menu.Items.Add(new NativeMenuItemSeparator());
            else {
                var entry = new NativeMenuItem(item.Text("label"));
                entry.Click += (_, _) => Send(new { type = "tray", index });
                menu.Items.Add(entry);
            }
        }
        tray.Menu = menu;
    }

    internal void SetAudio(bool enabled, int window)
    {
        if (enabled && capture != null) return;
        var old = capture;
        capture = null;
        if (OperatingSystem.IsWindows()) old?.Dispose();
        Send(new { type = "native-audio", window, enabled });
        if (!enabled) return;
        if (!OperatingSystem.IsWindows()) throw new NotSupportedException("System audio capture currently requires Windows.");
        try {
            var source = new BeatCapture((at, reset, frames) => ReportBeat(window, at, reset, frames));
            capture = source;
            source.RecordingStopped += (_, e) => { if (e.Exception != null) Dispatcher.UIThread.Post(() => { if (ReferenceEquals(capture, source)) { SetAudio(false, window); Library?.Status("Audio device disconnected. Toggle Beat Sync to reconnect."); } }); };
            source.StartRecording();
        } catch { SetAudio(false, window); throw; }
    }

    void ReportBeat(int window, double at, bool reset, BeatEnvelope[] frames) =>
        Send(new { type = "native-beat", window, at, reset, frames });

    internal async Task Quit()
    {
        if (quitting) return;
        quitting = true;
        desktopTimer.Stop();
        SetAudio(false, Library?.Id ?? 0);
        Send(new { type = "quit" });
        await Task.WhenAny(exited.Task, Task.Delay(5000));
        lifetime.Shutdown();
    }

    internal void Log(string message)
    {
        try { File.AppendAllText(Path.Combine(Root, Testing ? "self-test.log" : "desktop.log"), DateTime.UtcNow.ToString("O") + " " + message + "\n"); }
        catch (IOException) { }
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        desktopTimer.Stop();
        if (OperatingSystem.IsWindows()) capture?.Dispose();
        tray?.Dispose();
        foreach (var signal in signals) signal.Dispose();
        if (backend is { HasExited: false }) backend.Kill(true);
        backend?.Dispose(); Platform.Release(job);
    }
}
