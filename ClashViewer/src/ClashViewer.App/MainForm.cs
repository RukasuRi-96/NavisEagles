using System.Collections.Specialized;
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Web;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using NavisEagles.Nwd.Api;
using NavisEagles.Nwd.Update;

namespace NavisEagles.ClashViewer;

/// <summary>
/// The desktop window: a WebView2 browser control showing the viewer page. The page and the
/// local API are served from inside this process under https://clashviewer.local/; nothing
/// goes over the network.
/// </summary>
public sealed class MainForm : Form
{
    const string Origin = "https://clashviewer.local";

    readonly WebView2 web = new() { Dock = DockStyle.Fill };
    readonly ViewerApi api;
    readonly string settingsDir;
    readonly string uiDir;
    readonly string? startupFile;
    readonly string? selfTestDir;
    string? lastFolder;

    /// <summary>Started by the updater after installing a new version: say so once the page is up.</summary>
    [System.ComponentModel.DesignerSerializationVisibility(System.ComponentModel.DesignerSerializationVisibility.Hidden)]
    public bool JustUpdated { get; init; }

    public MainForm(string? file, string? selfTest = null)
    {
        startupFile = file;
        selfTestDir = selfTest;
        settingsDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "NavisEagles", "ClashViewer");
        uiDir = Path.Combine(AppContext.BaseDirectory, "ui");
        var version = typeof(MainForm).Assembly.GetName().Version ?? new Version(0, 0, 0);
        var updater = selfTest == null
            ? new Updater(new Version(version.Major, version.Minor, Math.Max(0, version.Build)), Path.Combine(settingsDir, "updates"), AppContext.BaseDirectory)
            : null;
        api = new ViewerApi { SettingsDirectory = settingsDir, Updates = updater, ApplyUpdate = updater == null ? null : StartUpdate };
        if (updater != null)
            Task.Run(() => { Installer.CleanOld(AppContext.BaseDirectory); updater.CleanStaging(); });

        Text = "NavisEagles";
        using (var s = typeof(MainForm).Assembly.GetManifestResourceStream("app.ico"))
            if (s != null) Icon = new Icon(s);
        var area = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1600, 900);
        Size = new Size(Math.Min(1680, area.Width), Math.Min(980, area.Height));
        StartPosition = FormStartPosition.CenterScreen;
        if (area.Width < 1500) WindowState = FormWindowState.Maximized;
        MinimumSize = new Size(1000, 600);
        Controls.Add(web);
        Load += async (_, _) => await InitAsync();
        FormClosed += (_, _) => api.Dispose();
    }

    async Task InitAsync()
    {
        try
        {
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(settingsDir, "WebView2"));
            await web.EnsureCoreWebView2Async(env);
        }
        catch (Exception ex) when (selfTestDir != null)
        {
            Directory.CreateDirectory(selfTestDir);
            File.WriteAllText(Path.Combine(selfTestDir, "selftest.txt"), "result: FAIL\nWebView2 could not start: " + ex);
            Environment.ExitCode = 1;
            Close();
            return;
        }
        catch (WebView2RuntimeNotFoundException)
        {
            MessageBox.Show(this,
                "NavisEagles needs the Microsoft Edge WebView2 Runtime, which is part of Windows 10 and 11 but is missing on this computer.\n\n" +
                "Ask IT to install the \"Evergreen\" WebView2 Runtime from Microsoft, then start NavisEagles again.",
                "NavisEagles", MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
            return;
        }

        var core = web.CoreWebView2;
        core.Settings.AreDevToolsEnabled = Environment.GetEnvironmentVariable("CLASHVIEWER_DEVTOOLS") == "1";
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = true;
        core.Settings.AreBrowserAcceleratorKeysEnabled = core.Settings.AreDevToolsEnabled;
        core.AddWebResourceRequestedFilter(Origin + "/*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += OnRequest;
        core.WebMessageReceived += OnMessage;
        core.DownloadStarting += OnDownload;
        core.NewWindowRequested += (_, e) => e.Handled = true;
        core.NavigationStarting += (_, e) =>
        {
            // stay on the viewer page (a dropped file would otherwise replace it)
            if (!e.Uri.StartsWith(Origin + "/", StringComparison.OrdinalIgnoreCase)) e.Cancel = true;
        };
        core.DocumentTitleChanged += (_, _) => Text = core.DocumentTitle;
        core.ContainsFullScreenElementChanged += (_, _) => SetFullScreen(core.ContainsFullScreenElement);

        if (startupFile != null) Open(startupFile);
        if (selfTestDir != null) core.NavigationCompleted += async (_, e) => await SelfTestAsync(e.IsSuccess, e.WebErrorStatus.ToString());
        if (JustUpdated)
        {
            var v = typeof(MainForm).Assembly.GetName().Version;
            core.NavigationCompleted += (_, _) => Post(new { type = "updated", version = v?.ToString(3) });
        }
        web.Source = new Uri(Origin + "/index.html");
    }

    FormWindowState windowBeforeFull = FormWindowState.Normal;
    bool fullScreen;

    /// <summary>The page asked for full screen (the 3D view alone): the window covers the whole screen, without its frame.</summary>
    void SetFullScreen(bool on)
    {
        if (on == fullScreen) return;
        fullScreen = on;
        SuspendLayout();
        if (on)
        {
            windowBeforeFull = WindowState;
            // a maximised window keeps its frame: go back to normal first so the frameless one covers the taskbar too
            WindowState = FormWindowState.Normal;
            FormBorderStyle = FormBorderStyle.None;
            WindowState = FormWindowState.Maximized;
        }
        else
        {
            FormBorderStyle = FormBorderStyle.Sizable;
            WindowState = windowBeforeFull;
        }
        ResumeLayout();
    }

    /// <summary>Used by the build to check the packaged app on Windows.</summary>
    async Task SelfTestAsync(bool navigated, string navStatus)
    {
        var report = new StringBuilder();
        report.AppendLine($"navigation: {(navigated ? "ok" : "failed " + navStatus)}");
        string wanted = startupFile != null ? "workspace" : "empty";
        string state = "";
        bool ok = false;
        for (int i = 0; i < 120; i++)
        {
            await Task.Delay(500);
            string raw = await web.CoreWebView2.ExecuteScriptAsync(
                "JSON.stringify({started: window.__appStarted === true, screen: ['empty','loading','error','workspace'].find(id => !document.getElementById(id).hidden), " +
                "busy: !document.getElementById('viewerBusy').hidden, rows: document.querySelectorAll('#resultsBody tr.row').length, errors: window.__errors || []})");
            try
            {
                state = JsonSerializer.Deserialize<string>(raw) ?? "";
                using var d = JsonDocument.Parse(state);
                string screen = d.RootElement.TryGetProperty("screen", out var sc) ? sc.GetString() ?? "" : "";
                bool busy = d.RootElement.TryGetProperty("busy", out var b) && b.GetBoolean();
                if ((screen == wanted || screen == "error") && !busy)
                {
                    ok = navigated && screen == wanted
                        && d.RootElement.TryGetProperty("started", out var st) && st.GetBoolean()
                        && d.RootElement.TryGetProperty("errors", out var er) && er.GetArrayLength() == 0;
                    break;
                }
            }
            catch (JsonException) { state = raw; }
        }
        await Task.Delay(1500);
        report.Insert(0, $"result: {(ok ? "PASS" : "FAIL")}\n");
        report.AppendLine("page: " + state);
        Environment.ExitCode = ok ? 0 : 1;
        Directory.CreateDirectory(selfTestDir!);
        await using (var png = File.Create(Path.Combine(selfTestDir!, "selftest.png")))
            await web.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, png);
        File.WriteAllText(Path.Combine(selfTestDir!, "selftest.txt"), report.ToString());
        Close();
    }

    /// <summary>Start the downloaded version in its install mode, then close so it can replace this one.</summary>
    void StartUpdate(string stagedFolder)
    {
        BeginInvoke(() =>
        {
            try
            {
                var start = new ProcessStartInfo(Path.Combine(stagedFolder, "ClashViewer.exe"))
                {
                    UseShellExecute = false,
                    WorkingDirectory = stagedFolder,
                };
                start.ArgumentList.Add("--apply-update");
                start.ArgumentList.Add(AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar));
                start.ArgumentList.Add("--wait-pid");
                start.ArgumentList.Add(Environment.ProcessId.ToString());
                if (api.Document?.Path is { } open)
                {
                    start.ArgumentList.Add("--reopen");
                    start.ArgumentList.Add(open);
                }
                Process.Start(start);
                Close();
            }
            catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or IOException)
            {
                Post(new { type = "error", message = "The update could not be started: " + ex.Message });
            }
        });
    }

    void Open(string path)
    {
        lastFolder = Path.GetDirectoryName(path);
        api.Open(path);
        Post(new { type = "opening" });
    }

    void OpenAfter(string path)
    {
        lastFolder = Path.GetDirectoryName(path);
        api.OpenAfter(path);
        Post(new { type = "comparing" });
    }

    void Append(string path)
    {
        lastFolder = Path.GetDirectoryName(path);
        var why = api.AppendFile(path);
        Post(why == null ? new { type = "appending" } : new { type = "error", message = why });
    }

    void Post(object message)
    {
        if (web.CoreWebView2 != null) web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(message, ViewerApi.JsonOptions));
    }

    async void OnRequest(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        var deferral = e.GetDeferral();
        try
        {
            var uri = new Uri(e.Request.Uri);
            string path = uri.AbsolutePath;
            string method = e.Request.Method;
            byte[]? body = null;
            if (e.Request.Content != null)
            {
                using var ms = new MemoryStream();
                e.Request.Content.CopyTo(ms);
                body = ms.ToArray();
            }
            NameValueCollection query = HttpUtility.ParseQueryString(uri.Query);
            ApiResponse res = await Task.Run(() => path.StartsWith("/api/") ? api.Handle(method, path, query, body) : StaticFile(path));
            var headers = new StringBuilder();
            headers.Append("Content-Type: ").Append(res.ContentType).Append("\r\n");
            headers.Append("Cache-Control: no-store\r\n");
            if (res.FileName != null) headers.Append("Content-Disposition: attachment; filename=\"").Append(res.FileName).Append("\"\r\n");
            e.Response = web.CoreWebView2.Environment.CreateWebResourceResponse(
                new MemoryStream(res.Body), res.Status, res.Status == 200 ? "OK" : "Error", headers.ToString());
        }
        catch (Exception ex)
        {
            e.Response = web.CoreWebView2.Environment.CreateWebResourceResponse(
                new MemoryStream(Encoding.UTF8.GetBytes(ex.Message)), 500, "Error", "Content-Type: text/plain");
        }
        finally
        {
            deferral.Complete();
        }
    }

    ApiResponse StaticFile(string path)
    {
        string rel = path == "/" ? "index.html" : Uri.UnescapeDataString(path.TrimStart('/'));
        string full = Path.GetFullPath(Path.Combine(uiDir, rel));
        if (!full.StartsWith(Path.GetFullPath(uiDir), StringComparison.OrdinalIgnoreCase) || !File.Exists(full))
            return ApiResponse.Error(404, "Not found");
        string type = Path.GetExtension(full).ToLowerInvariant() switch
        {
            ".html" => "text/html; charset=utf-8",
            ".js" => "text/javascript; charset=utf-8",
            ".css" => "text/css; charset=utf-8",
            ".svg" => "image/svg+xml",
            ".png" => "image/png",
            _ => "application/octet-stream",
        };
        return new ApiResponse(200, type, File.ReadAllBytes(full));
    }

    void OnMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        string type = "";
        string? path = null;
        try
        {
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            if (doc.RootElement.TryGetProperty("type", out var t)) type = t.GetString() ?? "";
            if (doc.RootElement.TryGetProperty("path", out var p)) path = p.GetString();
        }
        catch (JsonException) { return; }

        switch (type)
        {
            case "open":
                using (var dlg = new OpenFileDialog
                {
                    Title = "Open a Navisworks file",
                    Filter = "Navisworks files (*.nwd;*.nwc)|*.nwd;*.nwc|All files (*.*)|*.*",
                    InitialDirectory = lastFolder ?? Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
                })
                {
                    if (dlg.ShowDialog(this) == DialogResult.OK) Open(dlg.FileName);
                }
                break;
            case "openAfter":
                using (var dlg = new OpenFileDialog
                {
                    Title = "Open the newer Navisworks file to check the clashes against",
                    Filter = "Navisworks files (*.nwd)|*.nwd|All files (*.*)|*.*",
                    InitialDirectory = lastFolder ?? Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
                })
                {
                    if (dlg.ShowDialog(this) == DialogResult.OK) OpenAfter(dlg.FileName);
                }
                break;
            case "append":
                using (var dlg = new OpenFileDialog
                {
                    Title = "Append a Navisworks file to the one open",
                    Filter = "Navisworks files (*.nwc;*.nwd)|*.nwc;*.nwd|All files (*.*)|*.*",
                    Multiselect = true,
                    InitialDirectory = lastFolder ?? Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
                })
                {
                    if (dlg.ShowDialog(this) == DialogResult.OK) foreach (var f in dlg.FileNames) Append(f);
                }
                break;
            case "appendPath" when path != null && File.Exists(path):
                Append(path);
                break;
            case "openAfterPath" when path != null && File.Exists(path):
                OpenAfter(path);
                break;
            case "dropAfter":
                var afterFiles = e.AdditionalObjects?.OfType<CoreWebView2File>().Select(f => f.Path).ToList() ?? new();
                var afterNwd = afterFiles.FirstOrDefault(f => f.EndsWith(".nwd", StringComparison.OrdinalIgnoreCase)) ?? afterFiles.FirstOrDefault();
                if (afterNwd != null) OpenAfter(afterNwd);
                break;
            case "openPath" when path != null && File.Exists(path):
                Open(path);
                break;
            case "openPath":
                Post(new { type = "error", message = "That file is no longer there." });
                break;
            case "drop":
                var files = e.AdditionalObjects?.OfType<CoreWebView2File>().Select(f => f.Path).ToList() ?? new();
                var nwd = files.FirstOrDefault(f => f.EndsWith(".nwd", StringComparison.OrdinalIgnoreCase));
                var nwcs = files.Where(f => f.EndsWith(".nwc", StringComparison.OrdinalIgnoreCase)).ToList();
                // NWC files dropped on an open NWD are appended to it, as Navisworks does; an NWD opens in its place
                if (nwd == null && nwcs.Count > 0 && api.Document != null) foreach (var f in nwcs) Append(f);
                else if ((nwd ?? files.FirstOrDefault()) is { } first) Open(first);
                break;
        }
    }

    void OnDownload(object? sender, CoreWebView2DownloadStartingEventArgs e)
    {
        var deferral = e.GetDeferral();
        BeginInvoke(() =>
        {
            try
            {
                string suggested = Path.GetFileName(e.ResultFilePath);
                string ext = Path.GetExtension(suggested);
                using var dlg = new SaveFileDialog
                {
                    Title = ext == ".xml" ? "Save the review for Navisworks" : ext == ".ecv" ? "Save your progress" : "Save the report",
                    FileName = suggested,
                    Filter = ext switch
                    {
                        ".xlsx" => "Excel workbook (*.xlsx)|*.xlsx",
                        ".csv" => "CSV file (*.csv)|*.csv",
                        ".bcfzip" => "BCF file (*.bcfzip)|*.bcfzip",
                        ".html" => "HTML report (*.html)|*.html",
                        ".xml" => "Navisworks viewpoints XML (*.xml)|*.xml",
                        ".ecv" => "NavisEagles progress (*.ecv)|*.ecv",
                        _ => "All files (*.*)|*.*",
                    },
                    InitialDirectory = lastFolder ?? Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
                    OverwritePrompt = true,
                };
                if (dlg.ShowDialog(this) == DialogResult.OK)
                {
                    e.ResultFilePath = dlg.FileName;
                    e.Handled = true;
                    string target = dlg.FileName;
                    e.DownloadOperation.StateChanged += (_, _) =>
                    {
                        if (e.DownloadOperation.State == CoreWebView2DownloadState.Completed) Post(new { type = "saved", path = target });
                        else if (e.DownloadOperation.State == CoreWebView2DownloadState.Interrupted) Post(new { type = "error", message = "The file could not be saved." });
                    };
                }
                else
                {
                    e.Cancel = true;
                }
            }
            finally
            {
                deferral.Complete();
            }
        });
    }
}
