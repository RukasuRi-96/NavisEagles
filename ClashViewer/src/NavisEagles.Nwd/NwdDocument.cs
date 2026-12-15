using System.Diagnostics;
using NavisEagles.Nwd.Clash;
using NavisEagles.Nwd.Container;
using NavisEagles.Nwd.Model;
using NavisEagles.Nwd.Views;

namespace NavisEagles.Nwd;

/// <summary>Key facts about one model object, for clash lists and reports.</summary>
public sealed class ItemInfo
{
    public int Node { get; init; }
    public string Name { get; init; } = "";
    public string Type { get; init; } = "";
    public string Model { get; init; } = "";
    public string Path { get; init; } = "";
    public string ElementId { get; set; } = "";
    public string Category { get; set; } = "";
    public string Family { get; set; } = "";
    public string TypeName { get; set; } = "";
    public string Level { get; set; } = "";
    public string Workset { get; set; } = "";
    public string IfcGuid { get; set; } = "";
    public string UniqueId { get; set; } = "";
    public string Layer { get; set; } = "";
    public string Handle { get; set; } = "";
    public bool IsRevit => ElementId.Length > 0;

    /// <summary>Short label, e.g. "Basic Wall: SAA - Aluminium Cladding [117266]".</summary>
    public string Label
    {
        get
        {
            string main = Family.Length > 0 && TypeName.Length > 0 ? $"{Family}: {TypeName}" : Name;
            return ElementId.Length > 0 ? $"{main} [{ElementId}]" : main;
        }
    }
}

public sealed record LoadProgress(string Stage, double Fraction);

/// <summary>An opened NWD file: clash data, selection tree, properties and geometry.</summary>
public sealed partial class NwdDocument : IDisposable
{
    public string Path { get; }
    public NwdContainer Container { get; }
    public ClashData Clashes { get; private set; } = new();
    public SavedViews Views { get; private set; } = SavedViews.Empty;
    public Hierarchy Tree { get; private set; } = null!;
    public PropertyStore? Properties { get; private set; }
    public Fragments? Fragments { get; private set; }
    public GeometryStore? Geometry { get; private set; }
    public List<string> Warnings { get; } = new();

    /// <summary>
    /// Length units of the file's coordinates per metre: 1 for metres, 3.28084 for feet. Positions, boxes and
    /// cameras stay in the file's units; clash distances and tolerances are converted to metres on reading.
    /// </summary>
    public double UnitsPerMetre { get; private set; } = 1;
    /// <summary>The background set in Navisworks, or null when the file has none we can read.</summary>
    public Background? Background { get; private set; }
    public Dictionary<string, double> Timings { get; } = new();

    (double[] Min, double[] Max)? bounds;
    bool boundsDone;

    /// <summary>
    /// The extent of the model, in the file's units, leaving out the few objects lying far from the rest
    /// (a stray object kilometres away would make a section plane or box useless); null without geometry.
    /// </summary>
    public (double[] Min, double[] Max)? ModelBounds
    {
        get
        {
            if (boundsDone) return bounds;
            var fr = Fragments;
            if (fr != null && fr.Count > 0)
            {
                var box = fr.Box;
                // a sample of at most 60,000 objects is plenty to find where nearly all of them lie
                int step = Math.Max(1, fr.Count / 60_000);
                int n = (fr.Count + step - 1) / step;
                double[] lo = new double[3], hi = new double[3];
                var col = new double[n];
                for (int k = 0; k < 3; k++)
                {
                    for (int i = 0; i < n; i++) col[i] = box[6 * i * step + k];
                    Array.Sort(col);
                    lo[k] = col[(int)(0.002 * (n - 1))];
                    for (int i = 0; i < n; i++) col[i] = box[6 * i * step + 3 + k];
                    Array.Sort(col);
                    hi[k] = col[(int)Math.Ceiling(0.998 * (n - 1))];
                }
                if (lo.Concat(hi).All(double.IsFinite) && hi[0] >= lo[0] && hi[1] >= lo[1] && hi[2] >= lo[2]) bounds = (lo, hi);
            }
            boundsDone = true;
            return bounds;
        }
    }

    readonly Dictionary<int, ItemInfo> itemCache = new();
    readonly object itemGate = new();

    NwdDocument(string path)
    {
        Path = path;
        Container = NwdContainer.Open(path);
    }

    public static NwdDocument Open(string path, IProgress<LoadProgress>? progress = null, bool loadGeometry = true)
    {
        var doc = new NwdDocument(path);
        try { doc.Load(progress, loadGeometry); }
        catch { doc.Dispose(); throw; }
        return doc;
    }

    void Load(IProgress<LoadProgress>? progress, bool loadGeometry)
    {
        var sw = Stopwatch.StartNew();
        void Mark(string what) { Timings[what] = sw.Elapsed.TotalSeconds; sw.Restart(); }

        // Every part is read on its own: one that is in a form this version does not know only adds a
        // warning, so the clash list (or whatever else could be read) still opens.
        progress?.Report(new("Reading clash tests", 0.02));
        var clashEntry = Container.Find("LcOpClashElement");
        if (clashEntry != null)
        {
            try
            {
                Clashes = ClashReader.Read(Container.ReadAll(clashEntry));
                if (Clashes.Warning != null) Warnings.Add(Clashes.Warning);
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                // the model and viewpoints are still worth showing
                Clashes = new ClashData { Warning = $"The clash tests in this file are in a form this version cannot read yet. (details: {Describe(e)})" };
                Warnings.Add(Clashes.Warning);
            }
        }
        else Warnings.Add("This file has no Clash Detective data.");
        Mark("clashes");

        var viewsEntry = Container.Find("LcOpSavedViewsElement");
        if (viewsEntry != null)
            Try("The saved viewpoints", "", () =>
            {
                Views = SavedViews.Read(Container.ReadAll(viewsEntry));
                if (Views.Warning != null) Warnings.Add(Views.Warning);
            });
        Mark("views");

        var bgEntry = Container.Find("LcOpBackgroundElement");
        if (bgEntry != null)
            try { Background = Background.Read(Container.ReadAll(bgEntry)); }
            catch (Exception e) when (e is InvalidDataException or EndOfStreamException or ArgumentException) { Background = null; }

        // Navisworks keeps the coordinates in the units of the first model loaded (feet for models from Revit)
        // and stores no flag for it that we know of; every camera does store its walk-through avatar, 1.8 m
        // tall unless changed, in those units.
        UnitsPerMetre = DetectUnits(Clashes.AllResults.Select(r => r.Viewpoint).Concat(Views.All.Select(v => v.Camera)));
        if (UnitsPerMetre != 1)
        {
            foreach (var t in Clashes.Tests) t.Tolerance /= UnitsPerMetre;
            foreach (var r in Clashes.AllResults) r.Distance /= UnitsPerMetre;
        }

        progress?.Report(new("Reading the selection tree", 0.08));
        var treeEntry = Container.Find("LcOpNwdLogicalHierarchy");
        Tree = Hierarchy.Empty();
        if (treeEntry == null) Warnings.Add("The file has no selection tree; clashes show no object details.");
        else if (!Try("The selection tree", "; clashes show no object details", () => Tree = Hierarchy.Parse(Container.ReadAll(treeEntry))))
            Tree = Hierarchy.Empty();
        if (Tree.Truncated != null) Warnings.Add(Tree.Truncated + "; clashes on the objects past them show no details.");
        Mark("tree");

        var propEntry = Container.Find("LcOaPartitionProps");
        if (propEntry == null) Warnings.Add("The file has no object properties.");
        else if (Tree.Count > 0)
        {
            progress?.Report(new("Indexing properties", 0.15));
            long expected = 0;
            foreach (var c in Tree.AttributeCountsPerChunk) expected += c;
            if (expected != Tree.TotalSlots && Tree.Truncated == null)
                Warnings.Add($"Property count mismatch ({expected} listed, {Tree.TotalSlots} in the tree); properties may be wrong.");
            Try("The object properties", "", () =>
            {
                var section = Container.Open(propEntry, 48L << 20);
                Properties = PropertyStore.Index(section, (int)Math.Min(expected, Tree.TotalSlots), Tree.AttributeCountsPerChunk,
                    new Progress<double>(f => progress?.Report(new("Indexing properties", 0.15 + 0.55 * f))));
                if (Properties.Truncated != null) Warnings.Add(Properties.Truncated);
            });
        }
        Mark("properties");

        if (loadGeometry && Tree.Count > 0)
        {
            progress?.Report(new("Reading geometry placement", 0.72));
            var fragEntry = Container.Find("LcOpNwdFragments");
            var geoEntry = Container.Find("LcOpNwdGeometry");
            if (fragEntry != null && geoEntry != null)
            {
                bool ok = Try("The geometry", "; the 3D view is not available", () =>
                {
                    Fragments = Fragments.Parse(Container.ReadAll(fragEntry), Tree.Count);
                    var idx = Container.ReadChunkIndex(geoEntry);
                    if (idx.BlobSizes != null)
                        Geometry = new GeometryStore(Container.Open(geoEntry, 96L << 20), idx.BlobSizes);
                    else Warnings.Add("Unknown geometry index; the 3D view is not available.");
                });
                if (!ok) { Fragments = null; Geometry = null; }
            }
            else Warnings.Add("The file has no geometry; the 3D view is not available.");
            Mark("geometry");
        }
        progress?.Report(new("Reading clash items", 0.9));
        foreach (var res in Clashes.AllResults) { Item(res.Item1.Node); Item(res.Item2.Node); }
        Mark("items");
        progress?.Report(new("Ready", 1));
    }

    /// <summary>Units per metre from the avatar height of the cameras: metres, feet, inches, centimetres or millimetres.</summary>
    public static double DetectUnits(IEnumerable<Viewpoint?> cameras)
    {
        var heights = cameras.Where(c => c != null && c.AvatarHeight > 0 && double.IsFinite(c.AvatarHeight))
            .Select(c => c!.AvatarHeight).Order().ToList();
        if (heights.Count == 0) return 1;
        double ratio = heights[heights.Count / 2] / 1.8;
        foreach (double u in KnownUnits)
            if (ratio > u / 1.25 && ratio < u * 1.25) return u;
        return 1;
    }

    static readonly double[] KnownUnits = [1, 1 / 0.3048, 1 / 0.0254, 100, 1000];

    /// <summary>Runs one part of the loading; if it fails, adds a warning ("{what} could not be read ...{after}").</summary>
    bool Try(string what, string after, Action read)
    {
        try { read(); return true; }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            Warnings.Add($"{what} could not be read ({Describe(e)}){after}.");
            return false;
        }
    }

    static string Describe(Exception e) => e is InvalidDataException ? e.Message.TrimEnd('.') : $"{e.GetType().Name}: {e.Message.TrimEnd('.')}";

    public List<PropertyCategory> PropertiesOf(int node)
    {
        if (node < 0 || node >= Tree.Count) return new();
        var list = Properties?.Read(Tree.FirstSlot(node), Tree.SlotCount(node)) ?? new();
        list.AddRange(Tree.InlineCategories(node));
        return list;
    }

    /// <summary>Summary of a model object; Revit fields come from the object or the nearest related node that has them.</summary>
    public ItemInfo Item(int node)
    {
        if (node < 0 || node >= Tree.Count) return new ItemInfo { Node = node, Name = "(object not in the model)" };
        lock (itemGate)
        {
            if (itemCache.TryGetValue(node, out var cached)) return cached;
            var path = Tree.PathTo(node);
            int part = Tree.PartitionOf(node);
            var info = new ItemInfo
            {
                Node = node,
                Name = Tree.Name(node),
                Type = Tree.ClassName(node),
                Model = part >= 0 ? Tree.Name(part) : "",
                Path = string.Join(" > ", path.Select(p => Tree.Name(p)).Where(s => s.Length > 0)),
            };
            foreach (var a in Tree.Ancestors(node))
                if (Tree.ClassName(a).Equals("Layer", StringComparison.OrdinalIgnoreCase)) { info.Layer = Tree.Name(a); break; }

            try
            {
                foreach (var n in RelatedNodes(node))
                {
                    var cats = PropertiesOf(n);
                    Fill(info, cats);
                    if (info.ElementId.Length > 0 || info.Handle.Length > 0) break;
                }
            }
            catch (Exception e) when (e is InvalidDataException or EndOfStreamException or ArgumentOutOfRangeException or IndexOutOfRangeException or OverflowException)
            {
                // properties in a form this version cannot read: the name and model file are still shown
            }
            // models published from Autodesk Docs have no category or family property:
            // their tree is file > category > family > type > element (the file can be inside another)
            var inFile = part >= 0 ? path.GetRange(path.IndexOf(part), path.Count - path.IndexOf(part)) : path;
            if (Tree.ClassInternalName(node).StartsWith("LcSvf", StringComparison.Ordinal) && inFile.Count >= 5)
            {
                if (info.Category.Length == 0) info.Category = Tree.Name(inFile[1]);
                if (info.Family.Length == 0) info.Family = Tree.Name(inFile[2]);
                if (info.TypeName.Length == 0) info.TypeName = Tree.Name(inFile[3]);
            }
            itemCache[node] = info;
            return info;
        }
    }

    IEnumerable<int> RelatedNodes(int node)
    {
        yield return node;
        int end = Math.Min(Tree.SubtreeEnd(node), node + 40);
        for (int c = node + 1; c < end; c++) yield return c;
        int k = 0;
        foreach (var a in Tree.Ancestors(node))
        {
            if (Tree.IsPartition(a) || ++k > 3) break;
            yield return a;
        }
    }

    static void Fill(ItemInfo info, List<PropertyCategory> cats)
    {
        string Get(string cat, string prop) =>
            cats.FirstOrDefault(c => c.Name == cat)?[prop]?.Display(false) ?? "";
        void Set(Action<string> set, string current, params (string, string)[] keys)
        {
            if (current.Length > 0) return;
            foreach (var (c, p) in keys)
            {
                var v = Get(c, p);
                if (v.Length > 0) { set(v); return; }
            }
        }
        Set(v => info.ElementId = v, info.ElementId, ("Element ID", "Value"), ("Id", "IntegerValue"), ("Element", "Id"));
        Set(v => info.Category = v, info.Category, ("Element", "Category"), ("Category", "Name"));
        Set(v => info.Family = v, info.Family, ("Element", "Family"));
        Set(v => info.TypeName = v, info.TypeName, ("Element", "Type"), ("Type", "Name"));
        Set(v => info.Level = CleanLevel(v), info.Level, ("Level", "Name"), ("Base Constraint", "Name"), ("Reference Level", "Name"),
            ("Schedule Level", "Name"), ("Element", "Level"), ("Element", "Base Constraint"), ("Element", "Reference Level"),
            ("Element", "Schedule Level"), ("Element", "Base Level"));
        Set(v => info.Workset = v, info.Workset, ("Element", "Workset"));
        Set(v => info.UniqueId = v, info.UniqueId, ("Element Properties", "UniqueId"));
        // models published from Autodesk Docs: properties grouped as in Revit, the UniqueId as "External ID"
        Set(v => info.TypeName = v, info.TypeName, ("Identity Data", "Type Name"));
        Set(v => info.Level = CleanLevel(v), info.Level, ("Constraints", "Level"), ("Constraints", "Base Constraint"),
            ("Constraints", "Reference Level"), ("Constraints", "Schedule Level"), ("Constraints", "Base Level"));
        if (info.UniqueId.Length == 0 && Get("Properties", "External ID") is var ext && RevitUniqueId().IsMatch(ext))
        {
            info.UniqueId = ext;
            // a Revit UniqueId ends with the element's id in hexadecimal
            if (info.ElementId.Length == 0)
                info.ElementId = Convert.ToInt64(ext[^8..], 16).ToString(System.Globalization.CultureInfo.InvariantCulture);
        }
        // grouped as in Revit, "IFC Parameters" holds the element's own IfcGUID ("Type IfcGUID" is the type's)
        Set(v => info.IfcGuid = v, info.IfcGuid, ("IFC Parameters", "IfcGUID"));
        // otherwise the IFC GUID follows from the UniqueId; an "IfcGUID" parameter can belong to the type
        if (info.IfcGuid.Length == 0 && info.UniqueId.Length > 0) info.IfcGuid = IfcGuid.FromRevitUniqueId(info.UniqueId) ?? "";
        Set(v => info.IfcGuid = v, info.IfcGuid, ("Element", "IfcGUID"), ("Element", "IFC GUID"));
        Set(v => info.Handle = v, info.Handle, ("Entity Handle", "Value"));
    }

    [System.Text.RegularExpressions.GeneratedRegex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[0-9a-f]{8}$")]
    private static partial System.Text.RegularExpressions.Regex RevitUniqueId();

    /// <summary>"Level \"CONCOURSE LEVEL\", #311" becomes "CONCOURSE LEVEL".</summary>
    static string CleanLevel(string v)
    {
        var m = System.Text.RegularExpressions.Regex.Match(v, "^Level\\s*(?::\\s*(?<n>.+)|\"(?<n>[^\"]+)\"(?:,\\s*#\\d+)?)$");
        return m.Success ? m.Groups["n"].Value.Trim() : v;
    }

    public void Dispose() => Container.Dispose();
}
