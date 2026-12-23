using System.Text.Json;
using NavisEagles.Nwd.Compare;
using NavisEagles.Nwd.Model;

namespace NavisEagles.Nwd.Api;

/// <summary>
/// Append: NWC or NWD files drawn together with the one open, as Navisworks' Append does, for example the latest
/// NWC exported from Revit next to the consultant's NWD, to check it. Each appended file keeps its own selection
/// tree, objects and shapes; the API numbers them past the open file's own (node, fragment and shape numbers), so
/// the 3D views, the selection tree, properties, hiding and section boxes work on them as on the open file.
/// </summary>
public sealed partial class ViewerApi
{
    sealed class Appended
    {
        public int Id;
        public required string Path;
        public required NwdDocument Base;     // the open file it was appended to
        public NwdDocument? Doc;
        public string State = "loading", Stage = "Opening", Error = "";
        public double Fraction;
        /// <summary>A point p of the open file is Scale * p + Offset in this file.</summary>
        public double Scale = 1;
        public double[] Offset = [0, 0, 0];
        public double AutoScale = 1;
        public bool ScaleChosen;
        /// <summary>Model files of the open file that this file holds a newer copy of (open file's node numbers).</summary>
        public int[] Older = [];
        /// <summary>Leave the older copies out of the views (as when they are hidden in Navisworks).</summary>
        public bool HideOlder = true;
        public string Note = "";
        public int NodeBase, FragBase, ShapeBase;
    }

    readonly object appendGate = new();
    readonly List<Appended> appended = new();
    int appendSerial, nodeNext, fragNext, shapeNext;
    NwdDocument? appendBase;

    /// <summary>The appended files ready to draw for the open file <paramref name="d"/>, in the order appended.</summary>
    List<Appended> ReadyAppended(NwdDocument d)
    {
        lock (appendGate) return appended.Where(a => a.State == "ready" && a.Base == d && a.Doc != null).ToList();
    }

    /// <summary>Opens a file to append in the background.</summary>
    public string? AppendFile(string path)
    {
        NwdDocument? b;
        lock (gate) b = state == "ready" ? doc : null;
        if (b == null) return "Open an NWD first.";
        var a = new Appended { Path = path, Base = b };
        lock (appendGate)
        {
            if (appended.Any(x => x.Base == b && string.Equals(x.Path, path, StringComparison.OrdinalIgnoreCase) && x.State != "error"))
                return "This file is already appended.";
            a.Id = ++appendSerial;
            appended.Add(a);
        }
        Task.Run(() =>
        {
            try
            {
                var d = NwdDocument.Open(path, new SyncProgress(p => { lock (appendGate) { a.Stage = p.Stage; a.Fraction = p.Fraction; } }));
                if (d.Fragments == null || d.Geometry == null)
                {
                    var why = d.Warnings.FirstOrDefault(w => w.Contains("geometry", StringComparison.OrdinalIgnoreCase)) ?? "It has no 3D model to show.";
                    d.Dispose();
                    throw new InvalidDataException(why);
                }
                var (scale, note) = Align(b, d, path);
                var older = OlderCopies(b, d, path);
                lock (appendGate)
                {
                    if (!appended.Contains(a) || !ReferenceEquals(doc, b)) { d.Dispose(); return; }
                    if (appendBase != b)
                    {
                        appendBase = b;
                        nodeNext = b.Tree.Count; fragNext = b.Fragments?.Count ?? 0; shapeNext = b.Geometry?.Count ?? 0;
                    }
                    // numbers past everything appended so far (none is ever reused while the open file stays open)
                    a.NodeBase = nodeNext; nodeNext += d.Tree.Count;
                    a.FragBase = fragNext; fragNext += d.Fragments!.Count;
                    a.ShapeBase = shapeNext; shapeNext += d.Geometry!.Count;
                    a.Doc = d;
                    a.Scale = a.AutoScale = scale;
                    a.Note = note;
                    a.Older = older;
                    a.State = "ready"; a.Stage = "Ready"; a.Fraction = 1;
                }
                MemoryTrim.Soon();
            }
            catch (Exception e)
            {
                lock (appendGate)
                {
                    a.State = "error";
                    a.Error = e is InvalidDataException or IOException or UnauthorizedAccessException
                        ? e.Message
                        : $"Could not read this file ({e.GetType().Name}: {e.Message}).";
                }
            }
        });
        return null;
    }

    /// <summary>Takes an appended file away (id -1: all of them).</summary>
    public void RemoveAppended(int id)
    {
        List<Appended> gone;
        lock (appendGate)
        {
            gone = appended.Where(a => id < 0 || a.Id == id).ToList();
            foreach (var a in gone) appended.Remove(a);
            if (appended.Count == 0) appendBase = null;
        }
        // closed a little later: a view being drawn from it finishes first
        foreach (var a in gone)
            if (a.Doc is { } d) _ = Task.Delay(TimeSpan.FromSeconds(5)).ContinueWith(_ => d.Dispose(), TaskScheduler.Default);
        if (gone.Count > 0) MemoryTrim.Soon();
    }

    public sealed record AppendRequest(string? Path, int Id, double UnitsPerMetre, bool? Hide);

    ApiResponse Append(string method, string[] seg, byte[]? body)
    {
        string action = seg.Length > 2 ? seg[2] : "";
        var req = method == "POST" ? JsonSerializer.Deserialize<AppendRequest>(body ?? [], JsonOptions) : null;
        switch (method, action)
        {
            case ("GET", ""):
                return AppendStatus();
            case ("POST", "open"):
            {
                if (req?.Path is not { Length: > 0 } p || !File.Exists(p)) return ApiResponse.Error(400, "File not found.");
                var why = AppendFile(p);
                return why != null ? ApiResponse.Error(409, why) : AppendStatus();
            }
            case ("POST", "close"):
                RemoveAppended(req?.Id ?? -1);
                return AppendStatus();
            case ("POST", "older"):
                lock (appendGate)
                {
                    var a = appended.FirstOrDefault(x => x.Id == req?.Id);
                    if (a == null) return ApiResponse.Error(404, "No such appended file.");
                    a.HideOlder = req!.Hide ?? true;
                }
                return AppendStatus();
            case ("POST", "units"):
            {
                // the units the appended file is in (units per metre; 0: as found when it was appended)
                lock (appendGate)
                {
                    var a = appended.FirstOrDefault(x => x.Id == req?.Id);
                    if (a == null) return ApiResponse.Error(404, "No such appended file.");
                    double u = req!.UnitsPerMetre;
                    a.ScaleChosen = u > 0 && double.IsFinite(u);
                    a.Scale = a.ScaleChosen ? u / a.Base.UnitsPerMetre : a.AutoScale;
                }
                return AppendStatus();
            }
        }
        return ApiResponse.Error(404, "Not found");
    }

    ApiResponse AppendStatus()
    {
        var d = doc;
        lock (appendGate)
        {
            return ApiResponse.Json(appended.Where(a => a.Base == d).Select(a => new
            {
                id = a.Id,
                file = a.Path,
                name = Path.GetFileName(a.Path),
                state = a.State, stage = a.Stage, fraction = a.Fraction, error = a.Error,
                warnings = a.Doc?.Warnings.Where(w => !w.StartsWith("This file has no Clash Detective", StringComparison.Ordinal)).ToList() ?? [],
                models = a.Doc?.Tree.ModelFiles().Select(n => a.Doc.Tree.Name(n)).ToList() ?? [],
                // the top of its selection tree, numbered as the API numbers it (to hide the whole file)
                roots = a.Doc?.Tree.Roots().Select(n => n + a.NodeBase).ToArray() ?? [],
                older = a.Older,
                olderNames = a.Older.Select(n => a.Base.Tree.Name(n)).ToArray(),
                hideOlder = a.HideOlder,
                unitsPerMetre = a.Scale * a.Base.UnitsPerMetre,
                chosen = a.ScaleChosen,
                note = a.Note,
            }).ToList());
        }
    }

    /// <summary>
    /// The scale from the open file's coordinates to an appended file's: the one under which the appended models
    /// line up with the open file's older copy of them (or, with none, with the whole model). Both files are
    /// taken to share their origin, as files exported from the same project do.
    /// </summary>
    static (double Scale, string Note) Align(NwdDocument b, NwdDocument a, string path)
    {
        double units = a.UnitsPerMetre / b.UnitsPerMetre;
        var aFiles = ModelFilesOf(a, path);
        var bByKey = b.Tree.ModelFiles().GroupBy(n => ModelMatcher.Key(b.Tree.Name(n))).ToDictionary(g => g.Key, g => g.ToList());
        var aTops = new List<int>();
        var bTops = new List<int>();
        foreach (var (n, key) in aFiles)
            if (key.Length > 0 && bByKey.TryGetValue(key, out var same)) { aTops.Add(n); bTops.AddRange(same); }
        var ab = aTops.Count > 0 ? RobustBox(a, aTops) : a.ModelBounds;
        var bb = bTops.Count > 0 ? RobustBox(b, bTops) : b.ModelBounds;
        if (ab is not { } ax || bb is not { } bx) return (units, "");
        var (scale, ok) = BestScale(ax, bx, units, aTops.Count > 0);
        if (!ok)
            return (units, aTops.Count > 0
                ? "Its models do not line up with their copies in the open file: it may use other coordinates."
                : "It lies away from the model in the open file: it may use other coordinates.");
        return (scale, "");
    }

    /// <summary>
    /// Of the usual unit changes (feet, metres, millimetres, inches or centimetres either way), the one under which
    /// box a (the appended file's) lies best on box b (the open file's); false when none does.
    /// </summary>
    internal static (double Scale, bool Fits) BestScale((double[] Min, double[] Max) a, (double[] Min, double[] Max) b, double units, bool sameModels)
    {
        double[] ratios = [units, 1, 1 / 0.3048, 0.3048, 1000, 0.001, 304.8, 1 / 304.8, 1 / 0.0254, 0.0254, 100, 0.01, 12, 1.0 / 12];
        double best = 0, bestR = units;
        foreach (double r in ratios)
        {
            double score = Fit(a, b, r, sameModels);
            if (score > best * 1.05) { best = score; bestR = r; }
        }
        return (bestR, best >= 0.02);
    }

    /// <summary>
    /// How well box a, scaled by 1/r into the open file's units, lies on box b (0 to 1). The same models should
    /// cover the same space; a model with no copy in the open file (a new one) need only lie inside it.
    /// </summary>
    static double Fit((double[] Min, double[] Max) a, (double[] Min, double[] Max) b, double r, bool sameModels)
    {
        double score = 1, da = 0, db = 0;
        for (int k = 0; k < 3; k++)
        {
            double lo = a.Min[k] / r, hi = a.Max[k] / r;
            double ea = hi - lo, eb = b.Max[k] - b.Min[k];
            da += ea * ea; db += eb * eb;
            double over = Math.Min(hi, b.Max[k]) - Math.Max(lo, b.Min[k]);
            // over the larger of the two for the same models; over its own size for one that should lie inside
            double span = Math.Max(sameModels ? Math.Max(ea, eb) : ea, 1e-6);
            double slack = 0.02 * Math.Max(Math.Max(ea, eb), 1e-6);
            score *= Math.Clamp((over + slack) / span, 0, 1);
        }
        if (!sameModels) return score;
        // the same models should be about the same size
        return score * Math.Sqrt(Math.Min(da, db) / Math.Max(Math.Max(da, db), 1e-12));
    }

    /// <summary>The model files of a file with the name used to match them (an NWC with none: its own file name).</summary>
    static List<(int Node, string Key)> ModelFilesOf(NwdDocument d, string path)
    {
        var files = d.Tree.ModelFiles().Select(n => (n, ModelMatcher.Key(d.Tree.Name(n)))).ToList();
        if (files.Count == 0) files = d.Tree.Roots().Select(n => (n, ModelMatcher.Key(Path.GetFileName(path)))).ToList();
        return files;
    }

    /// <summary>Model files of the open file that an appended file holds a newer copy of (by name).</summary>
    static int[] OlderCopies(NwdDocument b, NwdDocument a, string path)
    {
        var keys = ModelFilesOf(a, path).Select(x => x.Key).Where(k => k.Length > 0).ToHashSet();
        return b.Tree.ModelFiles().Where(n => keys.Contains(ModelMatcher.Key(b.Tree.Name(n)))).ToArray();
    }

    /// <summary>Where nearly all the shapes under some nodes lie (a stray object far away left out), in the file's units.</summary>
    static (double[] Min, double[] Max)? RobustBox(NwdDocument d, List<int> tops)
    {
        if (d.Fragments is not { } fr) return null;
        var frags = new List<int>();
        int covered = -1;
        foreach (var top in tops.Where(n => n >= 0 && n < d.Tree.Count).Distinct().Order())
        {
            if (top < covered) continue;
            int end = d.Tree.SubtreeEnd(top);
            covered = end;
            for (int n = top; n < end; n++)
                foreach (var f in fr.OfNode(n))
                    if (fr.Primitive[f] == 4) frags.Add(f);
        }
        if (frags.Count == 0) return null;
        int step = Math.Max(1, frags.Count / 60_000);
        var sample = frags.Where((_, i) => i % step == 0).ToArray();
        double[] lo = new double[3], hi = new double[3];
        var col = new double[sample.Length];
        for (int k = 0; k < 3; k++)
        {
            for (int i = 0; i < sample.Length; i++) col[i] = fr.Box[6 * sample[i] + k];
            Array.Sort(col);
            lo[k] = col[(int)(0.002 * (col.Length - 1))];
            for (int i = 0; i < sample.Length; i++) col[i] = fr.Box[6 * sample[i] + 3 + k];
            Array.Sort(col);
            hi[k] = col[(int)Math.Ceiling(0.998 * (col.Length - 1))];
        }
        return lo.Concat(hi).All(double.IsFinite) ? (lo, hi) : null;
    }

    bool[]? olderHidden;
    string olderKey = "";

    /// <summary>
    /// Per fragment of the open file: left out because an appended file holds a newer copy of its model file (null:
    /// none). Made again only when what is appended or hidden changes.
    /// </summary>
    bool[]? OlderHidden(NwdDocument d)
    {
        var ready = ReadyAppended(d).Where(a => a.HideOlder && a.Older.Length > 0).ToList();
        if (ready.Count == 0 || d.Fragments is not { } fr) return null;
        string key = string.Join(",", ready.Select(a => a.Id)) + "@" + fr.Count;
        lock (appendGate) if (key == olderKey && olderHidden != null) return olderHidden;
        var hide = new bool[fr.Count];
        foreach (var top in ready.SelectMany(a => a.Older).Distinct())
        {
            int end = d.Tree.SubtreeEnd(top);
            for (int n = top; n < end; n++)
                foreach (var f in fr.OfNode(n)) hide[f] = true;
        }
        lock (appendGate) { olderHidden = hide; olderKey = key; }
        return hide;
    }

    /// <summary>The appended file that replaces a model file of the open file in the views, or null.</summary>
    Func<int, string?>? ReplacedBy(NwdDocument d)
    {
        var map = new Dictionary<int, string>();
        foreach (var a in ReadyAppended(d).Where(a => a.HideOlder))
            foreach (var n in a.Older) map.TryAdd(n, Path.GetFileName(a.Path));
        return map.Count == 0 ? null : n => map.GetValueOrDefault(n);
    }

    // ---------- numbering across the open file and the appended ones ----------

    /// <summary>The file a node number (as the API numbers nodes) belongs to, and its own number there.</summary>
    (NwdDocument Doc, int Node, Appended? From) LocateNode(NwdDocument d, int node)
    {
        if (node < d.Tree.Count) return (d, node, null);
        foreach (var a in ReadyAppended(d))
            if (node >= a.NodeBase && node < a.NodeBase + a.Doc!.Tree.Count) return (a.Doc, node - a.NodeBase, a);
        return (d, -1, null);
    }

    (NwdDocument Doc, int Frag, Appended? From) LocateFragment(NwdDocument d, int frag)
    {
        if (frag < (d.Fragments?.Count ?? 0)) return (d, frag, null);
        foreach (var a in ReadyAppended(d))
            if (frag >= a.FragBase && frag < a.FragBase + a.Doc!.Fragments!.Count) return (a.Doc, frag - a.FragBase, a);
        return (d, -1, null);
    }

    ApiResponse NodeAt(NwdDocument d, int node, bool propertiesOnly)
    {
        var (od, n, from) = LocateNode(d, node);
        if (n < 0 || n >= od.Tree.Count) return ApiResponse.Error(404, "No such object.");
        return ApiResponse.Json(propertiesOnly ? Properties(od, n) : NodeDetail(od, n, from?.NodeBase ?? 0, from == null ? null : Path.GetFileName(from.Path)));
    }

    ApiResponse FragmentAt(NwdDocument d, int frag)
    {
        var (od, f, from) = LocateFragment(d, frag);
        if (od.Fragments is not { } frs || f < 0 || f >= frs.Count) return ApiResponse.Error(404, "No such object.");
        return ApiResponse.Json(NodeDetail(od, ObjectOf(od, frs.Node[f]), from?.NodeBase ?? 0, from == null ? null : Path.GetFileName(from.Path)));
    }

    /// <summary>A branch of the selection tree: the top lists the open file's models, then each appended file's.</summary>
    ApiResponse TreeAt(NwdDocument d, int parent, int offset)
    {
        var extra = ReadyAppended(d);
        if (parent >= 0)
        {
            var (od, n, from) = LocateNode(d, parent);
            if (n < 0) return ApiResponse.Json(new { parent, total = 0, offset = 0, items = Array.Empty<object>() });
            return ApiResponse.Json(TreeBranch(od, n, offset, from?.NodeBase ?? 0, from == null ? null : Path.GetFileName(from.Path), from == null ? ReplacedBy(d) : null));
        }
        if (extra.Count == 0) return ApiResponse.Json(TreeBranch(d, -1, offset));
        var replaced = ReplacedBy(d);
        var tops = d.Tree.Roots().Select(n => (Doc: d, Node: n, Base: 0, From: (string?)null)).ToList();
        foreach (var a in extra) tops.AddRange(a.Doc!.Tree.Roots().Select(n => (a.Doc, n, a.NodeBase, (string?)Path.GetFileName(a.Path))));
        offset = Math.Clamp(offset, 0, tops.Count);
        return ApiResponse.Json(new
        {
            parent = -1,
            total = tops.Count,
            offset,
            items = tops.Skip(offset).Take(BranchPage).Select(x => TreeRow(x.Doc, x.Node, x.Base, x.From, x.From == null ? replaced?.Invoke(x.Node) : null)),
        });
    }

    /// <summary>What some nodes span, in the open file's coordinates, across the open file and the appended ones.</summary>
    ApiResponse BoundsAt(NwdDocument d, int[]? nodes)
    {
        double[] min = [double.MaxValue, double.MaxValue, double.MaxValue], max = [double.MinValue, double.MinValue, double.MinValue];
        int shapes = 0;
        var list = nodes ?? [];
        void Add(NwdDocument od, IEnumerable<int> local, double scale, double[] offset)
        {
            var (lo, hi, n) = BoundsOf(od, local);
            if (n == 0) return;
            shapes += n;
            for (int k = 0; k < 3; k++)
            {
                // a point of the open file p is scale * p + offset in this file
                double a = (lo[k] - offset[k]) / scale, b = (hi[k] - offset[k]) / scale;
                min[k] = Math.Min(min[k], Math.Min(a, b));
                max[k] = Math.Max(max[k], Math.Max(a, b));
            }
        }
        Add(d, list.Where(n => n >= 0 && n < d.Tree.Count), 1, [0, 0, 0]);
        foreach (var a in ReadyAppended(d))
        {
            int lo = a.NodeBase, hi = a.NodeBase + a.Doc!.Tree.Count;
            var mine = list.Where(n => n >= lo && n < hi).Select(n => n - lo).ToList();
            if (mine.Count > 0) Add(a.Doc, mine, a.Scale, a.Offset);
        }
        return shapes == 0 ? ApiResponse.Json(new { found = false }) : ApiResponse.Json(new { found = true, min, max, shapes });
    }

    /// <summary>The view of each appended file, for a view of the open file drawn with them.</summary>
    List<StreamSource> AppendedSources(NwdDocument d, ViewRequest view, SceneRequest q)
    {
        var o = new List<StreamSource>();
        foreach (var a in ReadyAppended(d))
        {
            int lo = a.NodeBase, hi = a.NodeBase + a.Doc!.Tree.Count;
            int[] Local(int[] ns) => ns.Where(n => n >= lo && n < hi).Select(n => n - lo).ToArray();
            var vis = q.Visibility?.Select(s => s.Nodes == null ? s : s with { Nodes = Local(s.Nodes) }).ToArray();
            var sel = q.SelectNodes == null ? null : Local(q.SelectNodes);
            o.Add(new StreamSource(a.Doc, view.ForFile(a.Scale, a.Offset, vis, sel), a.FragBase, a.ShapeBase));
        }
        return o;
    }
}
