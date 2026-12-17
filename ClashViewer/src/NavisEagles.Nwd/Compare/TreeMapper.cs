using System.Collections.Concurrent;

namespace NavisEagles.Nwd.Compare;

/// <summary>
/// Finds the objects of one file's selection tree in another file's, so that what is hidden, see-through or
/// selected in one stays so when the other is shown. A model file is found by its name (its newest copy, see
/// <see cref="ModelMatcher"/>); below it, each node by the names of the nodes on the way to it (level,
/// category, family, type, element); an element not found that way by its Revit element ID. The top of the
/// tree (the file itself) stands for the whole of the other file; a node above the model files for the model
/// files under it.
/// </summary>
public sealed class TreeMapper
{
    readonly NwdDocument from, to;
    readonly ModelMatcher toModels;
    readonly ConcurrentDictionary<int, int[]> cache = new();
    readonly HashSet<int> fromModels;

    public TreeMapper(NwdDocument from, NwdDocument to, ModelMatcher? toModels = null)
    {
        this.from = from;
        this.to = to;
        this.toModels = toModels ?? new ModelMatcher(to);
        fromModels = from.Tree.ModelFiles().ToHashSet();
    }

    /// <summary>The nodes of the other tree that stand for this one (none when it is not there).</summary>
    public int[] Map(int node) => cache.GetOrAdd(node, MapNow);

    /// <summary>Every node mapped, without repeats.</summary>
    public int[] Map(IEnumerable<int> nodes) => nodes.SelectMany(Map).Distinct().ToArray();

    int[] MapNow(int node)
    {
        var t = from.Tree;
        if (node < 0 || node >= t.Count) return [];
        var path = t.PathTo(node);
        int m = path.FindIndex(fromModels.Contains);
        if (m < 0)
        {
            // above the model files: the whole file, or the model files under this node
            if (t.Parent(node) < 0) return to.Tree.Roots().ToArray();
            int end = t.SubtreeEnd(node);
            return fromModels.Where(p => p > node && p < end).Select(p => toModels.ModelFile(t.Name(p))).Where(p => p >= 0).Distinct().ToArray();
        }
        int at = toModels.ModelFile(t.Name(path[m]));
        if (at < 0) return [];
        var tt = to.Tree;
        for (int i = m + 1; i < path.Count && at >= 0; i++)
        {
            string name = t.Name(path[i]), cls = t.ClassName(path[i]);
            int next = -1;
            foreach (int c in tt.Children(at))
                if (tt.Name(c) == name && tt.ClassName(c) == cls) { next = c; break; }
            at = next;
        }
        if (at >= 0) return [at];
        // moved to another level or type in the newer model: the same element by its Revit element ID
        string id = ModelMatcher.ElementIdOf(from, node);
        if (id.Length == 0) return [];
        int found = toModels.Find(t.Name(path[m]), id);
        return found >= 0 ? [found] : [];
    }
}
