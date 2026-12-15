using System.Collections.Concurrent;
using NavisEagles.Nwd.Clash;
using NavisEagles.Nwd.Model;

namespace NavisEagles.Nwd.Compare;

/// <summary>What became of a clash in the newer models.</summary>
public enum CompareStatus
{
    /// <summary>Not looked at yet.</summary>
    Pending,
    /// <summary>The two items no longer touch.</summary>
    Resolved,
    /// <summary>The two items still overlap.</summary>
    Clashing,
    /// <summary>The items still meet, but by less than the test's tolerance, so the test would no longer report it.</summary>
    UnderTolerance,
    /// <summary>An item is no longer in its model.</summary>
    Deleted,
    /// <summary>The clash could not be checked: its items are not known, or their model is not in the newer file.</summary>
    NotChecked,
}

public sealed class CompareResult
{
    public int ClashId { get; init; }
    public CompareStatus Status { get; set; }
    /// <summary>The clash's items in the newer file, or -1.</summary>
    public int After1 { get; set; } = -1;
    public int After2 { get; set; } = -1;
    /// <summary>How far apart the items now are, in metres (resolved clashes); infinity when more than half a metre.</summary>
    public double Gap { get; set; } = double.NaN;
    /// <summary>About how deep the items now overlap, in metres (clashes still there).</summary>
    public double Overlap { get; set; } = double.NaN;
    /// <summary>How each item changed: "", "moved 120 mm", "changed shape".</summary>
    public string Change1 { get; set; } = "";
    public string Change2 { get; set; } = "";
    /// <summary>A sentence on the outcome, for the details and the export.</summary>
    public string Note { get; set; } = "";
    /// <summary>Part of an item's geometry could not be read and its box stood in for it.</summary>
    public bool Approximate { get; set; }
}

/// <summary>
/// Checks the clashes of one file (the clash report) against newer models in another file: each clash item is
/// found again by model file and Revit element ID (<see cref="ModelMatcher"/>), and the two items' newer
/// geometry is tested for overlap. The two files can use different units and origins: the newer file is lined
/// up with the clash report from the items found in both.
/// </summary>
public sealed class ClashComparer
{
    public NwdDocument Before { get; }
    public NwdDocument After { get; }
    public ModelMatcher Matcher { get; }

    /// <summary>A point of the clash report's file in the newer file's coordinates: <c>Scale * p + Offset</c>.</summary>
    public double Scale { get; private set; } = 1;
    public double[] Offset { get; private set; } = [0, 0, 0];
    /// <summary>How many matched items the alignment rests on, and how many of them line up within 5 cm.</summary>
    public int AlignmentItems { get; private set; }
    public int AlignedItems { get; private set; }
    public string? Warning { get; private set; }

    /// <summary>Per fragment of the newer file: true when it belongs to a model that a later copy replaces.</summary>
    public bool[] Superseded { get; }

    readonly ConcurrentDictionary<int, CompareResult> results = new();
    readonly ConcurrentDictionary<int, (int Node, string Why)> afterNode = new();
    // items deleted and drawn again in the newer model (a new element ID): clash report's node → the new element ID
    readonly ConcurrentDictionary<int, string> redrawn = new();
    readonly ConcurrentDictionary<(NwdDocument, int), double[]?> boxes = new();
    int done;

    public int Done => Volatile.Read(ref done);
    public int Total { get; }
    public IReadOnlyDictionary<int, CompareResult> Results => results;

    public ClashComparer(NwdDocument before, NwdDocument after)
    {
        Before = before;
        After = after;
        Matcher = new ModelMatcher(after);
        Total = before.Clashes.AllResults.Count();
        var fr = after.Fragments;
        Superseded = new bool[fr?.Count ?? 0];
        if (fr != null && Matcher.Superseded.Count > 0)
        {
            var hiddenNode = new bool[after.Tree.Count];
            foreach (int p in Matcher.Superseded)
                for (int n = p; n < after.Tree.SubtreeEnd(p); n++) hiddenNode[n] = true;
            for (int f = 0; f < fr.Count; f++)
                if ((uint)fr.Node[f] < (uint)hiddenNode.Length && hiddenNode[fr.Node[f]]) Superseded[f] = true;
        }
    }

    /// <summary>Finds the items, lines the files up, then checks every clash (several at a time).</summary>
    public void Run(CancellationToken cancel, IProgress<double>? progress = null)
    {
        var all = Before.Clashes.AllResults.ToList();
        foreach (var r in all)
        {
            cancel.ThrowIfCancellationRequested();
            Find(r.Item1.Node);
            Find(r.Item2.Node);
        }
        Align(all);
        cancel.ThrowIfCancellationRequested();
        FindRedrawn(all.SelectMany(r => new[] { r.Item1.Node, r.Item2.Node }).Distinct(), cancel);
        var options = new ParallelOptions { CancellationToken = cancel, MaxDegreeOfParallelism = Math.Max(1, Environment.ProcessorCount - 1) };
        Parallel.ForEach(all, options, r =>
        {
            CompareResult c;
            try
            {
                c = Check(r);
                // say when an item was found again only as a new element drawn in its place
                var again = new[] { r.Item1.Node, r.Item2.Node }.Select((n, k) => (K: k + 1, Id: redrawn.GetValueOrDefault(n))).Where(x => x.Id != null).ToList();
                if (again.Count == 1)
                    c.Note += $" Item {again[0].K} was deleted and drawn again nearby in the newer model, as element {again[0].Id}: the new one is checked.";
                else if (again.Count == 2)
                    c.Note += $" Both items were deleted and drawn again nearby in the newer model, as elements {again[0].Id} and {again[1].Id}: the new ones are checked.";
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                c = new CompareResult { ClashId = r.Id, Status = CompareStatus.NotChecked, Note = $"Could not be checked ({e.Message.TrimEnd('.')})." };
            }
            results[r.Id] = c;
            progress?.Report((double)Interlocked.Increment(ref done) / Math.Max(1, all.Count));
        });
    }

    /// <summary>The item of the clash report's object in the newer file, or -1 with the reason.</summary>
    public (int Node, string Why) Find(int beforeNode) => afterNode.GetOrAdd(beforeNode, n =>
    {
        if (n < 0 || n >= Before.Tree.Count) return (-1, "it was already missing from the clash report's own model, so there is nothing to look for");
        var info = Before.Item(n);
        if (info.ElementId.Length == 0) return (-1, "it has no Revit element ID to find it by");
        if (Matcher.ModelFile(info.Model) < 0) return (-1, $"its model {info.Model} is not in the newer file");
        int found = Matcher.Find(info.Model, info.ElementId);
        return found < 0 ? (-1, "deleted") : (found, "");
    });

    /// <summary>
    /// Items whose element ID is gone from the newer model may have been deleted and drawn again in Revit, with a
    /// new element ID: such an item is taken to be the new element when exactly one object in the newer copy of
    /// its model has the same name, about the same size (within 15 % or 30 mm on each side), stands
    /// within half a metre (or half its size) of where the item was, and is an element the clash report's model
    /// does not have. Needs the files lined up first.
    /// </summary>
    void FindRedrawn(IEnumerable<int> beforeNodes, CancellationToken cancel)
    {
        var gone = beforeNodes.Where(n => Find(n).Why == "deleted").ToList();
        if (gone.Count == 0 || After.Fragments == null || Before.Fragments == null) return;
        var reportModels = new ModelMatcher(Before);
        var taken = new HashSet<int>();
        foreach (int n in gone)
        {
            cancel.ThrowIfCancellationRequested();
            var info = Before.Item(n);
            var bb = Box(Before, n);
            int part = Matcher.ModelFile(info.Model);
            if (bb == null || part < 0) continue;
            double ua = After.UnitsPerMetre;
            double[] want = [Scale * bb[0] + Offset[0], Scale * bb[1] + Offset[1], Scale * bb[2] + Offset[2],
                             Scale * bb[3] + Offset[0], Scale * bb[4] + Offset[1], Scale * bb[5] + Offset[2]];
            double big = Math.Max(want[3] - want[0], Math.Max(want[4] - want[1], want[5] - want[2]));
            double reach = Math.Max(0.5 * ua, 0.5 * big);
            var found = new List<(double D, int Node, string Id)>();
            int end = After.Tree.SubtreeEnd(part);
            for (int a = part + 1; a < end; a++)
            {
                if (After.Tree.Name(a) != info.Name) continue;
                var ab = Box(After, a);
                if (ab == null) continue;
                bool same = true;
                double d2 = 0;
                for (int k = 0; k < 3 && same; k++)
                {
                    double sw = want[3 + k] - want[k], sa = ab[3 + k] - ab[k];
                    same = Math.Abs(sa - sw) <= Math.Max(0.03 * ua, 0.15 * sw);
                    double dc = (ab[k] + ab[3 + k] - want[k] - want[3 + k]) / 2;
                    d2 += dc * dc;
                }
                double d = Math.Sqrt(d2);
                if (!same || d > reach) continue;
                string id = ModelMatcher.ElementIdOf(After, a);
                // the object of the element itself, not its parts below it (which carry the type's ID)
                if (id.Length == 0 || Matcher.Find(info.Model, id) != a) continue;
                if (reportModels.Find(info.Model, id) >= 0) continue;   // an element that was there already
                found.Add((d, a, id));
                a = After.Tree.SubtreeEnd(a) - 1;
            }
            if (found.Count == 0) continue;
            found.Sort((x, y) => x.D.CompareTo(y.D));
            // two new elements about as near: no telling which one replaced the item
            if (found.Count > 1 && found[1].D - found[0].D < 0.05 * ua) continue;
            if (!taken.Add(found[0].Node)) continue;
            afterNode[n] = (found[0].Node, "");
            redrawn[n] = found[0].Id;
        }
    }

    /// <summary>The new element ID of an item deleted and drawn again in the newer model, or null.</summary>
    public string? RedrawnAs(int beforeNode) => redrawn.TryGetValue(beforeNode, out var id) ? id : null;

    void Align(List<ClashResult> all)
    {
        double ub = Before.UnitsPerMetre, ua = After.UnitsPerMetre;
        Scale = ua / ub;
        var dx = new List<double>(); var dy = new List<double>(); var dz = new List<double>();
        var pairs = new List<(double[] B, double[] A)>();
        foreach (var beforeNode in all.SelectMany(r => new[] { r.Item1.Node, r.Item2.Node }).Distinct())
        {
            var (an, _) = Find(beforeNode);
            if (an < 0) continue;
            var bb = Box(Before, beforeNode); var ab = Box(After, an);
            if (bb == null || ab == null) continue;
            var cb = Centre(bb); var ca = Centre(ab);
            pairs.Add((cb, ca));
            dx.Add(ca[0] - Scale * cb[0]); dy.Add(ca[1] - Scale * cb[1]); dz.Add(ca[2] - Scale * cb[2]);
        }
        AlignmentItems = pairs.Count;
        if (pairs.Count == 0) { Warning = "None of the clash items were found in the newer file."; return; }
        Offset = [Median(dx), Median(dy), Median(dz)];
        // most items keep their place, so most should line up once the units and origin are accounted for
        double near = 0.05 * ua;
        AlignedItems = pairs.Count(p =>
        {
            double ex = p.A[0] - (Scale * p.B[0] + Offset[0]), ey = p.A[1] - (Scale * p.B[1] + Offset[1]), ez = p.A[2] - (Scale * p.B[2] + Offset[2]);
            return Math.Sqrt(ex * ex + ey * ey + ez * ez) < near;
        });
        if (AlignedItems < Math.Max(1, pairs.Count / 4))
            Warning = $"The two files do not line up well (only {AlignedItems} of {pairs.Count} items are in the same place), so the results may be wrong. Their models may use different coordinates.";
    }

    static double Median(List<double> v)
    {
        v.Sort();
        return v.Count % 2 == 1 ? v[v.Count / 2] : (v[v.Count / 2 - 1] + v[v.Count / 2]) / 2;
    }

    static double[] Centre(double[] b) => [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];

    /// <summary>World box of the triangles under a node, in its file's coordinates; null when it has none.</summary>
    public double[]? Box(NwdDocument d, int node) => boxes.GetOrAdd((d, node), key =>
    {
        var (doc, n) = key;
        var fr = doc.Fragments;
        if (fr == null || n < 0 || n >= doc.Tree.Count) return null;
        var b = new[] { double.MaxValue, double.MaxValue, double.MaxValue, double.MinValue, double.MinValue, double.MinValue };
        int end = doc.Tree.SubtreeEnd(n);
        bool any = false;
        for (int i = n; i < end; i++)
            foreach (int f in fr.OfNode(i))
            {
                if (fr.Primitive[f] != 4) continue;
                any = true;
                for (int k = 0; k < 3; k++)
                {
                    b[k] = Math.Min(b[k], fr.Box[6 * f + k]);
                    b[3 + k] = Math.Max(b[3 + k], fr.Box[6 * f + 3 + k]);
                }
            }
        return any ? b : null;
    });

    /// <summary>A box of the newer file in the clash report's coordinates.</summary>
    double[] ToBefore(double[] a) =>
    [
        (a[0] - Offset[0]) / Scale, (a[1] - Offset[1]) / Scale, (a[2] - Offset[2]) / Scale,
        (a[3] - Offset[0]) / Scale, (a[4] - Offset[1]) / Scale, (a[5] - Offset[2]) / Scale,
    ];

    static List<int> Fragments(NwdDocument d, int node)
    {
        var list = new List<int>();
        var fr = d.Fragments!;
        int end = d.Tree.SubtreeEnd(node);
        for (int n = node; n < end; n++) foreach (int f in fr.OfNode(n)) list.Add(f);
        return list;
    }

    CompareResult Check(ClashResult r)
    {
        var c = new CompareResult { ClashId = r.Id };
        var (a1, why1) = Find(r.Item1.Node);
        var (a2, why2) = Find(r.Item2.Node);
        c.After1 = a1; c.After2 = a2;
        if (why1 == "deleted" || why2 == "deleted")
        {
            c.Status = CompareStatus.Deleted;
            c.Note = why1 == "deleted" && why2 == "deleted" ? "Both items are no longer in their models."
                : why1 == "deleted" ? "Item 1 is no longer in its model." : "Item 2 is no longer in its model.";
            return c;
        }
        if (a1 < 0 || a2 < 0)
        {
            c.Status = CompareStatus.NotChecked;
            c.Note = $"Not checked: {(a1 < 0 ? "item 1" : "item 2")} could not be found, as {(a1 < 0 ? why1 : why2)}.";
            return c;
        }
        if (After.Fragments == null || After.Geometry == null || Before.Fragments == null)
        {
            c.Status = CompareStatus.NotChecked;
            c.Note = "Not checked: a file has no geometry to compare.";
            return c;
        }

        double ub = Before.UnitsPerMetre;
        var bb1 = Box(Before, r.Item1.Node); var bb2 = Box(Before, r.Item2.Node);
        var ab1 = Box(After, a1); var ab2 = Box(After, a2);
        if (ab1 == null || ab2 == null)
        {
            c.Status = CompareStatus.NotChecked;
            c.Note = "Not checked: an item has no geometry in the newer file.";
            return c;
        }
        var nb1 = ToBefore(ab1); var nb2 = ToBefore(ab2);   // newer boxes, in the clash report's coordinates
        c.Change1 = Change(bb1, nb1, ub);
        c.Change2 = Change(bb2, nb2, ub);
        // an item drawn again counts as changed, even when the new one is just where the old one was
        if (redrawn.TryGetValue(r.Item1.Node, out var new1)) c.Change1 = $"drawn again as element {new1}{(c.Change1.Length > 0 ? ", " + c.Change1 : "")}";
        if (redrawn.TryGetValue(r.Item2.Node, out var new2)) c.Change2 = $"drawn again as element {new2}{(c.Change2.Length > 0 ? ", " + c.Change2 : "")}";

        double tol = r.Test.Tolerance, was = Math.Abs(r.Distance);
        // neither item changed: the clash is the one Navisworks found, whatever this program makes of the shapes
        if (c.Change1.Length == 0 && c.Change2.Length == 0)
        {
            c.Status = CompareStatus.Clashing;
            c.Overlap = was;
            c.Note = "Still clashing: neither item has changed.";
            return c;
        }

        // where the two newer items could meet: the overlap of their boxes, grown by half a metre
        double grow = 0.5 * ub;
        var lo = new double[3]; var hi = new double[3];
        bool apart = false;
        for (int k = 0; k < 3; k++)
        {
            lo[k] = Math.Max(nb1[k], nb2[k]) - grow;
            hi[k] = Math.Min(nb1[3 + k], nb2[3 + k]) + grow;
            if (lo[k] > hi[k]) apart = true;
        }
        if (apart && !Reproduces(r, bb1, bb2, grow))
        {
            c.Status = CompareStatus.NotChecked;
            c.Note = "Not checked: an item changed, but this program does not read the original items' shapes where Navisworks found the clash, so it cannot tell whether the clash is gone. Look at it in the 3D views.";
            return c;
        }
        if (apart)
        {
            c.Status = CompareStatus.Resolved;
            c.Gap = double.PositiveInfinity;
            c.Note = "Resolved: the items are now more than half a metre apart.";
            return c;
        }
        // the newer triangles, taken into the clash report's coordinates, relative to the middle of that region
        double[] origin = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
        var t1 = Triangles(After, a1, origin, lo, hi);
        var t2 = Triangles(After, a2, origin, lo, hi);
        c.Approximate = t1.Approximate || t2.Approximate;
        var (cross, dist) = TriangleSet.Proximity(t1, t2, grow);
        // no surfaces cross, but one item can now be wholly inside the other
        if (!cross && Inside(a1, a2, nb1, nb2) is string inside)
        {
            c.Status = CompareStatus.Clashing;
            c.Note = $"Still clashing: {inside}.";
            return c;
        }
        if (!cross && !Reproduces(r, bb1, bb2, grow))
        {
            c.Status = CompareStatus.NotChecked;
            c.Note = "Not checked: an item changed, but this program does not read the original items' shapes where Navisworks found the clash, so it cannot tell whether the clash is gone. Look at it in the 3D views.";
            return c;
        }
        if (!cross)
        {
            c.Status = CompareStatus.Resolved;
            c.Gap = double.IsInfinity(dist) ? double.PositiveInfinity : dist / ub;
            c.Note = double.IsInfinity(c.Gap) ? "Resolved: the items are now more than half a metre apart."
                : c.Gap < 0.0005 ? "Resolved: the items now only touch."
                : $"Resolved: the items are now {Mm(c.Gap)} apart.";
            return c;
        }

        // Still overlapping: estimate the new depth with the same measure on the older and the newer geometry,
        // scaled by the depth Navisworks found for the older one.
        double estNew = OverlapEstimate(t1, t2);
        double estOld = double.NaN;
        if (bb1 != null && bb2 != null && was > 0)
        {
            var olo = new double[3]; var ohi = new double[3];
            for (int k = 0; k < 3; k++) { olo[k] = Math.Max(bb1[k], bb2[k]) - grow; ohi[k] = Math.Min(bb1[3 + k], bb2[3 + k]) + grow; }
            double[] oo = [(olo[0] + ohi[0]) / 2, (olo[1] + ohi[1]) / 2, (olo[2] + ohi[2]) / 2];
            var o1 = TriangleSet.From(Before, Fragments(Before, r.Item1.Node), oo, olo, ohi);
            var o2 = TriangleSet.From(Before, Fragments(Before, r.Item2.Node), oo, olo, ohi);
            if (TriangleSet.Proximity(o1, o2, grow).Intersect) estOld = OverlapEstimate(o1, o2);
        }
        double depth = estOld > 0.005 * ub ? was * estNew / estOld : estNew / ub;
        c.Overlap = depth;
        if (tol > 0 && depth < tol)
        {
            c.Status = CompareStatus.UnderTolerance;
            c.Note = $"The items still meet, but only by about {Mm(depth)}: under the test's {Mm(tol)} tolerance, so the test would likely no longer report it.";
        }
        else
        {
            c.Status = CompareStatus.Clashing;
            c.Note = $"Still clashing: the items overlap by about {Mm(depth)}{(was > 0 ? $" (was {Mm(was)})" : "")}.";
        }
        return c;
    }

    /// <summary>
    /// When the box of one newer item lies within the other's: whether that item is inside the other's closed
    /// surface (a sentence saying so), or null. Items with crossing surfaces are found by the triangle test.
    /// </summary>
    string? Inside(int a1, int a2, double[] nb1, double[] nb2)
    {
        double eps = 0.001 * Before.UnitsPerMetre;
        bool Within(double[] i, double[] o) =>
            Enumerable.Range(0, 3).All(k => i[k] >= o[k] - eps && i[3 + k] <= o[3 + k] + eps);
        foreach (var (inner, outer, ib, ob, what) in new[] { (a1, a2, nb1, nb2, "item 1 is now inside item 2"), (a2, a1, nb2, nb1, "item 2 is now inside item 1") })
        {
            if (!Within(ib, ob)) continue;
            double[] o = [(ib[0] + ib[3]) / 2, (ib[1] + ib[4]) / 2, (ib[2] + ib[5]) / 2];
            // the whole of the outer item, and the inner one
            var outerSet = Triangles(After, outer, o, [ob[0] - eps, ob[1] - eps, ob[2] - eps], [ob[3] + eps, ob[4] + eps, ob[5] + eps]);
            var innerSet = Triangles(After, inner, o, [ib[0] - eps, ib[1] - eps, ib[2] - eps], [ib[3] + eps, ib[4] + eps, ib[5] + eps]);
            if (innerSet.IsEmpty || outerSet.IsEmpty) continue;
            var v = innerSet.V;
            // the middle of the inner item's first triangle: not on an edge of the outer surface by chance
            if (outerSet.Contains((v[0] + v[3] + v[6]) / 3.0, (v[1] + v[4] + v[7]) / 3.0, (v[2] + v[5] + v[8]) / 3.0)) return what;
        }
        return null;
    }

    /// <summary>Whether the original items, as this program reads them, overlap as Navisworks found.</summary>
    bool Reproduces(ClashResult r, double[]? bb1, double[]? bb2, double grow)
    {
        if (bb1 == null || bb2 == null) return false;
        var lo = new double[3]; var hi = new double[3];
        for (int k = 0; k < 3; k++)
        {
            lo[k] = Math.Max(bb1[k], bb2[k]) - grow; hi[k] = Math.Min(bb1[3 + k], bb2[3 + k]) + grow;
            if (lo[k] > hi[k]) return false;
        }
        double[] o = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
        var o1 = TriangleSet.From(Before, Fragments(Before, r.Item1.Node), o, lo, hi);
        var o2 = TriangleSet.From(Before, Fragments(Before, r.Item2.Node), o, lo, hi);
        return TriangleSet.Proximity(o1, o2, grow).Intersect;
    }

    /// <summary>The overlap depth measure, in the clash report's units: within the overlap of the two sets' boxes.</summary>
    static double OverlapEstimate(TriangleSet a, TriangleSet b)
    {
        var lo = new double[3]; var hi = new double[3];
        for (int k = 0; k < 3; k++) { lo[k] = Math.Max(a.Min[k], b.Min[k]) - 1e-4; hi[k] = Math.Min(a.Max[k], b.Max[k]) + 1e-4; }
        return TriangleSet.OverlapDepth(a, b, lo, hi);
    }

    /// <summary>The triangles of a newer item near the region, in the clash report's coordinates, relative to origin.</summary>
    TriangleSet Triangles(NwdDocument d, int node, double[] origin, double[] lo, double[] hi)
    {
        // the region and origin in the newer file's coordinates
        double[] o = [Scale * origin[0] + Offset[0], Scale * origin[1] + Offset[1], Scale * origin[2] + Offset[2]];
        double[] l = [Scale * lo[0] + Offset[0], Scale * lo[1] + Offset[1], Scale * lo[2] + Offset[2]];
        double[] h = [Scale * hi[0] + Offset[0], Scale * hi[1] + Offset[1], Scale * hi[2] + Offset[2]];
        var t = TriangleSet.From(d, Fragments(d, node), o, l, h);
        if (Scale == 1) return t;
        var v = t.V;
        var scaled = new float[v.Length];
        for (int i = 0; i < v.Length; i++) scaled[i] = (float)(v[i] / Scale);
        return new TriangleSet(scaled, t.Approximate);
    }

    /// <summary>How an item changed, comparing its box before and after (both in the clash report's units).</summary>
    static string Change(double[]? before, double[] after, double units)
    {
        if (before == null) return "";
        double moved = 0, size = 0;
        for (int k = 0; k < 3; k++)
        {
            double cb = (before[k] + before[3 + k]) / 2, ca = (after[k] + after[3 + k]) / 2;
            moved += (ca - cb) * (ca - cb);
            size = Math.Max(size, Math.Abs((after[3 + k] - after[k]) - (before[3 + k] - before[k])));
        }
        moved = Math.Sqrt(moved) / units;
        size /= units;
        // models exported again (for example as NWC instead of from Autodesk Docs) differ by a few millimetres
        if (moved < 0.01 && size < 0.02) return "";
        if (size < 0.02) return $"moved {Mm(moved)}";
        return "changed shape";
    }

    public static string Mm(double metres) => metres >= 1 ? $"{metres:0.00} m" : $"{Math.Round(metres * 1000):0} mm";
}
