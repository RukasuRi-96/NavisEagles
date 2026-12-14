using System.Collections.Concurrent;
using System.Globalization;
using System.Text.RegularExpressions;

namespace NavisEagles.Nwd.Compare;

/// <summary>
/// Finds an object of one file in another file: the same model file (by name) and the same Revit element ID.
/// A model file can be in the other file more than once, for example an NWD with the models of a consultant
/// and, appended after it, newer versions of some of them exported from Revit as NWC: the copy appended last
/// is taken as the newest, and the older copies are "superseded".
/// </summary>
public sealed partial class ModelMatcher
{
    readonly NwdDocument doc;
    readonly Dictionary<string, int> latest = new();
    readonly HashSet<int> superseded = new();
    readonly ConcurrentDictionary<int, Lazy<Dictionary<string, int>>> byPartition = new();

    public ModelMatcher(NwdDocument doc)
    {
        this.doc = doc;
        foreach (int p in doc.Tree.ModelFiles())   // in file order, so a later copy replaces an earlier one
        {
            string key = Key(doc.Tree.Name(p));
            if (key.Length == 0) continue;
            if (latest.TryGetValue(key, out int older)) superseded.Add(older);
            latest[key] = p;
        }
    }

    /// <summary>Model files that a later copy of the same model replaces.</summary>
    public IReadOnlyCollection<int> Superseded => superseded;

    /// <summary>The newest copy of the model file with this name, or -1.</summary>
    public int ModelFile(string modelName) => latest.TryGetValue(Key(modelName), out int p) ? p : -1;

    /// <summary>The object with this Revit element ID in the newest copy of the model file, or -1.</summary>
    public int Find(string modelName, string elementId)
    {
        int p = ModelFile(modelName);
        if (p < 0 || elementId.Length == 0) return -1;
        var index = byPartition.GetOrAdd(p, part => new Lazy<Dictionary<string, int>>(() => Index(part))).Value;
        return index.TryGetValue(elementId, out int node) ? node : -1;
    }

    /// <summary>Element ID → the topmost object carrying it, in one model file.</summary>
    Dictionary<string, int> Index(int partition)
    {
        var o = new Dictionary<string, int>();
        var tree = doc.Tree;
        int end = tree.SubtreeEnd(partition);
        for (int n = partition + 1; n < end; n++)
        {
            if (tree.IsPartition(n)) continue;
            string id = ElementIdOf(doc, n);
            if (id.Length > 0) o.TryAdd(id, n);   // nodes come parent first, so the topmost stays
        }
        return o;
    }

    /// <summary>
    /// The Revit element ID of one object, from its own properties only: "Element ID", "Element › Id", or a
    /// Revit UniqueId given as "External ID"; models published from Autodesk Docs give it in the name, "… [123]".
    /// </summary>
    public static string ElementIdOf(NwdDocument doc, int node)
    {
        var tree = doc.Tree;
        if (tree.ClassInternalName(node).StartsWith("LcSvf", StringComparison.Ordinal))
        {
            var m = IdInName().Match(tree.Name(node));
            if (m.Success) return m.Groups[1].Value;
        }
        if (tree.SlotCount(node) == 0 && tree.InlineCategories(node).Count == 0) return "";
        List<Model.PropertyCategory> cats;
        try { cats = doc.PropertiesOf(node); }
        catch (Exception e) when (e is InvalidDataException or EndOfStreamException or ArgumentOutOfRangeException or IndexOutOfRangeException or OverflowException) { return ""; }
        foreach (var (cat, prop) in IdProperties)
        {
            var v = cats.FirstOrDefault(c => c.Name == cat)?[prop]?.Display(false);
            if (!string.IsNullOrEmpty(v) && long.TryParse(v, NumberStyles.Integer, CultureInfo.InvariantCulture, out _)) return v;
        }
        var ext = cats.FirstOrDefault(c => c.Name == "Properties")?["External ID"]?.Display(false);
        if (ext != null && UniqueId().IsMatch(ext)) return Convert.ToInt64(ext[^8..], 16).ToString(CultureInfo.InvariantCulture);
        return "";
    }

    static readonly (string, string)[] IdProperties = [("Element ID", "Value"), ("Id", "IntegerValue"), ("Element", "Id")];

    /// <summary>A model file's name for matching: no folder or extension, lower case, letters and digits only.</summary>
    public static string Key(string name)
    {
        string s = name.Trim();
        int slash = Math.Max(s.LastIndexOf('/'), s.LastIndexOf('\\'));
        if (slash >= 0) s = s[(slash + 1)..];
        var ext = Path.GetExtension(s).ToLowerInvariant();
        if (ext is ".nwc" or ".nwd" or ".nwf" or ".rvt" or ".ifc" or ".dwg" or ".dgn" or ".fbx") s = s[..^ext.Length];
        return new string(s.Where(char.IsLetterOrDigit).Select(char.ToLowerInvariant).ToArray());
    }

    [GeneratedRegex(@"\[(\d+)\]\s*$")]
    private static partial Regex IdInName();

    [GeneratedRegex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[0-9a-f]{8}$")]
    private static partial Regex UniqueId();
}
