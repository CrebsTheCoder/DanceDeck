using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.VisualBasic.FileIO;
using NAudio.Wave;
namespace DanceDeck.Desktop;
internal static class Program
{
    [STAThread] static void Main(string[] args)
    {
        if (args.Length == 3 && args[0] == "--memory") { File.WriteAllText(args[2], JsonSerializer.Serialize(Native.MemoryTree(int.Parse(args[1])))); return; }
        Marshal.ThrowExceptionForHR(Native.SetCurrentProcessExplicitAppUserModelID("com.dancedeck.desktop"));
        ApplicationConfiguration.Initialize(); string suffix = args.Contains("--self-test") ? ".Test" : "";
        using var mutex = new Mutex(true, "Local\\DanceDeck.WebView2" + suffix, out bool first);
        using var wake = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\DanceDeck.WebView2.Show" + suffix);
        using var shutdown = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\DanceDeck.WebView2.Quit" + suffix);
        if (!first) { if (!args.Contains("--startup")) wake.Set(); return; }
        try { _ = CoreWebView2Environment.GetAvailableBrowserVersionString(); }
        catch { MessageBox.Show("Install Microsoft Edge WebView2 Runtime, then open Dance Deck again.\nhttps://go.microsoft.com/fwlink/p/?LinkId=2124703", "Dance Deck"); return; }
        Application.Run(new DesktopApp(args, wake, shutdown));
    }
}
internal sealed class DesktopApp : ApplicationContext
{
    readonly Dictionary<int, AppWindow> windows = new();
    readonly Process backend; readonly Control dispatcher = new(); readonly NotifyIcon tray;
    readonly System.Windows.Forms.Timer desktopTimer = new() { Interval = 250 };
    readonly string root = AppContext.BaseDirectory; readonly string[] args; readonly object writeLock = new();
    readonly TaskCompletionSource backendExited = new(TaskCreationOptions.RunContinuationsAsynchronously);
    internal readonly Task<CoreWebView2Environment> Environment;
    readonly nint job; bool exiting, finished; WasapiLoopbackCapture? capture; int audioWindow;
    internal bool BeatActive, MediaToolActive; internal bool Testing => args.Contains("--self-test");
    public DesktopApp(string[] args, EventWaitHandle wake, EventWaitHandle shutdown)
    {
        this.args = args; dispatcher.CreateControl(); job = Native.CreateKillJob();
         var dataRoot = System.Environment.GetEnvironmentVariable("DANCEDECK_DATA");
         var profile = string.IsNullOrEmpty(dataRoot)
             ? Path.Combine(System.Environment.GetFolderPath(System.Environment.SpecialFolder.LocalApplicationData), "DanceDeck", Testing ? "WebView2-Test" : "WebView2")
             : Path.Combine(dataRoot, "WebView2");
        Environment = CoreWebView2Environment.CreateAsync(null, profile, new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required"));
        tray = new NotifyIcon { Icon = new Icon(Path.Combine(root, "app", "assets", "icon.ico")), Text = "Dance Deck", Visible = true };
        tray.MouseClick += (_, e) => { if (e.Button == MouseButtons.Left) ShowMain(); };
        backend = new Process { StartInfo = new ProcessStartInfo(Path.Combine(root, "runtime", "node.exe")) { WorkingDirectory = Path.Combine(root, "app"), UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = System.Text.Encoding.UTF8, StandardErrorEncoding = System.Text.Encoding.UTF8, StandardInputEncoding = new System.Text.UTF8Encoding(false) }, EnableRaisingEvents = true };
        backend.StartInfo.ArgumentList.Add(Path.Combine(root, "app", "desktop-entry.cjs")); foreach (var arg in args) backend.StartInfo.ArgumentList.Add(arg);
        backend.StartInfo.Environment["DANCEDECK_DESKTOP"] = "1"; backend.StartInfo.Environment["DANCEDECK_DESKTOP_EXE"] = System.Environment.ProcessPath!;
        backend.OutputDataReceived += (_, e) => { if (e.Data != null) Dispatch(() => _ = Handle(e.Data)); };
        backend.ErrorDataReceived += (_, e) => { if (e.Data != null) Log(e.Data); };
        backend.Exited += (_, _) => { backendExited.TrySetResult(); Dispatch(() => { if (!exiting) { Log("Backend exited: " + backend.ExitCode); Finish(); } }); };
        backend.Start(); if (!Native.AssignProcessToJobObject(job, backend.Handle)) throw new InvalidOperationException("Could not supervise app processes.");
        backend.BeginOutputReadLine(); backend.BeginErrorReadLine(); Send(new { type = "init", desktop = DesktopState() });
        desktopTimer.Tick += (_, _) => { if (!exiting) Send(new { type = "desktop", value = DesktopState() }); }; desktopTimer.Start();
        ThreadPool.RegisterWaitForSingleObject(wake, (_, _) => Dispatch(() => { ShowMain(); Send(new { type = "second-instance", args = Array.Empty<string>() }); }), null, -1, false);
        ThreadPool.RegisterWaitForSingleObject(shutdown, (_, _) => Dispatch(Quit), null, -1, false);
        if (Testing) _ = args.Contains("--benchmark") ? Benchmark() : args.Contains("--visual-test") ? VisualTest() : SelfTest();
    }
    void Dispatch(Action action) { if (!dispatcher.IsDisposed && dispatcher.IsHandleCreated) { try { dispatcher.BeginInvoke(action); } catch (InvalidOperationException) { } } }
    internal void Send(object value) { lock (writeLock) { try { if (!backend.HasExited) { backend.StandardInput.WriteLine(JsonSerializer.Serialize(value)); backend.StandardInput.Flush(); } } catch (IOException) { } } }
    object DesktopState() => new { cursor = new { x = Cursor.Position.X, y = Cursor.Position.Y }, displays = Screen.AllScreens.Select(s => new { bounds = Rect(s.Bounds), workArea = Rect(s.WorkingArea) }) };
    internal static object Rect(Rectangle r) => new { x = r.X, y = r.Y, width = r.Width, height = r.Height };
    internal void WindowEvent(AppWindow w, string ev) => Send(new { type = "window", window = w.Id, @event = ev, state = new { bounds = Rect(w.Bounds), visible = w.Visible, focused = Form.ActiveForm == w, minimized = w.WindowState == FormWindowState.Minimized, hwnd = w.Handle.ToInt64().ToString() } });
    internal void WindowClosed(AppWindow w) { windows.Remove(w.Id); Send(new { type = "window", window = w.Id, @event = "closed" }); }
    internal void Log(string text) { try { File.AppendAllText(Path.Combine(root, Testing ? "self-test.log" : "desktop.log"), DateTime.UtcNow.ToString("O") + " " + text + "\n"); } catch { } }
    internal void ShowMain() { var w = windows.Values.FirstOrDefault(w => w.Main); if (w != null) { w.Show(); w.WindowState = FormWindowState.Normal; w.Activate(); _ = w.EnsureView(); } }
    async Task Handle(string line)
    {
        int id = 0;
        try
        {
            using var doc = JsonDocument.Parse(line); var m = doc.RootElement; var type = m.GetProperty("type").GetString();
            if (type == "result") { if (windows.TryGetValue(m.GetProperty("window").GetInt32(), out var target)) target.Post(m); return; }
            if (type != "host") return; if (m.TryGetProperty("id", out var rid)) id = rid.GetInt32();
            int wid = m.TryGetProperty("window", out var wi) ? wi.GetInt32() : 0; windows.TryGetValue(wid, out var w); object? result = null;
            switch (m.GetProperty("op").GetString())
            {
                case "create": var opts = m.GetProperty("options"); w = new AppWindow(this, wid, opts); windows.Add(wid, w); _ = w.Handle; if (opts.GetProperty("show").GetBoolean()) w.Show(); result = new { hwnd = w.Handle.ToInt64().ToString(), bounds = Rect(w.Bounds) }; break;
                case "navigate": w!.Url = m.GetProperty("url").GetString()!; await w.EnsureView(); break;
                case "event": w?.Post(new { type = "event", channel = m.GetProperty("channel").GetString(), value = m.GetProperty("value") }); break;
                case "show": w?.Show(); if (w != null) await w.EnsureView(); break;
                case "hide": w?.Hide(); break;
                case "restore": if (w != null) w.WindowState = FormWindowState.Normal; break;
                case "focus": w?.Activate(); break;
                case "close": w?.Close(); break;
                case "topmost": if (w != null) w.TopMost = m.GetProperty("value").GetBoolean(); break;
                case "raise": if (w?.Visible == true) Native.SetWindowPos(w.Handle, w.TopMost ? new nint(-1) : nint.Zero, 0, 0, 0, 0, 0x0013); break;
                case "beat-active": BeatActive = m.GetProperty("value").GetBoolean(); break;
                case "media-tool-active": MediaToolActive = m.GetProperty("value").GetBoolean(); break;
                case "folder": using (var picker = new FolderBrowserDialog { Description = "Add a character folder", UseDescriptionForTitle = true }) { bool ok = picker.ShowDialog(w) == DialogResult.OK; result = new { canceled = !ok, filePaths = ok ? new[] { picker.SelectedPath } : Array.Empty<string>() }; } break;
                case "tool-file":
                    const string videos = "Videos|*.mp4;*.m4v;*.mov;*.webm;*.mkv;*.avi";
                    string filter = m.GetProperty("kind").GetString() switch {
                        "source" or "video" => videos,
                        "image" => "Images|*.png;*.jpg;*.jpeg;*.webp;*.bmp",
                        "workshop-content" => "Animations and videos|*.gif;*.apng;*.webp;*.png;*.mp4;*.webm;*.m4v",
                        "workshop-preview" => "Workshop preview images|*.png;*.jpg;*.jpeg;*.gif",
                        _ => throw new ArgumentException("Unknown media type.")
                    };
                    using (var picker = new OpenFileDialog { Filter = filter, CheckFileExists = true, InitialDirectory = Native.DownloadsPath() })
                        result = picker.ShowDialog(w) == DialogResult.OK ? picker.FileName : null;
                    break;
                case "downloads-path":
                case "open-downloads":
                    string downloads = Native.DownloadsPath();
                    Directory.CreateDirectory(downloads);
                    if (m.GetProperty("op").GetString() == "open-downloads")
                        Process.Start(new ProcessStartInfo(downloads) { UseShellExecute = true });
                    result = downloads;
                    break;
                case "open-release-page":
                    string releaseTag = m.GetProperty("tag").GetString() ?? "";
                    string releasePage = "https://github.com/CrebsTheCoder/DanceDeck/releases";
                    if (releaseTag.Length > 0) releasePage += "/tag/" + Uri.EscapeDataString(releaseTag);
                    Process.Start(new ProcessStartInfo(releasePage) { UseShellExecute = true });
                    break;
                case "open-workshop-page":
                    string target = m.GetProperty("target").GetString()!;
                    string workshopUrl = target == "agreement" ? "https://steamcommunity.com/sharedfiles/workshoplegalagreement"
                        : ulong.TryParse(target, out ulong itemId) ? $"https://steamcommunity.com/sharedfiles/filedetails/?id={itemId}"
                        : throw new ArgumentException("Invalid Workshop item.");
                    Process.Start(new ProcessStartInfo(workshopUrl) { UseShellExecute = true });
                    break;
                case "trash": FileSystem.DeleteFile(m.GetProperty("file").GetString()!, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin, UICancelOption.ThrowException); break;
                case "tray": var menu = new ContextMenuStrip(); int index = 0; foreach (var item in m.GetProperty("items").EnumerateArray()) { int current = index++; if (item.TryGetProperty("type", out var it) && it.GetString() == "separator") menu.Items.Add(new ToolStripSeparator()); else menu.Items.Add(item.GetProperty("label").GetString(), null, (_, _) => Send(new { type = "tray", index = current })); } tray.ContextMenuStrip?.Dispose(); tray.ContextMenuStrip = menu; break;
                case "exit": Finish(); break;
            }
            if (id != 0) Send(new { type = "reply", id, value = result });
        }
        catch (Exception ex) { Log(ex.ToString()); if (id != 0) Send(new { type = "reply", id, error = ex.Message }); }
    }
    internal void Message(AppWindow w, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (w.Url == null || e.Source != w.Url) return;
        try
        {
            using var doc = JsonDocument.Parse(e.WebMessageAsJson); var m = doc.RootElement;
            if (m.TryGetProperty("native", out var operation))
            {
                if (operation.GetString() == "diagnostic") { Log(m.GetProperty("text").GetString()!); return; }
                if (!w.Main) return;
                if (operation.GetString() == "import-media")
                {
                    var importId = m.GetProperty("id").GetInt32();
                    try
                    {
                        var files = e.AdditionalObjects.Select(file => file switch
                        {
                            CoreWebView2File webFile => webFile.Path,
                            FileInfo diskFile => diskFile.FullName,
                            _ => ""
                        }).ToArray();
                        Send(new { type = "ipc", window = w.Id, id = importId, invoke = true, channel = "library-import-media", args = new[] { files } });
                    }
                    catch (Exception ex) { w.Post(new { type = "result", id = importId, error = ex.Message }); }
                    return;
                }
                if (operation.GetString() == "audio-stop") StopAudio();
                if (operation.GetString() == "audio-start") { try { StartAudio(w); w.Post(new { type = "result", id = m.GetProperty("id").GetInt32(), value = true }); } catch (Exception ex) { StopAudio(); w.Post(new { type = "result", id = m.GetProperty("id").GetInt32(), error = "System audio capture failed: " + ex.Message }); } }
                return;
            }
            var channel = m.GetProperty("channel").GetString();
            if (channel == "library-import-media") return;
            Send(new { type = "ipc", window = w.Id, id = m.TryGetProperty("id", out var id) ? id.GetInt32() : 0, invoke = m.TryGetProperty("invoke", out var inv) && inv.GetBoolean(), channel, args = m.GetProperty("args") });
        }
        catch (Exception ex) { Log(ex.Message); }
    }
    void StartAudio(AppWindow w)
    {
        StopAudio(); capture = new WasapiLoopbackCapture(); audioWindow = w.Id; var format = capture.WaveFormat;
        var standard = format is WaveFormatExtensible extended ? extended.ToStandardWaveFormat() : format;
        if (standard.BitsPerSample != 32 || standard.Encoding != WaveFormatEncoding.IeeeFloat) throw new NotSupportedException("The output device does not supply 32-bit float audio.");
        capture.DataAvailable += (_, e) => { var packet = new { pcm = Convert.ToBase64String(e.Buffer, 0, e.BytesRecorded), rate = format.SampleRate, channels = format.Channels }; Dispatch(() => { if (capture != null && windows.TryGetValue(audioWindow, out var target)) target.Post(new { type = "event", channel = "audio-pcm", value = packet }); }); };
        capture.RecordingStopped += (_, e) => { if (e.Exception != null) Dispatch(() => { Log(e.Exception.ToString()); StopAudio(); if (windows.TryGetValue(w.Id, out var target)) target.Post(new { type = "event", channel = "native-error", value = "Audio device disconnected. Toggle Beat Sync to reconnect." }); }); };
        capture.StartRecording();
    }
    void StopAudio() { var old = capture; capture = null; old?.StopRecording(); old?.Dispose(); }
    internal async void Quit() { if (exiting) return; exiting = true; StopAudio(); desktopTimer.Stop(); Send(new { type = "quit" }); await Task.WhenAny(backendExited.Task, Task.Delay(5000)); Finish(); }
    void Finish() { if (finished) return; finished = true; exiting = true; StopAudio(); desktopTimer.Stop(); foreach (var w in windows.Values.ToArray()) { w.AllowClose = true; w.Close(); } tray.Visible = false; tray.Dispose(); if (!backend.HasExited) backend.Kill(true); Native.CloseHandle(job); ExitThread(); }
    async Task<string> Poll(AppWindow w, string expression, DateTime deadline) { string value = "null"; while (value == "null") { if (DateTime.UtcNow > deadline) throw new Exception("Integration timed out: " + expression); await Task.Delay(100); value = await w.View!.CoreWebView2.ExecuteScriptAsync(expression); } return value; }
    async Task Benchmark()
    {
        string folder = System.Environment.GetEnvironmentVariable("DANCEDECK_DATA")!;
        var deadline = DateTime.UtcNow.AddSeconds(80);
        async Task TakeSample(string phase, string sample)
        {
            string signal = Path.Combine(folder, phase);
            File.WriteAllText(signal + ".json", sample);
            while (!File.Exists(signal + ".sampled")) { if (DateTime.UtcNow > deadline) throw new TimeoutException(phase); await Task.Delay(80); }
        }
        try {
            AppWindow? window;
            while ((window = windows.Values.FirstOrDefault(w => w.Main && w.View?.CoreWebView2 != null)) == null) {
                if (DateTime.UtcNow > deadline) throw new TimeoutException("WebView2 did not start.");
                await Task.Delay(80);
            }
            window.Width = 1260; window.Height = 835; ShowMain();
            await Poll(window, "document.querySelectorAll('.card').length === 18 ? true : null", deadline);
            await window.View!.CoreWebView2.ExecuteScriptAsync("""
                setLibraryPaused(false);
                const benchGrid = document.getElementById('grid');
                benchGrid.style.gridTemplateColumns = 'repeat(6,minmax(0,1fr))';
                benchGrid.style.gridAutoRows = '200px';
                benchGrid.style.gap = '10px';
                for (const element of document.querySelectorAll('.preview')) element.style.height = '125px';
                void 0;
                """);
            string library = await Poll(window, "[...players.values()].filter(r=>r.playing).length === 18 ? {cards:18,moving:18} : null", deadline);
            await TakeSample("library", library);
            await window.View.CoreWebView2.ExecuteScriptAsync("""
                (async()=>{
                  const files=await dance.library();
                  const items=files.map((item,i)=>({id:String(i+1),title:item.name,preview:item.url,subscribers:10}));
                  window.dance={...dance,search:async()=>({items,hasMore:false})};
                  document.getElementById('steamTab').click();
                  while(document.querySelectorAll('.workshop-card').length!==18)await new Promise(r=>setTimeout(r,50));
                  for(const element of document.querySelectorAll('.preview')) element.style.height='125px';
                  window.workshopStarted=true;
                })();void 0;
                """);
            string workshop = await Poll(window, "window.workshopStarted && [...document.querySelectorAll('.workshop-card img')].filter(img=>img.complete&&img.naturalWidth).length===18 ? {cards:18,moving:18} : null", deadline);
            await TakeSample("workshop", workshop);
            File.WriteAllText(Path.Combine(folder, "self-test.json"), "{\"ok\":true}");
        } catch (Exception error) { File.WriteAllText(Path.Combine(folder, "self-test.json"), JsonSerializer.Serialize(new { ok = false, error = error.ToString() })); }
        finally { Quit(); }
    }
    async Task<string> TestMediaTools(AppWindow main, DateTime deadline)
    {
        await main.View!.CoreWebView2.ExecuteScriptAsync("""
            window.__mediaTools=null;(async()=>{try{
              document.getElementById('toolsTab').click();
              const status=await dance.mediaTool('status');
              if(Object.values(status.modelReady).some(Boolean)||status.downloaderReady)throw Error('Fresh Tools profile already contains optional downloads');
              if(document.getElementById('toolsPane').hidden||!document.getElementById('libraryPane').hidden)throw Error('Tools tab did not open');
              document.getElementById('videoLink').value='https://example.com/video.mp4';
              document.getElementById('videoDownloadForm').requestSubmit();
              const statusMessage=document.getElementById('downloadStatus');
              const end=Date.now()+5000;
              while(!statusMessage.classList.contains('tool-error')&&Date.now()<end)await new Promise(r=>setTimeout(r,50));
              if(!statusMessage.textContent.startsWith('Paste a link'))throw Error('Invalid link feedback was not shown: '+statusMessage.textContent);
              document.getElementById('videoLink').value='';
              statusMessage.textContent='';
              window.__mediaTools={ok:true};
            }catch(e){window.__mediaTools={error:e.stack};}})();void 0;
            """);
        string result = await Poll(main, "window.__mediaTools", deadline);
        if (!result.Contains("\"ok\":true")) throw new Exception(result);
        using (var image = File.Create(Path.Combine(root, "self-test-tools.png")))
            await main.View.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, image);
        var libraryReopened = await main.View.CoreWebView2.ExecuteScriptAsync("document.getElementById('localTab').click();document.getElementById('toolsPane').hidden&&!document.getElementById('libraryPane').hidden;");
        if (libraryReopened != "true") throw new Exception("Library tab did not reopen.");
        return result;
    }
    async Task VisualTest()
    {
        string data = System.Environment.GetEnvironmentVariable("DANCEDECK_DATA")!;
        string stateFile = Path.Combine(data, "visual-state.txt");
        var deadline = DateTime.UtcNow.AddMinutes(3);
        async Task Next(string state)
        {
            while (!File.Exists(stateFile) || File.ReadAllText(stateFile).Trim() != state) {
                if (DateTime.UtcNow > deadline) throw new TimeoutException("Timed out waiting for visual state " + state);
                await Task.Delay(50);
            }
            File.Delete(stateFile);
        }
        void Ready(string state, object detail) => File.WriteAllText(Path.Combine(data, $"visual-{state}-ready.json"), JsonSerializer.Serialize(detail));
        async Task Inspect(AppWindow window, string state, string selector)
        {
            var expression = """
                JSON.stringify({ viewport: [innerWidth, innerHeight], dpi: devicePixelRatio,
                  elements: [...document.querySelectorAll(SELECTOR)].slice(0, 30).map(element => {
                    const { x, y, width, height } = element.getBoundingClientRect();
                    const { backgroundImage, boxShadow, font, transition, animation, cursor } = getComputedStyle(element);
                    return { element: element.id || element.className || element.tagName,
                      x, y, width, height, backgroundImage, boxShadow, font, transition, animation, cursor };
                  }) })
                """.Replace("SELECTOR", JsonSerializer.Serialize(selector));
            var args = JsonSerializer.Serialize(new { expression, returnByValue = true });
            var cdp = await window.View!.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.evaluate", args);
            using var response = JsonDocument.Parse(cdp);
            var metrics = response.RootElement.GetProperty("result").GetProperty("value").GetString();
            File.WriteAllText(Path.Combine(data, $"visual-{state}-computed.json"), metrics ?? "{}");
        }
        try {
            AppWindow? main;
            while ((main = windows.Values.FirstOrDefault(w => w.Main && w.View?.CoreWebView2 != null)) == null) {
                if (DateTime.UtcNow > deadline) throw new TimeoutException("Main window did not load for visual comparison.");
                await Task.Delay(50);
            }
            main.Width = 1220; main.Height = 850; ShowMain(); main.WindowState = FormWindowState.Maximized; main.Activate(); main.View!.Focus();
            await Poll(main, "document.querySelectorAll('.card').length > 0 ? true : null", deadline);
            await main.View.CoreWebView2.ExecuteScriptAsync("setLibraryPaused(false);void 0;");
            await Poll(main, "[...players.values()].filter(r=>r.playing).length >= 6 ? true : null", deadline);
            await Inspect(main, "library", "body, main, nav, nav button, #search, #grid, .card:first-child, .card:first-child .preview, .card:first-child .card-body, .card:first-child button");
            Ready("library", new { cards = 18, animated = 18 });
            await Next("character");
            await main.View.CoreWebView2.ExecuteScriptAsync("""
                window.__visualReady=false;
                (async()=>{try{
                  const items=await window.dance.library();
                  for(const item of items.slice(0,2))await window.dance.spawn(item.id);
                  await window.dance.configure(items[0].id);
                  window.__visualReady=true;
                }catch(e){window.__visualError=String(e.stack||e);}})();
                """);
            await Poll(main, "window.__visualReady === true || window.__visualError ? true : null", deadline);
            if (await main.View.CoreWebView2.ExecuteScriptAsync("!!window.__visualError") == "true")
                throw new InvalidOperationException(await main.View.CoreWebView2.ExecuteScriptAsync("window.__visualError"));
            AppWindow? panel = null;
            while ((panel = windows.Values.LastOrDefault(w => !w.Main && w.View?.CoreWebView2 != null)) == null) {
                if (DateTime.UtcNow > deadline) throw new TimeoutException("Character controls did not open for visual comparison.");
                await Task.Delay(50);
            }
            Ready("character", new { main = main.Bounds, controls = panel.Bounds });
            await Inspect(panel, "character", "main, header, .identity, .setting, .alignment, .numeric, #size, #alignHeight");
            await Next("workshop");
            panel.Close();
            await main.View.CoreWebView2.ExecuteScriptAsync("document.getElementById('steamTab').click();void 0;");
            await Poll(main, "document.querySelectorAll('.workshop-card').length >= 6 ? true : null", deadline);
            await Inspect(main, "workshop", ".toolbar, #search, #sort, #find, #workshopUpload, .workshop-card:first-child, .workshop-card:first-child button");
            Ready("workshop", new { cards = 18 });
            await Next("tools");
            await main.View.CoreWebView2.ExecuteScriptAsync("document.getElementById('toolsTab').click();void 0;");
            await Poll(main, "!document.getElementById('toolsPane').hidden ? true : null", deadline);
            await Inspect(main, "tools", "#toolsPane, .tools-header, .tool-card, .tool-setup, #backgroundModel, #videoUrl");
            Ready("tools", new { loaded = true });
            await Next("settings");
            await main.View.CoreWebView2.ExecuteScriptAsync("document.getElementById('localTab').click();document.getElementById('settings').open=true;void 0;");
            await Poll(main, "document.getElementById('settings').open ? true : null", deadline);
            await Inspect(main, "settings", ".settings-menu, .startup-setting, .switch, .beat-motion-controls, #beatIntensity, #beatOffset, .update-settings");
            Ready("settings", new { opened = true });
            await backendExited.Task;
        } catch (Exception error) {
            Log(error.ToString());
            try { File.WriteAllText(Path.Combine(data, "visual-error.txt"), error.ToString()); } catch { }
        }
    }
    async Task SelfTest()
    {
        try
        {
            await Task.Delay(2000); var deadline = DateTime.UtcNow.AddSeconds(75); AppWindow? main;
            while ((main = windows.Values.FirstOrDefault(w => w.Main && w.View?.CoreWebView2 != null)) == null) { if (DateTime.UtcNow > deadline) throw new Exception("Main window did not load."); await Task.Delay(100); }
            ShowMain(); main.View!.Focus(); await Task.Delay(1500);
            using (var image = File.Create(Path.Combine(root, "self-test.png"))) await main.View.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, image);
            string mediaTools = await TestMediaTools(main, deadline);
            await main.View!.CoreWebView2.ExecuteScriptAsync("window.__test=null;(async()=>{try{const items=await dance.library();if(!items.length)throw Error('No test fixture');const a=items[0];await dance.spawn(a.id);await dance.spawn(a.id);window.__test={ok:true,item:a.id,count:items.length,bridge:!!chrome.webview};}catch(e){window.__test={error:e.stack};}})();void 0;");
            string library = await Poll(main, "window.__test", deadline); if (!library.Contains("\"ok\":true")) throw new Exception(library);
            await main.View.CoreWebView2.ExecuteScriptAsync("window.__cards=null;(async()=>{const end=Date.now()+15000;while(!document.querySelectorAll('.card').length){if(Date.now()>end){window.__cards={error:document.body.innerText};return;}await new Promise(r=>setTimeout(r,100));}window.__cards={ok:true,count:document.querySelectorAll('.card').length};})();void 0;");
            string cards = await Poll(main, "window.__cards", deadline); if (!cards.Contains("\"ok\":true")) throw new Exception(cards);
            main.Activate(); main.View!.Focus();
            // Drive foreground state explicitly: an interactive user can otherwise
            // steal focus from this automated test and correctly pause its previews.
            await main.View.CoreWebView2.ExecuteScriptAsync("setLibraryPaused(false);void 0;");
            var cardDesign = await main.View.CoreWebView2.ExecuteScriptAsync("""
                (()=>{
                  const card=document.querySelector('.card');
                  const checkbox=card.querySelector('.card-heading input[type=checkbox]');
                  if(!checkbox||!card.querySelector('.card-identity .tag')||checkbox.parentElement.nextElementSibling?.className!=='item-menu')return false;
                  if(!document.querySelector('link[href="design.css"]').sheet)return false;
                  if(CSS.supports('appearance','base-select')&&getComputedStyle(document.getElementById('sort')).appearance!=='base-select')return false;
                  checkbox.click();
                  if(!card.classList.contains('selected')||document.getElementById('librarySelection').hidden)return false;
                  document.getElementById('clearSelection').click();
                  return document.getElementById('librarySelection').hidden&&!document.querySelector('.card-heading input[type=checkbox]').checked;
                })();
                """);
            if (cardDesign != "true") throw new Exception("Library card selection or shared dropdown styling did not load.");
            await main.View.CoreWebView2.ExecuteScriptAsync("""
                window.__preview=null;(async()=>{try{
                  const grid=document.getElementById('grid');
                  grid.style.gridTemplateColumns='repeat(6,minmax(0,1fr))';
                  grid.style.gridAutoRows='105px';
                  grid.style.gap='8px';
                  for(const preview of grid.querySelectorAll('.preview'))preview.style.height='64px';
                  for(const body of grid.querySelectorAll('.card-body'))body.style.padding='5px';
                  const end=Date.now()+16000;
                  const records=()=>[...players.values()].filter(r=>r.playing);
                  while(records().length!==players.size){
                    if(Date.now()>end)throw Error(`Only ${records().length} of ${players.size} previews playing in ${innerWidth}×${innerHeight}; ${[...players.values()].filter(r=>r.visible).length} visible`);
                    await new Promise(r=>setTimeout(r,100));
                  }
                  const active=records();
                  if(grid.querySelector('video'))throw Error('Library allocated a video element');
                  if(active.some(r=>r.animation.naturalWidth>176||r.animation.naturalHeight>176))throw Error('Preview exceeded the size limit');
                  const data=await fetch(active.at(-1).animation.src).then(r=>r.arrayBuffer());
                  const decoder=new ImageDecoder({data,type:'image/webp'});
                  try{
                    await decoder.tracks.ready;
                    if(decoder.tracks.selectedTrack.frameCount<2)throw Error('The last visible card is static');
                  }finally{decoder.close();}
                  window.__preview={ok:true,count:active.length};
                }catch(e){window.__preview={error:e.message};}})();void 0;
                """);
            string preview = await Poll(main, "window.__preview", deadline);
            if (!preview.Contains("\"ok\":true")) throw new Exception("Library preview failed: " + preview);
            using (var image = File.Create(Path.Combine(root, "self-test.png"))) await main.View.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, image);
            var visibleMemory = Native.MemoryTree();
            string fpsBadge = await Poll(main, "document.querySelector('.card-metadata .fps:not([hidden])')?.textContent ?? null", deadline);
            if (fpsBadge != "\"12 FPS\"") throw new Exception("Unexpected APNG frame-rate badge: " + fpsBadge);
            await main.View.CoreWebView2.ExecuteScriptAsync("dance.library().then(items=>dance.configure(items[0].id));void 0;"); await Task.Delay(1000);
            AppWindow? panel = null;
            while ((panel = windows.Values.LastOrDefault(w => !w.Main && w.View?.CoreWebView2 != null)) == null) { if (DateTime.UtcNow > deadline) throw new Exception("Character controls did not become ready."); await Task.Delay(100); }
            await Task.Delay(300);
            await panel.View!.CoreWebView2.ExecuteScriptAsync("window.__test=null;(async()=>{try{const initial=await dance.controlsGet();if(initial.alignmentTargets.length!==1||document.getElementById('alignHeight').disabled)throw Error('Alignment target is missing');const aligned=await dance.controlsAction('align',{target:initial.alignmentTargets[0].id,mode:'height'});if(aligned.size!==260)throw Error('Match height did not reach controls');await dance.controlsAction('snap',false);for(const [k,v] of [['size',180],['fps',24],['opacity',.7],['flipX',true],['flipY',true],['sync',true],['restart',true],['lock',true],['lock',false]])await dance.controlsAction(k,k==='size'?v/(await dance.controlsGet()).originalSize*100:v);const s=await dance.controlsGet();if(s.size!==180||s.fps!==24||s.opacity!==.7||!s.flipX||!s.flipY||!s.synced||s.locked||s.snapAlignment!==false)throw Error(JSON.stringify(s));paint(s);window.__test={ok:true,controls:s};}catch(e){window.__test={error:e.stack};}})();void 0;");
            string controls = await Poll(panel, "window.__test", deadline); if (!controls.Contains("\"ok\":true")) throw new Exception(controls);
            using (var image = File.Create(Path.Combine(root, "self-test-alignment-controls.png"))) await panel.View!.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, image);
            panel.OutsideClick!.Check(new Point(panel.Left + panel.Width / 2, panel.Top + panel.Height / 2));
            await Task.Delay(50); if (panel.IsDisposed) throw new Exception("Clicking inside the controls dismissed them.");
            panel.OutsideClick.Check(new Point(panel.Left - 1, panel.Top));
            await Task.Delay(100); if (!panel.IsDisposed) throw new Exception("Clicking outside the controls did not dismiss them.");
            await main.View.CoreWebView2.ExecuteScriptAsync("""
                window.__audio=null;(async()=>{try{
                  await smartAudio.configReady;
                  await smartAudio.ready;
                  if(!document.getElementById('beatSync').checked||document.getElementById('beatSync').disabled||smartAudio.context?.state!=='running')throw Error('Saved Beat Sync did not start automatically');
                  if(await dance.beatEnabledGet()!==true)throw Error('Beat Sync preference was lost');
                  await setBeatEnabled(false);
                   if(await dance.beatEnabledGet()!==false)throw Error('Disabling Beat Sync was not saved');
                  const select=document.getElementById('beatCurve');
                  if(select.value!=='auto')throw Error('Automatic curve is not the default');
                  const labels=[...select.options].map(o=>o.textContent);
                  if(labels.some(s=>s.includes('\uFFFD'))||!labels[0].startsWith('Auto -'))throw Error('Broken curve labels: '+labels);
                  if(document.querySelector('.beat-curve-preview'))throw Error('Empty curve preview is still present');
                  select.focus();
                  if(getComputedStyle(select).outlineStyle!=='none')throw Error('Curve picker still has a focus outline');
                  document.getElementById('beatCurve').value='bullet';
                  document.getElementById('beatCurve').dispatchEvent(new Event('change'));
                  document.getElementById('beatIntensity').value='90';
                  document.getElementById('beatIntensity').dispatchEvent(new Event('input'));
                  document.getElementById('beatIntensity').dispatchEvent(new Event('change'));
                  await setBeatEnabled(true);await new Promise(r=>setTimeout(r,1500));
                  const messages=smartAudio.messages,engine=smartAudio.engine;
                   const saved=await dance.beatSettingsGet();
                  if(saved.curve!=='bullet'||saved.intensity!==.9)throw Error('Curve preferences did not persist: '+JSON.stringify(saved));
                  select.value='auto';select.dispatchEvent(new Event('change'));
                   dance.onBeat(s=>window.__testBeat=s);
                  // Feed a silent synthetic 120 BPM bass train through both real analysis branches.
                  smartAudio.source.disconnect();
                  const c=smartAudio.context,b=c.createBuffer(1,c.sampleRate*5,c.sampleRate),samples=b.getChannelData(0);
                  for(let i=0;i<samples.length;i++){
                    const t=i/c.sampleRate,p=(t+.4)%.5;
                    samples[i]=p<.035?.2*Math.sin(2*Math.PI*90*t)*Math.exp(-p*90):0;
                  }
                  const source=c.createBufferSource();source.buffer=b;
                  source.connect(smartAudio.node);source.connect(smartAudio.analyzer.input);source.start();
                  await new Promise(r=>setTimeout(r,4200));
                  const beat=window.__testBeat;
                  if(!beat?.rhythmActive||Math.abs(beat.bpm-120)>5||beat.curve!=='auto'||beat.activeCurve!=='bullet'||beat.intensity!==.9||beat.drive<.9)throw Error('Automatic beat curve did not reach host: '+JSON.stringify(beat));
                  source.stop();source.disconnect();await setBeatEnabled(false);
                  window.__audio={ok:messages>0,messages,engine,beat,saved,labels,noOutline:true,noEmptyBox:true};
                }catch(e){await smartAudio.stop();window.__audio={error:e.stack};}})();void 0;
                """);
            string audio = await Poll(main, "window.__audio", deadline);
            if (!audio.Contains("\"ok\":true")) throw new Exception(audio);
            await main.View.CoreWebView2.ExecuteScriptAsync("document.getElementById('settings').open=true;document.querySelector('.settings-menu').scrollTop=0;void 0;");
            await Task.Delay(100);
            using (var image = File.Create(Path.Combine(root, "self-test-beat-settings.png"))) await main.View.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, image);
            await main.View.CoreWebView2.ExecuteScriptAsync("document.getElementById('settings').open=false;void 0;");
            main.WindowState = FormWindowState.Minimized; await Task.Delay(12000);
            bool minimizedDisposed = main.View == null; main.WindowState = FormWindowState.Normal; await Task.Delay(2500);
            bool minimizedRecreated = main.View?.CoreWebView2 != null; main.Hide(); await Task.Delay(15000); bool disposed = main.View == null; var hiddenMemory = Native.MemoryTree(); ShowMain(); await Task.Delay(2500); bool recreated = main.View?.CoreWebView2 != null;
            File.WriteAllText(Path.Combine(root, "self-test.json"), JsonSerializer.Serialize(new { ok = minimizedDisposed && minimizedRecreated && disposed && recreated && audio.Contains("\"ok\":true"), library = JsonSerializer.Deserialize<object>(library), cards = JsonSerializer.Deserialize<object>(cards), preview = JsonSerializer.Deserialize<object>(preview), controls = JsonSerializer.Deserialize<object>(controls), audio = JsonSerializer.Deserialize<object>(audio), mediaTools = JsonSerializer.Deserialize<object>(mediaTools), minimizedViewDisposed = minimizedDisposed, minimizedViewRecreated = minimizedRecreated, hiddenViewDisposed = disposed, reopened = recreated, visibleMemory, hiddenMemory }));
        }
        catch (Exception ex) { File.WriteAllText(Path.Combine(root, "self-test.json"), JsonSerializer.Serialize(new { ok = false, error = ex.ToString() })); }
        // Exercise the same graceful shutdown request used by the installer.
        using var shutdown = EventWaitHandle.OpenExisting("Local\\DanceDeck.WebView2.Quit.Test");
        shutdown.Set();
    }
}
internal sealed class AppWindow : Form
{
    internal OutsideClickDismissal? OutsideClick;
    readonly DesktopApp app; readonly System.Windows.Forms.Timer idle = new() { Interval = 10000 }; readonly Queue<string> events = new(); Task? creating; bool domReady;
    public readonly int Id; public readonly bool Main; public bool AllowClose; public string? Url; public WebView2? View;
    public AppWindow(DesktopApp app, int id, JsonElement options)
    {
        this.app = app; Id = id; Main = !options.TryGetProperty("frame", out var frame) || frame.GetBoolean();
        Text = Main ? "Dance Deck" : "Character controls"; Icon = new Icon(Path.Combine(AppContext.BaseDirectory, "app", "assets", "icon.ico"));
        AutoScaleMode = AutoScaleMode.None; Size = new Size(options.GetProperty("width").GetInt32(), options.GetProperty("height").GetInt32());
        BackColor = Color.FromArgb(245, 240, 230); StartPosition = Main ? FormStartPosition.CenterScreen : FormStartPosition.Manual;
        if (options.TryGetProperty("x", out var x)) Location = new Point(x.GetInt32(), options.GetProperty("y").GetInt32());
        if (!Main) { FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; TopMost = true; MaximizeBox = false; MinimizeBox = false; } else MinimumSize = new Size(820, 600);
        FormClosing += (_, e) => { if (Main && !AllowClose) { e.Cancel = true; Hide(); foreach (var other in Application.OpenForms.Cast<Form>().Where(f => f != this).ToArray()) other.Close(); } };
        FormClosed += (_, _) => { OutsideClick?.Dispose(); OutsideClick = null; idle.Stop(); idle.Dispose(); View?.Dispose(); app.WindowClosed(this); };
        Shown += (_, _) => { if (!Main) OutsideClick = new OutsideClickDismissal(this); };
        VisibleChanged += (_, _) => { app.WindowEvent(this, Visible ? "show" : "hide"); UpdateViewState(); };
        Activated += (_, _) => { View?.Focus(); app.WindowEvent(this, "focus"); }; Deactivate += (_, _) => { app.WindowEvent(this, "blur"); if (!Main && !IsDisposed && !Disposing) Close(); };
        Move += (_, _) => { if (IsHandleCreated) app.WindowEvent(this, "move"); }; Resize += (_, _) => { if (IsHandleCreated) app.WindowEvent(this, WindowState == FormWindowState.Minimized ? "minimize" : "restore"); UpdateViewState(); };
        idle.Tick += (_, _) => { if (!Background || app.BeatActive || app.MediaToolActive) return; idle.Stop(); if (View != null) { Controls.Remove(View); View.Dispose(); View = null; } domReady = false; creating = null; events.Clear(); GC.Collect(1, GCCollectionMode.Optimized, false); };
    }
    bool Background => !Visible || WindowState == FormWindowState.Minimized;
    async void UpdateViewState() {
        if (!Main || IsDisposed || Disposing || AllowClose) return;
        if (Background) idle.Start();
        else { idle.Stop(); try { await EnsureView(); } catch { return; } }
        if (View?.CoreWebView2 is { } core)
            core.MemoryUsageTargetLevel = Background ? CoreWebView2MemoryUsageTargetLevel.Low : CoreWebView2MemoryUsageTargetLevel.Normal;
    }
    public Task EnsureView() { if (Url == null) return Task.CompletedTask; return creating ??= CreateView(); }
    async Task CreateView()
    {
        try
        {
            View = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = BackColor }; Controls.Add(View); await View.EnsureCoreWebView2Async(await app.Environment);
            var core = View.CoreWebView2; core.Settings.AreDevToolsEnabled = app.Testing; core.Settings.AreDefaultContextMenusEnabled = false; core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsNonClientRegionSupportEnabled = !Main;
            core.Settings.AreHostObjectsAllowed = false; core.Settings.IsGeneralAutofillEnabled = false; core.Settings.IsPasswordAutosaveEnabled = false;
            core.NewWindowRequested += (_, e) => e.Handled = true; core.NavigationStarting += (_, e) => { if (e.Uri != Url) e.Cancel = true; };
            core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny; core.DownloadStarting += (_, e) => e.Cancel = true;
            core.WebMessageReceived += (_, e) => app.Message(this, e);
            await core.AddScriptToExecuteOnDocumentCreatedAsync("window.__errors=[];window.addEventListener('error',e=>{window.__errors.push(e.message+' '+e.filename+':'+e.lineno);chrome.webview.postMessage({native:'diagnostic',text:e.message+' '+e.filename+':'+e.lineno})});window.addEventListener('unhandledrejection',e=>{window.__errors.push(String(e.reason?.stack||e.reason));chrome.webview.postMessage({native:'diagnostic',text:String(e.reason?.stack||e.reason)})});");
            core.DOMContentLoaded += (_, _) => { domReady = true; while (events.TryDequeue(out var value)) core.PostWebMessageAsJson(value); if (Visible && ActiveForm == this) View?.Focus(); if (Main) UpdateViewState(); app.WindowEvent(this, "dom-ready"); };
            core.ProcessFailed += (_, e) => app.Log("WebView process failed: " + e.ProcessFailedKind); core.Navigate(Url);
        }
        catch (Exception ex) { app.Log(ex.ToString()); creating = null; throw; }
    }
    public void Post(object value) { string json = JsonSerializer.Serialize(value); if (!domReady || View?.CoreWebView2 == null) { if ((View != null || Visible || !Main) && events.Count < 100) events.Enqueue(json); return; } View.CoreWebView2.PostWebMessageAsJson(json); }
}
internal static class Native
{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] internal static extern int SetCurrentProcessExplicitAppUserModelID(string appId);
    [DllImport("shell32.dll")] static extern int SHGetKnownFolderPath(in Guid id, uint flags, nint token, out nint path);
    internal static string DownloadsPath()
    {
        var id = new Guid("374DE290-123F-4565-9164-39C4925E467B");
        int result = SHGetKnownFolderPath(in id, 0x4000, 0, out nint path);
        try { Marshal.ThrowExceptionForHR(result); return Marshal.PtrToStringUni(path)!; }
        finally { Marshal.FreeCoTaskMem(path); }
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct ProcessEntry { public uint Size, Usage, Id; public nuint Heap; public uint Module, Threads, Parent; public int Priority; public uint Flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name; }
    [DllImport("kernel32.dll")] static extern nint CreateToolhelp32Snapshot(uint flags, uint id);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(nint snap, ref ProcessEntry entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(nint snap, ref ProcessEntry entry);
    internal static object MemoryTree(int rootId = 0)
    {
        var parents = new Dictionary<int, int>(); var snap = CreateToolhelp32Snapshot(2, 0); var entry = new ProcessEntry { Size = (uint)Marshal.SizeOf<ProcessEntry>(), Name = "" };
        try { if (Process32FirstW(snap, ref entry)) do { parents[(int)entry.Id] = (int)entry.Parent; } while (Process32NextW(snap, ref entry)); } finally { CloseHandle(snap); }
        var ids = new HashSet<int> { rootId == 0 ? System.Environment.ProcessId : rootId }; bool changed; do { changed = false; foreach (var p in parents) if (ids.Contains(p.Value)) changed |= ids.Add(p.Key); } while (changed);
        var processes = new List<object>(); long total = 0;
        foreach (int id in ids) try { if (rootId != 0 && id == System.Environment.ProcessId) continue; using var p = Process.GetProcessById(id); long bytes = p.PrivateMemorySize64; total += bytes; processes.Add(new { name = p.ProcessName, privateMB = Math.Round(bytes / 1048576d, 1) }); } catch (ArgumentException) { }
        return new { privateMB = Math.Round(total / 1048576d, 1), processes };
    }
    [DllImport("user32.dll")] internal static extern bool SetWindowPos(nint hwnd, nint after, int x, int y, int cx, int cy, uint flags);
    [DllImport("kernel32.dll")] static extern nint CreateJobObject(nint attributes, string? name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(nint job, int info, ref JobLimit value, uint length);
    [DllImport("kernel32.dll")] internal static extern bool AssignProcessToJobObject(nint job, nint process);
    [DllImport("kernel32.dll")] internal static extern bool CloseHandle(nint handle);
    [StructLayout(LayoutKind.Sequential)] struct BasicLimit { public long PerProcess, PerJob; public uint Flags; public nuint Min, Max; public uint Active; public nuint Affinity; public uint Priority, Scheduling; }
    [StructLayout(LayoutKind.Sequential)] struct Io { public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes; }
    [StructLayout(LayoutKind.Sequential)] struct JobLimit { public BasicLimit Basic; public Io Io; public nuint ProcessMemory, JobMemory, PeakProcess, PeakJob; }
    internal static nint CreateKillJob() { var job = CreateJobObject(0, null); var limit = new JobLimit { Basic = new BasicLimit { Flags = 0x2000 } }; if (job == 0 || !SetInformationJobObject(job, 9, ref limit, (uint)Marshal.SizeOf<JobLimit>())) throw new InvalidOperationException("Cannot create app process supervisor."); return job; }
}
