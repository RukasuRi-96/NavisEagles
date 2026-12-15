using System.IO.Compression;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;

namespace NavisEagles.Nwd.Update;

/// <summary>A published version of Eagles Clash Viewer.</summary>
public sealed record ReleaseInfo(Version Version, string Tag, string Name, string Notes, DateTime? Published,
    string AssetUrl, long AssetSize, string? Sha256, string? Sha256Url);

public enum UpdateState { Idle, Checking, UpToDate, Available, Downloading, Ready, Error }

/// <summary>
/// Finds newer versions of Eagles Clash Viewer among the GitHub releases of the project, downloads the
/// Windows package, checks it against the SHA-256 published with it, and unpacks it into a staging
/// folder. Installing (replacing the program's files) is done by <see cref="Installer"/> once the
/// program has closed.
/// </summary>
public sealed class Updater
{
    public const string DefaultSource = "https://api.github.com/repos/RukasuRi-96/NavisEagles";
    public const string AssetName = "ClashViewer-win-x64.zip";

    readonly HttpClient http;
    readonly string source;
    readonly string downloadPrefix;
    readonly string stagingRoot;
    readonly string installDir;
    readonly object gate = new();

    public Version Current { get; }
    public UpdateState State { get; private set; } = UpdateState.Idle;
    public double Fraction { get; private set; }
    public string Error { get; private set; } = "";
    public List<ReleaseInfo> Newer { get; private set; } = new();
    public string? StagedFolder { get; private set; }
    public DateTime? LastCheck { get; private set; }
    /// <summary>The newest version published on GitHub, newer or not than the running one; null when
    /// nothing has been published yet (or before the first check).</summary>
    public Version? NewestPublished { get; private set; }

    /// <param name="current">The running version.</param>
    /// <param name="stagingRoot">Folder for downloads, e.g. %LOCALAPPDATA%\NavisEagles\ClashViewer\updates.</param>
    /// <param name="installDir">The program's folder, which the update will replace.</param>
    /// <param name="source">GitHub API address of the repository (tests use a local server).</param>
    public Updater(Version current, string stagingRoot, string installDir, string source = DefaultSource, HttpClient? client = null)
    {
        Current = current;
        this.stagingRoot = stagingRoot;
        this.installDir = installDir;
        this.source = source.TrimEnd('/');
        // packages may only come from this repository's releases
        downloadPrefix = this.source.StartsWith("https://api.github.com/repos/", StringComparison.OrdinalIgnoreCase)
            ? "https://github.com/" + this.source["https://api.github.com/repos/".Length..] + "/releases/download/"
            : this.source + "/";
        http = client ?? new HttpClient { Timeout = TimeSpan.FromMinutes(10) };
        http.DefaultRequestHeaders.UserAgent.ParseAdd("ClashViewer-Updater/" + current.ToString(3));
    }

    public ReleaseInfo? Latest => Newer.FirstOrDefault();

    /// <summary>How long the automatic check at start-up reuses the last answer from GitHub. GitHub allows
    /// 60 checks an hour from one network address, which an office full of engineers would soon use up.</summary>
    public static readonly TimeSpan CacheAge = TimeSpan.FromHours(12);

    string CachePath => Path.Combine(stagingRoot, "last-check.json");
    // Newest is "" when nothing is published; it is missing (null) in caches written by 0.2.0 and 0.2.1,
    // which are then not used, as they cannot tell "nothing published" from "nothing newer".
    sealed record CheckCache(DateTime Time, List<ReleaseInfo> Releases, string? Newest = null);

    /// <summary>Start checking in the background (does nothing if a check or download is running).
    /// With <paramref name="allowCached"/>, an answer from the last <see cref="CacheAge"/> is used instead.</summary>
    public void BeginCheck(bool allowCached = false)
    {
        lock (gate)
        {
            if (State is UpdateState.Checking or UpdateState.Downloading) return;
            if (allowCached && ReadCache() is { } cached)
            {
                Newer = cached.Releases.Where(r => r.Version > Current).OrderByDescending(r => r.Version).ToList();
                LastCheck = cached.Time.ToLocalTime();
                NewestPublished = cached.Newest is { Length: > 0 } n && Version.TryParse(n, out var nv) ? nv : null;
                State = Newer.Count > 0 ? (IsStaged(Newer[0]) ? UpdateState.Ready : UpdateState.Available) : UpdateState.UpToDate;
                return;
            }
            State = UpdateState.Checking;
            Error = "";
        }
        _ = Task.Run(async () =>
        {
            try
            {
                var newer = await CheckAsync(CancellationToken.None);
                lock (gate)
                {
                    Newer = newer;
                    LastCheck = DateTime.Now;
                    State = newer.Count > 0 ? (IsStaged(newer[0]) ? UpdateState.Ready : UpdateState.Available) : UpdateState.UpToDate;
                }
            }
            catch (Exception e)
            {
                lock (gate) { State = UpdateState.Error; Error = Describe(e, "check for updates"); }
            }
        });
    }

    /// <summary>Start downloading the newest version in the background.</summary>
    public void BeginDownload()
    {
        ReleaseInfo? r;
        lock (gate)
        {
            r = Latest;
            if (r == null || State is UpdateState.Checking or UpdateState.Downloading) return;
            if (!CanWriteInstallFolder())
            {
                State = UpdateState.Error;
                Error = $"Eagles Clash Viewer cannot update itself because its folder ({installDir}) cannot be changed with your Windows account. " +
                        "Copy the Eagles Clash Viewer folder to Documents (or ask IT to update it), then try again.";
                return;
            }
            State = UpdateState.Downloading;
            Fraction = 0;
            Error = "";
        }
        _ = Task.Run(async () =>
        {
            try
            {
                var folder = await DownloadAsync(r, new Progress<double>(f => Fraction = f), CancellationToken.None);
                lock (gate) { StagedFolder = folder; State = UpdateState.Ready; Fraction = 1; }
            }
            catch (Exception e)
            {
                lock (gate) { State = UpdateState.Error; Error = Describe(e, "download the update"); }
            }
        });
    }

    static string Describe(Exception e, string what) => e switch
    {
        HttpRequestException or TaskCanceledException =>
            $"Could not {what}: GitHub could not be reached ({e.Message}). Check the internet connection, or try again later.",
        _ => $"Could not {what}: {e.Message}",
    };

    /// <summary>Releases newer than the running version, newest first.</summary>
    public async Task<List<ReleaseInfo>> CheckAsync(CancellationToken cancel)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, source + "/releases?per_page=30");
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/vnd.github+json"));
        using var res = await http.SendAsync(req, cancel);
        if ((int)res.StatusCode == 404) { NewestPublished = null; return new(); }   // no releases yet
        if ((int)res.StatusCode == 403 || (int)res.StatusCode == 429)
            throw new InvalidOperationException("GitHub asks to wait before checking again (too many checks from this network). Try again in an hour.");
        res.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(await res.Content.ReadAsStreamAsync(cancel));
        var list = new List<ReleaseInfo>();
        Version? newest = null;
        foreach (var rel in doc.RootElement.EnumerateArray())
        {
            if (Bool(rel, "draft") || Bool(rel, "prerelease")) continue;
            string tag = Str(rel, "tag_name");
            if (ParseVersion(tag) is not { } v) continue;
            if (HasPackage(rel) && (newest == null || v > newest)) newest = v;
            if (v <= Current) continue;
            string? url = null, sha = null, shaUrl = null;
            long size = 0;
            if (rel.TryGetProperty("assets", out var assets))
                foreach (var a in assets.EnumerateArray())
                {
                    string name = Str(a, "name");
                    if (name.Equals(AssetName, StringComparison.OrdinalIgnoreCase))
                    {
                        url = Str(a, "browser_download_url");
                        size = a.TryGetProperty("size", out var s) && s.TryGetInt64(out var n) ? n : 0;
                        string digest = Str(a, "digest");
                        if (digest.StartsWith("sha256:", StringComparison.OrdinalIgnoreCase)) sha = digest[7..].ToLowerInvariant();
                    }
                    else if (name.Equals(AssetName + ".sha256", StringComparison.OrdinalIgnoreCase)) shaUrl = Str(a, "browser_download_url");
                }
            if (url == null) continue;
            DateTime? published = DateTime.TryParse(Str(rel, "published_at"), null, System.Globalization.DateTimeStyles.RoundtripKind, out var p) ? p.ToLocalTime() : null;
            string title = Str(rel, "name");
            list.Add(new ReleaseInfo(v, tag, title.Length > 0 ? title : tag, Str(rel, "body"), published, url, size, sha, shaUrl));
        }
        list = list.OrderByDescending(r => r.Version).ToList();
        NewestPublished = newest;
        WriteCache(list, newest);
        return list;
    }

    static bool HasPackage(JsonElement rel) =>
        rel.TryGetProperty("assets", out var assets) && assets.ValueKind == JsonValueKind.Array &&
        assets.EnumerateArray().Any(a => Str(a, "name").Equals(AssetName, StringComparison.OrdinalIgnoreCase));

    CheckCache? ReadCache()
    {
        try
        {
            if (!File.Exists(CachePath)) return null;
            var c = JsonSerializer.Deserialize<CheckCache>(File.ReadAllBytes(CachePath));
            var age = DateTime.UtcNow - c!.Time.ToUniversalTime();
            return age >= TimeSpan.Zero && age < CacheAge && c.Releases != null && c.Newest != null ? c : null;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException or NullReferenceException) { return null; }
    }

    void WriteCache(List<ReleaseInfo> list, Version? newest)
    {
        try
        {
            Directory.CreateDirectory(stagingRoot);
            File.WriteAllBytes(CachePath, JsonSerializer.SerializeToUtf8Bytes(new CheckCache(DateTime.UtcNow, list, newest?.ToString(3) ?? "")));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    /// <summary>Download, verify and unpack a release; returns the folder holding the new ClashViewer.exe.</summary>
    public async Task<string> DownloadAsync(ReleaseInfo r, IProgress<double>? progress, CancellationToken cancel)
    {
        if (!r.AssetUrl.StartsWith(downloadPrefix, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("The update package is not on this project's GitHub releases page; it was not downloaded.");
        string expected = r.Sha256 ?? await ReadSha256Async(r, cancel)
            ?? throw new InvalidDataException("The release has no SHA-256 checksum, so the download could not be checked; it was not installed.");

        string dir = Path.Combine(stagingRoot, r.Version.ToString(3));
        if (Directory.Exists(dir)) Directory.Delete(dir, true);
        Directory.CreateDirectory(dir);
        string zipPath = Path.Combine(dir, AssetName);
        using (var res = await http.GetAsync(r.AssetUrl, HttpCompletionOption.ResponseHeadersRead, cancel))
        {
            res.EnsureSuccessStatusCode();
            long total = res.Content.Headers.ContentLength ?? r.AssetSize;
            await using var src = await res.Content.ReadAsStreamAsync(cancel);
            await using var dst = File.Create(zipPath);
            var buf = new byte[1 << 16];
            long done = 0;
            int n;
            while ((n = await src.ReadAsync(buf, cancel)) > 0)
            {
                await dst.WriteAsync(buf.AsMemory(0, n), cancel);
                done += n;
                if (total > 0) progress?.Report(Math.Min(0.99, (double)done / total));
            }
        }
        string actual;
        await using (var f = File.OpenRead(zipPath))
            actual = Convert.ToHexStringLower(await SHA256.HashDataAsync(f, cancel));
        if (!actual.Equals(expected, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("The downloaded file does not match its published SHA-256 checksum; it was deleted and not installed.");

        string unpacked = Path.Combine(dir, "files");
        ZipFile.ExtractToDirectory(zipPath, unpacked);   // refuses entries that would land outside the folder
        File.Delete(zipPath);
        string? root = FindProgram(unpacked) ?? throw new InvalidDataException("The update package does not contain ClashViewer.exe.");
        progress?.Report(1);
        return root;
    }

    async Task<string?> ReadSha256Async(ReleaseInfo r, CancellationToken cancel)
    {
        if (r.Sha256Url == null || !r.Sha256Url.StartsWith(downloadPrefix, StringComparison.OrdinalIgnoreCase)) return null;
        string text = await http.GetStringAsync(r.Sha256Url, cancel);
        var hex = text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? "";
        return hex.Length == 64 && hex.All(Uri.IsHexDigit) ? hex.ToLowerInvariant() : null;
    }

    static string? FindProgram(string dir)
    {
        if (File.Exists(Path.Combine(dir, "ClashViewer.exe"))) return dir;
        foreach (var sub in Directory.GetDirectories(dir))
            if (File.Exists(Path.Combine(sub, "ClashViewer.exe"))) return sub;
        return null;
    }

    bool IsStaged(ReleaseInfo r)
    {
        var folder = Path.Combine(stagingRoot, r.Version.ToString(3), "files");
        if (!Directory.Exists(folder)) return false;
        StagedFolder = FindProgram(folder);
        return StagedFolder != null;
    }

    bool CanWriteInstallFolder()
    {
        try
        {
            string probe = Path.Combine(installDir, $".write-test-{Environment.ProcessId}");
            File.WriteAllText(probe, "");
            File.Delete(probe);
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return false; }
    }

    /// <summary>"v1.2.3", "1.2" or "clash-viewer-v1.2.3" as a version; null if there is none.</summary>
    public static Version? ParseVersion(string tag)
    {
        int i = 0;
        while (i < tag.Length && !char.IsDigit(tag[i])) i++;
        int j = i;
        while (j < tag.Length && (char.IsDigit(tag[j]) || tag[j] == '.')) j++;
        if (!Version.TryParse(tag[i..j].Trim('.'), out var v)) return null;
        return new Version(v.Major, v.Minor, Math.Max(0, v.Build));
    }

    static string Str(JsonElement e, string name) => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
    static bool Bool(JsonElement e, string name) => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.True;

    /// <summary>Remove downloads of versions that are no longer needed.</summary>
    public void CleanStaging()
    {
        try
        {
            if (!Directory.Exists(stagingRoot)) return;
            foreach (var d in Directory.GetDirectories(stagingRoot))
                if (Version.TryParse(Path.GetFileName(d), out var v) && v <= Current) Directory.Delete(d, true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }
}

/// <summary>Replaces the program's files with a new version, putting the old ones back if anything fails.</summary>
public static class Installer
{
    /// <summary>Copy every file of <paramref name="from"/> into <paramref name="to"/>. Files of the web page
    /// folder (ui) that the new version no longer has are removed. Returns the number of files copied.</summary>
    public static int Install(string from, string to)
    {
        from = Path.GetFullPath(from);
        to = Path.GetFullPath(to);
        var moved = new List<string>();    // target files renamed to .old
        var added = new List<string>();    // target files that did not exist before
        try
        {
            int n = 0;
            foreach (var src in Directory.EnumerateFiles(from, "*", SearchOption.AllDirectories))
            {
                string rel = Path.GetRelativePath(from, src);
                string dst = Path.Combine(to, rel);
                Directory.CreateDirectory(Path.GetDirectoryName(dst)!);
                if (File.Exists(dst))
                {
                    File.Move(dst, dst + ".old", overwrite: true);
                    moved.Add(dst);
                }
                else added.Add(dst);
                File.Copy(src, dst);
                n++;
            }
            string ui = Path.Combine(to, "ui");
            if (Directory.Exists(ui))
                foreach (var f in Directory.EnumerateFiles(ui, "*", SearchOption.AllDirectories).ToList())
                {
                    if (f.EndsWith(".old", StringComparison.OrdinalIgnoreCase)) continue;
                    if (!File.Exists(Path.Combine(from, Path.GetRelativePath(to, f))))
                    {
                        File.Move(f, f + ".old", overwrite: true);
                        moved.Add(f);
                    }
                }
            CleanOld(to);
            return n;
        }
        catch
        {
            foreach (var f in added) TryDelete(f);
            foreach (var f in moved)
            {
                try { File.Move(f + ".old", f, overwrite: true); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            }
            throw;
        }
    }

    /// <summary>Delete leftover .old files (some may still be locked right after an update; they go next time).</summary>
    public static void CleanOld(string dir)
    {
        try
        {
            foreach (var f in Directory.EnumerateFiles(dir, "*.old", SearchOption.AllDirectories).ToList()) TryDelete(f);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    static void TryDelete(string f)
    {
        try { File.Delete(f); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }
}
