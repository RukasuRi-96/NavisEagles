using System.Collections.Specialized;
using System.Text;
using System.Text.Json;
using NavisEagles.Nwd.Clash;
using NavisEagles.Nwd.Model;
using NavisEagles.Nwd.Reports;

namespace NavisEagles.Nwd.Api;

public sealed record ApiResponse(int Status, string ContentType, byte[] Body, string? FileName = null)
{
    public static ApiResponse Json(object o, int status = 200) =>
        new(status, "application/json; charset=utf-8", JsonSerializer.SerializeToUtf8Bytes(o, ViewerApi.JsonOptions));
    public static ApiResponse Error(int status, string message) => Json(new { error = message }, status);
}

/// <summary>
/// The viewer's local API, used by the desktop window (through WebView2) and by the
/// command-line preview server. Everything runs on this computer; nothing is sent anywhere.
/// </summary>
public sealed class ViewerApi : IDisposable
{
    public static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    readonly object gate = new();
    NwdDocument? doc;
    Dictionary<int, ClashResult> byId = new();
    string state = "empty", stage = "", error = "", file = "";
    double fraction;
    int generation;

    public NwdDocument? Document => doc;

    /// <summary>Folder for the recent-files list; null keeps no list.</summary>
    public string? SettingsDirectory { get; init; }

    string? RecentFile => SettingsDirectory == null ? null : Path.Combine(SettingsDirectory, "recent.json");

    public sealed record RecentEntry(string Path, string Name, DateTime Opened);

    public List<RecentEntry> Recent()
    {
        try
        {
            if (RecentFile is not { } f || !File.Exists(f)) return new();
            var list = JsonSerializer.Deserialize<List<RecentEntry>>(File.ReadAllBytes(f), JsonOptions) ?? new();
            return list.Where(e => File.Exists(e.Path)).ToList();
        }
        catch (Exception e) when (e is IOException or JsonException or UnauthorizedAccessException) { return new(); }
    }

    void AddRecent(string path)
    {
        try
        {
            if (RecentFile is not { } f) return;
            var list = Recent().Where(e => !string.Equals(e.Path, path, StringComparison.OrdinalIgnoreCase)).ToList();
            list.Insert(0, new RecentEntry(path, Path.GetFileName(path), DateTime.Now));
            Directory.CreateDirectory(SettingsDirectory!);
            File.WriteAllBytes(f, JsonSerializer.SerializeToUtf8Bytes(list.Take(10).ToList(), JsonOptions));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    /// <summary>Start loading a file in the background; the page follows progress through /api/status.</summary>
    public void Open(string path)
    {
        int gen;
        lock (gate)
        {
            gen = ++generation;
            doc?.Dispose();
            doc = null;
            byId = new();
            state = "loading"; stage = "Opening"; fraction = 0; error = ""; file = path;
        }
        Task.Run(() =>
        {
            try
            {
                var d = NwdDocument.Open(path, new SyncProgress(p =>
                {
                    lock (gate) if (gen == generation) { stage = p.Stage; fraction = p.Fraction; }
                }));
                lock (gate)
                {
                    if (gen != generation) { d.Dispose(); return; }
                    doc = d;
                    byId = d.Clashes.AllResults.ToDictionary(r => r.Id);
                    state = "ready"; stage = "Ready"; fraction = 1;
                }
                AddRecent(path);
            }
            catch (Exception e)
            {
                lock (gate)
                {
                    if (gen != generation) return;
                    state = "error";
                    error = e is InvalidDataException or IOException or UnauthorizedAccessException
                        ? e.Message
                        : $"Could not read this file ({e.GetType().Name}: {e.Message}).";
                }
            }
        });
    }

    sealed class SyncProgress(Action<LoadProgress> a) : IProgress<LoadProgress>
    {
        public void Report(LoadProgress value) => a(value);
    }

    public ApiResponse Handle(string method, string path, NameValueCollection query, byte[]? body = null)
    {
        try
        {
            var seg = path.Trim('/').Split('/', StringSplitOptions.RemoveEmptyEntries);
            if (seg.Length < 2 || seg[0] != "api") return ApiResponse.Error(404, "Not found");
            if (seg[1] == "status") return Status();
            if (seg[1] == "recent") return ApiResponse.Json(Recent());
            if (seg[1] == "open" && method == "POST")
            {
                var req = JsonSerializer.Deserialize<OpenRequest>(body ?? [], JsonOptions);
                if (req?.Path is not { Length: > 0 } p || !File.Exists(p)) return ApiResponse.Error(400, "File not found.");
                Open(p);
                return Status();
            }
            var d = doc;
            if (d == null) return ApiResponse.Error(409, "No file is open.");
            switch (seg[1])
            {
                case "doc": return Doc(d);
                case "tests" when seg.Length == 4 && seg[3] == "results" && int.TryParse(seg[2], out int ti):
                    if (ti < 0 || ti >= d.Clashes.Tests.Count) return ApiResponse.Error(404, "No such test.");
                    return ApiResponse.Json(d.Clashes.Tests[ti].Results.Select(r => Summary(d, r)));
                case "results" when seg.Length >= 3 && int.TryParse(seg[2], out int id):
                    if (!byId.TryGetValue(id, out var res)) return ApiResponse.Error(404, "No such clash.");
                    if (seg.Length == 3) return Detail(d, res);
                    if (seg[3] == "scene")
                    {
                        double margin = double.TryParse(query["margin"], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var m) ? m : 3;
                        var bytes = SceneBuilder.Build(d, res, new SceneOptions { ContextMargin = Math.Clamp(margin, 0, 100) }, out _);
                        return new ApiResponse(200, "application/octet-stream", bytes);
                    }
                    break;
                case "nodes" when seg.Length == 4 && seg[3] == "properties" && int.TryParse(seg[2], out int node):
                    return ApiResponse.Json(Properties(d, node));
                case "export" when seg.Length == 3:
                    return Export(d, seg[2], method == "POST" ? JsonSerializer.Deserialize<ExportRequest>(body ?? [], JsonOptions) : null);
            }
            return ApiResponse.Error(404, "Not found");
        }
        catch (Exception e)
        {
            return ApiResponse.Error(500, e.Message);
        }
    }

    public sealed record OpenRequest(string? Path);
    public sealed record ExportRequest(int[]? Ids, Dictionary<string, string>? Snapshots);

    ApiResponse Status()
    {
        lock (gate)
            return ApiResponse.Json(new { state, stage, fraction, error, file, name = Path.GetFileName(file) });
    }

    static ApiResponse Doc(NwdDocument d)
    {
        var tests = d.Clashes.Tests.Select((t, i) => new
        {
            index = i,
            name = t.Name,
            selectionA = t.SelectionA,
            selectionB = t.SelectionB,
            tolerance = t.Tolerance,
            lastRun = t.LastRun,
            total = t.Results.Count,
            counts = Enum.GetValues<ClashStatus>().ToDictionary(s => s.ToString(), s => t.Results.Count(r => r.Status == s)),
        });
        var models = Enumerable.Range(0, d.Tree.Count).Where(i => d.Tree.Depth(i) == 0).Select(i => d.Tree.Name(i)).ToList();
        return ApiResponse.Json(new
        {
            file = d.Path,
            name = Path.GetFileName(d.Path),
            size = d.Container.FileLength,
            models,
            objects = d.Tree.Count,
            hasGeometry = d.Geometry != null,
            warnings = d.Warnings,
            tests,
        });
    }

    static object ItemSummary(ItemInfo i) => new
    {
        node = i.Node, label = i.Label, name = i.Name, type = i.Type, category = i.Category, family = i.Family,
        typeName = i.TypeName, elementId = i.ElementId, ifcGuid = i.IfcGuid, model = i.Model, level = i.Level, layer = i.Layer,
    };

    static object Summary(NwdDocument d, ClashResult r) => new
    {
        id = r.Id,
        name = r.Name,
        group = r.Group?.Name,
        status = r.Status.ToString(),
        distance = r.Distance,
        found = r.Found,
        assignedTo = r.AssignedTo,
        approvedBy = r.ApprovedBy,
        level = ClashTable.Level(d, r),
        comments = r.Comments.Count,
        item1 = ItemSummary(d.Item(r.Item1.Node)),
        item2 = ItemSummary(d.Item(r.Item2.Node)),
    };

    static ApiResponse Detail(NwdDocument d, ClashResult r)
    {
        object Item(ClashItemRef refItem)
        {
            var i = d.Item(refItem.Node);
            return new
            {
                summary = ItemSummary(i),
                path = i.Path,
                uniqueId = i.UniqueId,
                workset = i.Workset,
                handle = i.Handle,
                leaf = refItem.Leaf,
                properties = Properties(d, refItem.Node),
            };
        }
        var vp = r.Viewpoint;
        return ApiResponse.Json(new
        {
            summary = Summary(d, r),
            guid = r.Guid,
            test = new { name = r.Test.Name, selectionA = r.Test.SelectionA, selectionB = r.Test.SelectionB, tolerance = r.Test.Tolerance },
            point = r.Point,
            point2 = r.Point2,
            boxMin = r.BoxMin,
            boxMax = r.BoxMax,
            approved = r.Approved,
            resolved = r.Resolved,
            viewpoint = vp == null ? null : new { position = vp.Position, direction = vp.Direction, up = vp.Up, fov = vp.FieldOfView },
            comments = r.Comments.Select(c => new { author = c.Author, body = c.Body, time = c.Time }),
            item1 = Item(r.Item1),
            item2 = Item(r.Item2),
        });
    }

    static object Properties(NwdDocument d, int node)
    {
        bool revit = d.Item(node).IsRevit;
        return d.PropertiesOf(node).Select(c => new
        {
            name = c.Name,
            properties = c.Properties.Select(p => new[] { p.Name, p.Display(revit) }),
        });
    }

    ApiResponse Export(NwdDocument d, string format, ExportRequest? req)
    {
        IEnumerable<ClashResult>? only = req?.Ids is { Length: > 0 } ids ? ids.Where(byId.ContainsKey).Select(i => byId[i]).ToList() : null;
        Func<ClashResult, byte[]?>? snap = null;
        if (req?.Snapshots is { Count: > 0 } shots)
            snap = r => shots.TryGetValue(r.Id.ToString(), out var b64) && b64.Length > 0 ? DecodePng(b64) : null;
        string stem = Path.GetFileNameWithoutExtension(d.Path) + " clashes";
        return format switch
        {
            "xlsx" => new ApiResponse(200, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ClashTable.Xlsx(d), stem + ".xlsx"),
            "csv" => new ApiResponse(200, "text/csv; charset=utf-8", ClashTable.Csv(d), stem + ".csv"),
            "bcf" => new ApiResponse(200, "application/octet-stream", BcfWriter.Write(d, only, snap), stem + ".bcfzip"),
            "html" => new ApiResponse(200, "text/html; charset=utf-8", HtmlReport.Write(d, only, snap), stem + ".html"),
            _ => ApiResponse.Error(400, "Unknown export format."),
        };
    }

    static byte[]? DecodePng(string dataUrl)
    {
        int comma = dataUrl.IndexOf(',');
        try { return Convert.FromBase64String(comma >= 0 ? dataUrl[(comma + 1)..] : dataUrl); }
        catch (FormatException) { return null; }
    }

    public void Dispose()
    {
        lock (gate) { generation++; doc?.Dispose(); doc = null; }
    }
}
