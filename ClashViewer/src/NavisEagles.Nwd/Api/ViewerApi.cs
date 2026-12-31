using System.Collections.Specialized;
using System.Text;
using System.Text.Json;
using NavisEagles.Nwd.Clash;
using NavisEagles.Nwd.Model;
using NavisEagles.Nwd.Reports;
using NavisEagles.Nwd.Update;
using NavisEagles.Nwd.Views;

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
public sealed partial class ViewerApi : IDisposable
{
    public static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    readonly object gate = new();
    NwdDocument? doc;
    Dictionary<int, ClashResult> byId = new();
    string state = "empty", stage = "", error = "", file = "";
    double fraction;
    int generation;
    readonly Dictionary<string, CancellationTokenSource> sceneChannels = new();

    public NwdDocument? Document => doc;

    /// <summary>Checks for and downloads new versions; null where updating is not offered.</summary>
    public Updater? Updates { get; init; }

    /// <summary>Installs a downloaded update (the desktop app closes and restarts); null where not possible.</summary>
    public Action<string>? ApplyUpdate { get; init; }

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
        StopComparison();   // it reads the file about to close
        RemoveAppended(-1);  // files appended to the one closing
        lock (gate)
        {
            gen = ++generation;
            // closed a little later: requests still being answered from it (a view, a scene) finish first
            if (doc is { } old) _ = Task.Delay(TimeSpan.FromSeconds(5)).ContinueWith(_ => old.Dispose(), TaskScheduler.Default);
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
                    MemoryTrim.Soon();
                }
                AddRecent(path);
                StartComparison();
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
            if (seg[1] == "update") return Update(method, seg.Length > 2 ? seg[2] : "");
            if (seg[1] == "compare") return Compare(method, seg, body);
            if (seg[1] == "review") return Review(method, seg, body);
            if (seg[1] == "viewxml") return ViewXml(method, seg, query, body);
            if (seg[1] == "append") return Append(method, seg, body);
            if (seg[1] == "exists" && method == "POST")   // is the NWD of a progress file still where it was saved?
            {
                var req = JsonSerializer.Deserialize<OpenRequest>(body ?? [], JsonOptions);
                return ApiResponse.Json(new { exists = req?.Path is { Length: > 0 } p && File.Exists(p) });
            }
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
                case "results" when seg.Length == 2:
                    return ApiResponse.Json(d.Clashes.AllResults.Select(r => Summary(d, r)));
                case "scene" when method == "POST":
                    return Scene(d, JsonSerializer.Deserialize<SceneRequest>(body ?? [], JsonOptions) ?? new SceneRequest());
                case "views" when seg.Length == 2:
                    return ApiResponse.Json(new { warning = d.Views.Warning, count = d.Views.All.Count, items = d.Views.Items.Select(ViewTree) });
                case "views" when seg.Length == 3 && int.TryParse(seg[2], out int vid):
                    return d.Views[vid] is { } view ? ApiResponse.Json(ViewDetail(view)) : ApiResponse.Error(404, "No such viewpoint.");
                case "tests" when seg.Length == 4 && seg[3] == "results" && int.TryParse(seg[2], out int ti):
                    if (ti < 0 || ti >= d.Clashes.Tests.Count) return ApiResponse.Error(404, "No such test.");
                    return ApiResponse.Json(d.Clashes.Tests[ti].Results.Select(r => Summary(d, r)));
                case "results" when seg.Length >= 3 && int.TryParse(seg[2], out int id):
                    if (!byId.TryGetValue(id, out var res)) return ApiResponse.Error(404, "No such clash.");
                    if (seg.Length == 3) return Detail(d, res);
                    if (seg[3] == "scene")
                    {
                        double margin = double.TryParse(query["margin"], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var m) ? m : 3;
                        // the nearest objects first, up to budget triangles (the view's Detail); all=1: every one
                        int most = query["all"] == "1" ? 30_000_000
                            : int.TryParse(query["budget"], out var bu) ? Math.Clamp(bu, 100_000, 9_000_000) : 1_500_000;
                        var bytes = SceneBuilder.Build(d, res, new SceneOptions { ContextMargin = Math.Clamp(margin, 0, 100), UnitsPerMetre = d.UnitsPerMetre, MaxContextTriangles = most }, out _);
                        MemoryTrim.Soon();
                        return new ApiResponse(200, "application/octet-stream", bytes);
                    }
                    break;
                // node and fragment numbers past the open file's own are those of appended files (see Append)
                case "nodes" when seg.Length == 4 && seg[3] == "properties" && int.TryParse(seg[2], out int node):
                    return node >= 0 ? NodeAt(d, node, true) : ApiResponse.Error(404, "No such object.");
                case "nodes" when seg.Length == 3 && int.TryParse(seg[2], out int one):
                    return one >= 0 ? NodeAt(d, one, false) : ApiResponse.Error(404, "No such object.");
                case "tree" when seg.Length == 2:
                    return TreeAt(d, int.TryParse(query["parent"], out int par) ? par : -1, int.TryParse(query["offset"], out int off) ? off : 0);
                case "bounds" when method == "POST":
                    return BoundsAt(d, JsonSerializer.Deserialize<BoundsRequest>(body ?? [], JsonOptions)?.Nodes);
                case "fragments" when seg.Length == 3 && int.TryParse(seg[2], out int frag):
                    return frag >= 0 ? FragmentAt(d, frag) : ApiResponse.Error(404, "No such object.");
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

    public sealed record BoundsRequest(int[]? Nodes);

    /// <summary>
    /// What some selection tree nodes span, with everything under them, in the file's coordinates (a section box
    /// around the selection); shapes 0 when none of them has a shape.
    /// </summary>
    static (double[] Min, double[] Max, int Shapes) BoundsOf(NwdDocument d, IEnumerable<int> nodes)
    {
        double[] min = [double.MaxValue, double.MaxValue, double.MaxValue], max = [double.MinValue, double.MinValue, double.MinValue];
        if (d.Fragments is not { } fr) return (min, max, 0);
        int shapes = 0, covered = -1;
        // in tree order, so that a node inside one already measured (a part and its whole) is not measured twice
        foreach (var top in nodes.Where(n => n >= 0 && n < d.Tree.Count).Distinct().Order().Take(100_000))
        {
            if (top < covered) continue;
            int end = d.Tree.SubtreeEnd(top);
            covered = end;
            for (int n = top; n < end; n++)
                foreach (var f in fr.OfNode(n))
                {
                    if (fr.Primitive[f] != 4) continue;   // lines are not drawn
                    int b = 6 * f;
                    for (int k = 0; k < 3; k++)
                    {
                        min[k] = Math.Min(min[k], fr.Box[b + k]);
                        max[k] = Math.Max(max[k], fr.Box[b + 3 + k]);
                    }
                    shapes++;
                }
        }
        return (min, max, shapes);
    }

    /// <summary>A camera view to draw (see <see cref="ViewRequest"/>), and the clash whose items to highlight.</summary>
    public sealed class SceneRequest
    {
        public string? Channel { get; init; }
        public double[]? Position { get; init; }
        public double[]? Direction { get; init; }
        public double[]? Up { get; init; }
        public bool Orthographic { get; init; }
        public double Fov { get; init; } = Math.PI / 4;
        public double Height { get; init; } = 10;
        public double Aspect { get; init; } = 1.6;
        public double[][]? Planes { get; init; }
        public double[]? BoxMin { get; init; }
        public double[]? BoxMax { get; init; }
        /// <summary>Only the model reaching into this box besides the clash items (see <see cref="ViewRequest.AroundMin"/>).</summary>
        public double[]? AroundMin { get; init; }
        public double[]? AroundMax { get; init; }
        public bool ItemsOnly { get; init; }
        public int? Clash { get; init; }
        /// <summary>Several clashes shown together: all their items are highlighted.</summary>
        public int[]? Clashes { get; init; }
        public int Budget { get; init; } = 1_500_000;
        public double MinSize { get; init; } = 0.003;
        /// <summary>Every object in view, however small: Budget is then the size of one page (see Skip).</summary>
        public bool All { get; init; }
        /// <summary>Base64 bit set of the fragments the view already draws (bit f: fragment f).</summary>
        public string? Skip { get; init; }
        public bool SelectedOnly { get; init; }
        public double[]? Origin { get; init; }
        /// <summary>3: answer in the "NWS3" layout of <see cref="ViewStreamBuilder"/>, sending only the shapes not in <see cref="Have"/>.</summary>
        public int Format { get; init; }
        /// <summary>The shapes the view already holds: a bit set (bit i: shape i), base64-encoded.</summary>
        public string? Have { get; init; }
        /// <summary>Selection tree nodes hidden, or drawn see-through, with everything under them.</summary>
        public VisibilityStep[]? Visibility { get; init; }
        public int[]? SelectNodes { get; init; }

        /// <summary>The same request with other nodes hidden, see-through or selected.</summary>
        public SceneRequest With(VisibilityStep[]? visibility, int[]? selectNodes) => new()
        {
            Channel = Channel, Position = Position, Direction = Direction, Up = Up, Orthographic = Orthographic, Fov = Fov,
            Height = Height, Aspect = Aspect, Planes = Planes, BoxMin = BoxMin, BoxMax = BoxMax, AroundMin = AroundMin,
            AroundMax = AroundMax, ItemsOnly = ItemsOnly, Clash = Clash, Clashes = Clashes, Budget = Budget, MinSize = MinSize,
            All = All, Skip = Skip, SelectedOnly = SelectedOnly, Origin = Origin, Format = Format, Have = Have,
            Visibility = visibility, SelectNodes = selectNodes,
        };
    }

    ApiResponse Scene(NwdDocument d, SceneRequest q)
    {
        if (q.Position is not { Length: 3 } || q.Direction is not { Length: 3 } || q.Up is not { Length: 3 })
            return ApiResponse.Error(400, "Camera missing.");
        if (d.Geometry == null) return ApiResponse.Error(409, "This file has no geometry to show.");
        var shown = (q.Clashes ?? []).Append(q.Clash ?? -1)
            .Select(id => byId.GetValueOrDefault(id)).OfType<ClashResult>().Distinct().ToList();
        int[]? i1 = null, i2 = null;
        if (shown.Count > 0)
        {
            i1 = shown.SelectMany(res => new[] { res.Item1.Comp, res.Item1.Leaf }).Where(n => n >= 0).Distinct().ToArray();
            i2 = shown.SelectMany(res => new[] { res.Item2.Comp, res.Item2.Leaf }).Where(n => n >= 0).Distinct().ToArray();
        }
        return BuildView(d, q, i1, i2, 1, null, null, withAppended: true);
    }

    /// <summary>Draws what the camera of <paramref name="q"/> sees, with i1 and i2 highlighted.</summary>
    /// <param name="withAppended">Also draw the files appended to the open one (see Append).</param>
    ApiResponse BuildView(NwdDocument d, SceneRequest q, int[]? i1, int[]? i2, double frameScale, double[]? frameOffset, bool[]? hidden, bool withAppended = false)
    {
        byte[]? skip = null;
        try { if (!string.IsNullOrEmpty(q.Skip)) skip = Convert.FromBase64String(q.Skip); }
        catch (FormatException) { return ApiResponse.Error(400, "Skip is not base64."); }
        // a newer request on the same channel (the same 3D view) makes this one pointless
        // models an appended file holds a newer copy of are left out (unless the user shows them again)
        if (withAppended && hidden == null) hidden = OlderHidden(d);
        var cts = new CancellationTokenSource();
        string channel = q.Channel ?? "";
        lock (sceneChannels)
        {
            if (sceneChannels.TryGetValue(channel, out var old)) old.Cancel();
            sceneChannels[channel] = cts;
        }
        try
        {
            var view = new ViewRequest
            {
                Position = q.Position!, Direction = q.Direction!, Up = q.Up!, Orthographic = q.Orthographic,
                Fov = q.Fov, Height = q.Height, Aspect = q.Aspect, Planes = q.Planes, BoxMin = q.BoxMin, BoxMax = q.BoxMax,
                AroundMin = q.AroundMin, AroundMax = q.AroundMax, ItemsOnly = q.ItemsOnly,
                Item1 = i1, Item2 = i2, Budget = Math.Clamp(q.Budget, 10_000, 9_000_000), MinSize = q.All ? 0 : Math.Clamp(q.MinSize, 0, 0.5),
                Skip = skip, SelectedOnly = q.SelectedOnly,
                Origin = q.Origin, FrameScale = frameScale, FrameOffset = frameOffset, Hidden = hidden,
                Visibility = q.Visibility, SelectNodes = q.SelectNodes,
            };
            byte[] bytes;
            if (q.Format == 3)
            {
                byte[] have = [];
                try { if (!string.IsNullOrEmpty(q.Have)) have = Convert.FromBase64String(q.Have); }
                catch (FormatException) { return ApiResponse.Error(400, "Have is not base64."); }
                var extra = withAppended ? AppendedSources(d, view, q) : [];
                bytes = extra.Count == 0 ? ViewStreamBuilder.Build(d, view, have, cts.Token, out _)
                    : ViewStreamBuilder.Build([new StreamSource(d, view, 0, 0), .. extra], have, cts.Token, out _);
            }
            else bytes = ViewSceneBuilder.Build(d, view, cts.Token, out _);
            MemoryTrim.Soon();
            return new ApiResponse(200, "application/octet-stream", bytes);
        }
        catch (OperationCanceledException)
        {
            // not an error: a newer view was asked for. An empty answer tells the viewer to drop it.
            return new ApiResponse(200, "application/octet-stream", []);
        }
        finally
        {
            lock (sceneChannels)
                if (sceneChannels.TryGetValue(channel, out var cur) && cur == cts) sceneChannels.Remove(channel);
            cts.Dispose();
        }
    }

    ApiResponse Update(string method, string action)
    {
        var u = Updates;
        if (u == null) return ApiResponse.Json(new { supported = false });
        if (method == "POST")
        {
            switch (action)
            {
                case "check": u.BeginCheck(); break;
                case "check-auto": u.BeginCheck(allowCached: true); break;   // at start-up: an answer from the last hours will do
                case "download": u.BeginDownload(); break;
                case "apply" when u.State == UpdateState.Ready && u.StagedFolder != null && ApplyUpdate != null:
                    ApplyUpdate(u.StagedFolder);
                    return ApiResponse.Json(new { supported = true, restarting = true });
                case "apply":
                    return ApiResponse.Error(409, ApplyUpdate == null ? "Installing updates is only possible in the desktop app." : "The update is not downloaded yet.");
                default: return ApiResponse.Error(404, "Not found");
            }
        }
        return ApiResponse.Json(new
        {
            supported = true,
            current = u.Current.ToString(3),
            state = u.State.ToString().ToLowerInvariant(),
            fraction = u.Fraction,
            error = u.Error,
            lastCheck = u.LastCheck,
            newestPublished = u.NewestPublished?.ToString(3),
            canApply = ApplyUpdate != null,
            releases = u.Newer.Select(r => new { version = r.Version.ToString(3), name = r.Name, notes = r.Notes, published = r.Published }),
        });
    }

    static object Camera(Viewpoint vp) => new
    {
        position = vp.Position,
        direction = vp.Direction,
        up = vp.Up,
        orthographic = vp.Projection == Projection.Orthographic,
        fov = vp.FieldOfView,
        height = vp.ViewHeight,
        aspect = vp.AspectRatio,
    };

    static object ViewTree(SavedItem item) => item switch
    {
        SavedFolder f => new { type = "folder", name = f.Name, children = f.Children.Select(ViewTree).ToList() } as object,
        SavedView v => new
        {
            type = "view", id = v.Id, name = v.Name, markups = v.Redlines.Count, comments = v.Comments.Count,
            sections = v.Planes.Count, note = v.Notes.FirstOrDefault() ?? v.Comments.FirstOrDefault()?.Body ?? "",
        },
        _ => new { type = "unknown", name = item.Name },
    };

    static object ViewDetail(SavedView v) => new
    {
        id = v.Id,
        name = v.Name,
        folders = v.Folders,
        camera = Camera(v.Camera),
        planes = v.Planes.Select(p => p.Point.Concat(p.Normal).ToArray()),
        redlines = v.Redlines.Select(r => new
        {
            kind = r.Kind.ToString().ToLowerInvariant(), points = r.Points, text = r.Text,
            color = $"#{r.Color:x6}", thickness = r.Thickness,
        }),
        notes = v.Notes,
        comments = v.Comments.Select(c => new { author = c.Author, body = c.Body, time = c.Time }),
    };
    /// <summary>Compare: add what became of each clash in the newer file (Excel and CSV).</summary>
    public sealed record ExportRequest(int[]? Ids, Dictionary<string, string>? Snapshots, bool Compare = false);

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
            folders = t.Folders,
            selectionA = t.SelectionA,
            selectionB = t.SelectionB,
            tolerance = t.Tolerance,
            lastRun = t.LastRun,
            total = t.Results.Count,
            // what Navisworks' Clashes column shows: each clash group that holds clashes counts once
            navisworks = t.Children.Count(c => c is ClashResult || c is ClashGroup { Children.Count: > 0 }),
            counts = Enum.GetValues<ClashStatus>().ToDictionary(s => s.ToString(), s => t.Results.Count(r => r.Status == s)),
        });
        var models = d.Tree.ModelFiles().Select(i => d.Tree.Name(i)).ToList();
        return ApiResponse.Json(new
        {
            file = d.Path,
            name = Path.GetFileName(d.Path),
            size = d.Container.FileLength,
            models,
            objects = d.Tree.Count,
            unitsPerMetre = d.UnitsPerMetre,
            hasGeometry = d.Geometry != null,
            bounds = d.ModelBounds is { } b ? new { min = b.Min, max = b.Max } : null,
            background = d.Background is { } bg ? new { mode = bg.Mode, colors = bg.Colors.Select(c => $"#{c:x6}").ToArray() } : null,
            views = d.Views.All.Count,
            warnings = d.Warnings,
            clashWarning = d.Clashes.Warning,
            tests,
        });
    }

    internal static object ItemSummary(ItemInfo i, int nodeBase = 0) => new
    {
        node = i.Node + nodeBase, label = i.Label, name = i.Name, type = i.Type, category = i.Category, family = i.Family,
        typeName = i.TypeName, elementId = i.ElementId, ifcGuid = i.IfcGuid, model = i.Model, level = i.Level, layer = i.Layer,
    };

    static object Summary(NwdDocument d, ClashResult r) => new
    {
        id = r.Id,
        test = r.Test.Name,
        testIndex = d.Clashes.Tests.IndexOf(r.Test),
        folder = r.Test.FolderPath,
        name = r.Name,
        group = r.Group?.Name,
        status = r.Status.ToString(),
        customStatus = r.CustomStatus,
        groupStatus = r.Group?.CustomStatus ?? "",
        priority = ClashTable.Priority(r),
        distance = r.Distance,
        point = r.Point.Select(v => Math.Round(v, 3)).ToArray(),
        found = r.Found,
        assignedTo = r.AssignedTo,
        approvedBy = r.ApprovedBy,
        description = r.Description,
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
            viewpoint = vp == null ? null : Camera(vp),
            comments = r.Comments.Select(c => new { author = c.Author, body = c.Body, time = c.Time }),
            item1 = Item(r.Item1),
            item2 = Item(r.Item2),
        });
    }

    /// <summary>
    /// The object a click on a shape selects: the Revit element it belongs to (the nearest node above it with an
    /// Element ID), else, as Navisworks' "First Object", the geometry's parent unless that is a model file or a layer.
    /// </summary>
    internal static int ObjectOf(NwdDocument d, int node)
    {
        var t = d.Tree;
        if (node < 0 || node >= t.Count) return node;
        int k = 0;
        for (int a = node; a >= 0 && k < 8 && !t.IsPartition(a); a = t.Parent(a), k++)
        {
            try
            {
                if (d.PropertiesOf(a).Any(c => c.Name == "Element ID" || c.Name == "Element" && c.Properties.Any(p => p.Name == "Id")))
                    return a;
            }
            catch (Exception e) when (e is InvalidDataException or EndOfStreamException or ArgumentOutOfRangeException or IndexOutOfRangeException or OverflowException)
            {
                break;
            }
        }
        if (!t.IsGeometry(node)) return node;
        int p = t.Parent(node);
        if (p < 0 || t.IsPartition(p) || t.ClassName(p).Equals("Layer", StringComparison.OrdinalIgnoreCase)) return node;
        return p;
    }

    /// <summary>An object of the selection tree: what it is, where it is in the tree, and its properties.</summary>
    /// <param name="nodeBase">What the API adds to the file's node numbers (a file appended to the open one).</param>
    /// <param name="appendedFrom">The appended file the object is in (null: the open file).</param>
    internal static object NodeDetail(NwdDocument d, int node, int nodeBase = 0, string? appendedFrom = null)
    {
        var i = d.Item(node);
        return new
        {
            summary = ItemSummary(i, nodeBase),
            appended = appendedFrom,
            path = d.Tree.PathTo(node).Select(n => new { node = n + nodeBase, name = TreeName(d, n) }),
            uniqueId = i.UniqueId,
            workset = i.Workset,
            handle = i.Handle,
            properties = Properties(d, node),
        };
    }

    static string TreeName(NwdDocument d, int n)
    {
        var name = d.Tree.Name(n);
        return name.Length > 0 ? name : d.Tree.ClassName(n);
    }

    const int BranchPage = 1000;

    /// <summary>One branch of the selection tree (parent -1: the top), a page at a time.</summary>
    internal static object TreeBranch(NwdDocument d, int parent, int offset, int nodeBase = 0, string? appendedFrom = null, Func<int, string?>? replacedBy = null)
    {
        var t = d.Tree;
        IEnumerable<int> kids = parent < 0 ? t.Roots() : parent < t.Count ? t.Children(parent) : [];
        var all = kids.ToList();
        offset = Math.Clamp(offset, 0, all.Count);
        return new
        {
            parent = parent < 0 ? parent : parent + nodeBase,
            total = all.Count,
            offset,
            items = all.Skip(offset).Take(BranchPage).Select(n => TreeRow(d, n, nodeBase, appendedFrom, replacedBy?.Invoke(n))),
        };
    }

    /// <param name="replacedBy">The appended file whose newer copy of this model file is shown in its place.</param>
    static object TreeRow(NwdDocument d, int n, int nodeBase, string? appendedFrom, string? replacedBy = null)
    {
        var t = d.Tree;
        return new
        {
            node = n + nodeBase,
            name = TreeName(d, n),
            type = t.ClassName(n),
            kids = t.SubtreeEnd(n) > n + 1,
            geometry = t.IsGeometry(n),
            file = t.IsPartition(n),
            appended = appendedFrom,
            replaced = replacedBy,
        };
    }

    internal static object Properties(NwdDocument d, int node)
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
        var now = req?.Compare == true ? NowForExport() : null;
        if (now != null) stem += " checked";
        return format switch
        {
            "xlsx" => new ApiResponse(200, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ClashTable.Xlsx(d, only, now), stem + ".xlsx"),
            "csv" => new ApiResponse(200, "text/csv; charset=utf-8", ClashTable.Csv(d, only, now), stem + ".csv"),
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
        CloseAfter();
        RemoveAppended(-1);
        lock (gate) { generation++; doc?.Dispose(); doc = null; }
    }
}
