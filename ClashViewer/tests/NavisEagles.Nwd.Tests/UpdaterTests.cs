using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using NavisEagles.Nwd.Update;

namespace NavisEagles.Nwd.Tests;

public sealed class UpdaterTests : IDisposable
{
    readonly string root = Path.Combine(Path.GetTempPath(), "cv-update-tests-" + Guid.NewGuid().ToString("N"));
    readonly HttpListener listener = new();
    readonly Dictionary<string, byte[]> files = new();
    readonly string baseUrl;

    public UpdaterTests()
    {
        Directory.CreateDirectory(root);
        int port;
        using (var probe = new TcpListener(IPAddress.Loopback, 0)) { probe.Start(); port = ((IPEndPoint)probe.LocalEndpoint).Port; probe.Stop(); }
        baseUrl = $"http://localhost:{port}/repos/team/tool";
        listener.Prefixes.Add($"http://localhost:{port}/");   // localhost needs no admin rights on Windows
        listener.Start();
        _ = Task.Run(async () =>
        {
            while (listener.IsListening)
            {
                HttpListenerContext ctx;
                try { ctx = await listener.GetContextAsync(); } catch { return; }
                string path = ctx.Request.Url!.AbsolutePath;
                if (files.TryGetValue(path, out var body)) { ctx.Response.StatusCode = 200; ctx.Response.OutputStream.Write(body); }
                else ctx.Response.StatusCode = 404;
                ctx.Response.Close();
            }
        });
    }

    public void Dispose()
    {
        listener.Stop();
        try { Directory.Delete(root, true); } catch (IOException) { }
    }

    static byte[] Package(string version)
    {
        using var ms = new MemoryStream();
        using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, true))
        {
            void Add(string name, string text)
            {
                using var w = new StreamWriter(zip.CreateEntry(name).Open());
                w.Write(text);
            }
            Add("ClashViewer.exe", "exe " + version);
            Add("ui/index.html", "<html>" + version);
        }
        return ms.ToArray();
    }

    void Publish(byte[] zip, string? digest, bool shaFile, string? assetUrl = null)
    {
        string sha = Convert.ToHexStringLower(SHA256.HashData(zip));
        files["/repos/team/tool/dl/v0.3.0/ClashViewer-win-x64.zip"] = zip;
        files["/repos/team/tool/dl/v0.3.0/ClashViewer-win-x64.zip.sha256"] = Encoding.ASCII.GetBytes(sha + "  ClashViewer-win-x64.zip\n");
        string asset(string name, string extra = "") => $$"""{"name":"{{name}}","size":{{zip.Length}},"browser_download_url":"{{baseUrl}}/dl/v0.3.0/{{name}}"{{extra}}}""";
        string main = assetUrl == null
            ? asset("ClashViewer-win-x64.zip", digest == null ? "" : $",\"digest\":\"sha256:{digest}\"")
            : $$"""{"name":"ClashViewer-win-x64.zip","size":1,"browser_download_url":"{{assetUrl}}"}""";
        string assets = main + (shaFile ? "," + asset("ClashViewer-win-x64.zip.sha256") : "");
        files["/repos/team/tool/releases"] = Encoding.UTF8.GetBytes($$"""
            [
              {"tag_name":"v0.4.0-beta","name":"beta","prerelease":true,"draft":false,"body":"","assets":[{{assets}}]},
              {"tag_name":"v0.3.0","name":"Faster views","prerelease":false,"draft":false,"body":"- Filters\n- Viewpoints","published_at":"2026-12-01T10:00:00Z","assets":[{{assets}}]},
              {"tag_name":"v0.2.1","name":"","prerelease":false,"draft":false,"body":"Fixes","assets":[]},
              {"tag_name":"v0.1.0","name":"Old","prerelease":false,"draft":false,"body":"","assets":[{{assets}}]}
            ]
            """);
    }

    Updater Make() => new(new Version(0, 2, 0), Path.Combine(root, "staging"), Path.Combine(root, "app"), baseUrl);

    [Fact]
    public void ReadsVersionsFromTags()
    {
        Assert.Equal(new Version(1, 2, 3), Updater.ParseVersion("v1.2.3"));
        Assert.Equal(new Version(1, 2, 0), Updater.ParseVersion("1.2"));
        Assert.Equal(new Version(0, 3, 0), Updater.ParseVersion("clash-viewer-v0.3.0"));
        Assert.Null(Updater.ParseVersion("latest"));
    }

    [Fact]
    public async Task FindsNewerReleasesAndInstallsAVerifiedDownload()
    {
        var zip = Package("0.3.0");
        Publish(zip, Convert.ToHexStringLower(SHA256.HashData(zip)), shaFile: false);
        var u = Make();
        var newer = await u.CheckAsync(CancellationToken.None);
        // the beta, the release without a package and the older version are left out
        var r = Assert.Single(newer);
        Assert.Equal(new Version(0, 3, 0), r.Version);
        Assert.Equal("Faster views", r.Name);
        Assert.Contains("Filters", r.Notes);

        string staged = await u.DownloadAsync(r, null, CancellationToken.None);
        Assert.Equal("exe 0.3.0", File.ReadAllText(Path.Combine(staged, "ClashViewer.exe")));

        // install over an older copy of the program
        string app = Path.Combine(root, "app");
        Directory.CreateDirectory(Path.Combine(app, "ui"));
        File.WriteAllText(Path.Combine(app, "ClashViewer.exe"), "exe 0.2.0");
        File.WriteAllText(Path.Combine(app, "ui", "old.js"), "gone in 0.3.0");
        File.WriteAllText(Path.Combine(app, "notes.txt"), "kept");
        Assert.Equal(2, Installer.Install(staged, app));
        Assert.Equal("exe 0.3.0", File.ReadAllText(Path.Combine(app, "ClashViewer.exe")));
        Assert.False(File.Exists(Path.Combine(app, "ui", "old.js")));
        Assert.True(File.Exists(Path.Combine(app, "notes.txt")));
        Assert.Empty(Directory.GetFiles(app, "*.old", SearchOption.AllDirectories));
    }

    [Fact]
    public async Task UsesThePublishedChecksumFile()
    {
        var zip = Package("0.3.0");
        Publish(zip, digest: null, shaFile: true);
        var u = Make();
        var r = Assert.Single(await u.CheckAsync(CancellationToken.None));
        string staged = await u.DownloadAsync(r, null, CancellationToken.None);
        Assert.True(File.Exists(Path.Combine(staged, "ClashViewer.exe")));
    }

    [Fact]
    public async Task RefusesTamperedOrForeignDownloads()
    {
        var zip = Package("0.3.0");
        Publish(zip, new string('0', 64), shaFile: false);
        var u = Make();
        var r = Assert.Single(await u.CheckAsync(CancellationToken.None));
        var e = await Assert.ThrowsAsync<InvalidDataException>(() => u.DownloadAsync(r, null, CancellationToken.None));
        Assert.Contains("checksum", e.Message);

        Publish(zip, digest: null, shaFile: false);
        r = Assert.Single(await u.CheckAsync(CancellationToken.None));
        e = await Assert.ThrowsAsync<InvalidDataException>(() => u.DownloadAsync(r, null, CancellationToken.None));
        Assert.Contains("SHA-256", e.Message);

        Publish(zip, null, false, assetUrl: "https://example.com/ClashViewer-win-x64.zip");
        r = Assert.Single(await u.CheckAsync(CancellationToken.None));
        e = await Assert.ThrowsAsync<InvalidDataException>(() => u.DownloadAsync(r, null, CancellationToken.None));
        Assert.Contains("releases page", e.Message);
    }

    [Fact]
    public async Task StartUpCheckReusesARecentAnswer()
    {
        var zip = Package("0.3.0");
        Publish(zip, Convert.ToHexStringLower(SHA256.HashData(zip)), shaFile: false);
        Assert.Single(await Make().CheckAsync(CancellationToken.None));
        files.Remove("/repos/team/tool/releases");            // GitHub now answers "no releases"

        var u = Make();
        u.BeginCheck(allowCached: true);                      // uses the saved answer, without asking GitHub
        Assert.Equal(UpdateState.Available, u.State);
        Assert.Equal(new Version(0, 3, 0), u.Latest!.Version);

        u.BeginCheck();                                       // the Update button always asks GitHub
        for (int i = 0; i < 100 && u.State == UpdateState.Checking; i++) await Task.Delay(50);
        Assert.Equal(UpdateState.UpToDate, u.State);

        var newer = new Updater(new Version(0, 3, 0), Path.Combine(root, "staging"), Path.Combine(root, "app"), baseUrl);
        newer.BeginCheck(allowCached: true);
        Assert.Equal(UpdateState.UpToDate, newer.State);
    }

    [Fact]
    public async Task NoReleasesMeansUpToDate()
    {
        var u = Make();
        Assert.Empty(await u.CheckAsync(CancellationToken.None));
        Assert.Null(u.NewestPublished);   // the Update window then says nothing is published, not "latest version"
    }

    [Fact]
    public async Task KnowsTheNewestPublishedVersionWhenNothingIsNewer()
    {
        Publish(Package("0.3.0"), null, true);
        var u = new Updater(new Version(0, 3, 0), Path.Combine(root, "staging"), Path.Combine(root, "app"), baseUrl);
        Assert.Empty(await u.CheckAsync(CancellationToken.None));
        Assert.Equal(new Version(0, 3, 0), u.NewestPublished);   // v0.2.1 has no package, the beta is skipped

        // the start-up check reuses the answer, including that something is published
        var again = new Updater(new Version(0, 3, 0), Path.Combine(root, "staging"), Path.Combine(root, "app"), baseUrl);
        again.BeginCheck(allowCached: true);
        Assert.Equal(UpdateState.UpToDate, again.State);
        Assert.Equal(new Version(0, 3, 0), again.NewestPublished);
    }

    [Fact]
    public void FailedInstallPutsTheOldFilesBack()
    {
        string from = Path.Combine(root, "new"), to = Path.Combine(root, "target");
        Directory.CreateDirectory(from);
        Directory.CreateDirectory(to);
        File.WriteAllText(Path.Combine(from, "a.dll"), "new a");
        File.WriteAllText(Path.Combine(from, "b.dll"), "new b");
        File.WriteAllText(Path.Combine(to, "a.dll"), "old a");
        Directory.CreateDirectory(Path.Combine(to, "b.dll"));    // a folder where a file must go: the copy fails
        var e = Assert.ThrowsAny<Exception>(() => Installer.Install(from, to));
        Assert.True(e is IOException or UnauthorizedAccessException, e.ToString());
        Assert.Equal("old a", File.ReadAllText(Path.Combine(to, "a.dll")));
        Assert.False(File.Exists(Path.Combine(to, "a.dll.old")));
    }
}
