using System.Buffers.Binary;

namespace NavisEagles.Nwd.Model;

/// <summary>What the camera sees, for <see cref="ViewSceneBuilder"/>. All coordinates are in metres, in the model's coordinates.</summary>
/// <summary>
/// One step of hiding or showing in the selection tree: op "hide", "ghost" (see-through) or "show" (neither), on tree
/// nodes with everything under them; no nodes: the whole model.
/// </summary>
public sealed record VisibilityStep(string Op, int[]? Nodes);

public sealed class ViewRequest
{
    public double[] Position { get; init; } = [0, 0, 0];
    public double[] Direction { get; init; } = [0, 0, -1];
    public double[] Up { get; init; } = [0, 1, 0];
    public bool Orthographic { get; init; }
    /// <summary>Vertical field of view in radians (perspective).</summary>
    public double Fov { get; init; } = Math.PI / 4;
    /// <summary>Height of the view in metres (orthographic).</summary>
    public double Height { get; init; } = 10;
    /// <summary>Width / height of the window.</summary>
    public double Aspect { get; init; } = 1.6;
    /// <summary>Section planes: point xyz then normal xyz; the side the normal points to is kept.</summary>
    public double[][]? Planes { get; init; }
    /// <summary>Section box: only what is inside is kept.</summary>
    public double[]? BoxMin { get; init; }
    public double[]? BoxMax { get; init; }
    /// <summary>
    /// The model around the clash items: other objects are only sent when they reach into this box (the items are
    /// always sent). Unlike the section box, nothing is cut.
    /// </summary>
    public double[]? AroundMin { get; init; }
    public double[]? AroundMax { get; init; }
    /// <summary>Send only the clash items.</summary>
    public bool ItemsOnly { get; init; }
    /// <summary>Selection tree nodes to draw as clash item 1 and item 2 (with everything under them).</summary>
    public int[]? Item1 { get; init; }
    public int[]? Item2 { get; init; }
    /// <summary>Most triangles to send.</summary>
    public int Budget { get; init; } = 1_500_000;
    /// <summary>Smallest object to send, as a fraction of the view height.</summary>
    public double MinSize { get; init; } = 0.003;
    /// <summary>
    /// Fragments the view already draws (bit f set): they are not sent again, but count as in view. With this, a view
    /// that shows every object loads them a page (<see cref="Budget"/> triangles) at a time.
    /// </summary>
    public byte[]? Skip { get; init; }
    /// <summary>Send only the objects selected in the selection tree, to draw over a view that already shows them.</summary>
    public bool SelectedOnly { get; init; }
    /// <summary>Point that positions are given relative to; the camera position when not set.</summary>
    public double[]? Origin { get; init; }
    /// <summary>Fragments to leave out (true), for example models that a newer copy in the same file replaces.</summary>
    public bool[]? Hidden { get; init; }
    /// <summary>
    /// What was hidden or made see-through in the selection tree, in the order it was done: each step acts on
    /// tree nodes with everything under them ("hide", "ghost" for see-through, "show" to undo both).
    /// </summary>
    public VisibilityStep[]? Visibility { get; init; }
    /// <summary>Tree nodes selected (in Review): drawn in the selection colour, with everything under them.</summary>
    public int[]? SelectNodes { get; init; }
    /// <summary>
    /// When the request is in another file's coordinates: a point p of the request is <c>FrameScale * p + FrameOffset</c>
    /// in this file. The scene is then drawn in the request's coordinates, so two files can be shown side by side.
    /// </summary>
    public double FrameScale { get; init; } = 1;
    public double[]? FrameOffset { get; init; }

    /// <summary>The same view of another file drawn with this one: its frame, and what is hidden or selected in it.</summary>
    public ViewRequest ForFile(double frameScale, double[]? frameOffset, VisibilityStep[]? visibility, int[]? selectNodes) => new()
    {
        Position = Position, Direction = Direction, Up = Up, Orthographic = Orthographic, Fov = Fov, Height = Height,
        Aspect = Aspect, Planes = Planes, BoxMin = BoxMin, BoxMax = BoxMax, AroundMin = AroundMin, AroundMax = AroundMax,
        ItemsOnly = ItemsOnly, Budget = Budget, MinSize = MinSize, Skip = Skip, SelectedOnly = SelectedOnly,
        Origin = Origin ?? Position, FrameScale = frameScale, FrameOffset = frameOffset,
        Visibility = visibility, SelectNodes = selectNodes,
    };
}

/// <summary>
/// Builds the part of the whole model that a camera sees, in each object's own colour, for the
/// "Navisworks view" and saved viewpoints. Objects outside the view or cut away by the section
/// planes or box are left out; the rest are taken largest on screen first until the triangle
/// budget is used, so the main shapes appear at once and details fill in as the camera gets closer.
/// The result uses the scene format of <see cref="SceneBuilder"/>.
/// </summary>
public static class ViewSceneBuilder
{
    /// <summary>What a camera sees, largest on screen first (see <see cref="Pick"/>).</summary>
    internal sealed class Picked
    {
        public required List<(double Size, int F)> List;
        public required Dictionary<int, SceneRole> Highlight;
        /// <summary>Per fragment: 2 when it is drawn see-through (null: none).</summary>
        public byte[]? Flags;
        /// <summary>The point positions are given relative to (the request's coordinates), and in this file.</summary>
        public required double[] ViewOrigin, Origin;
        /// <summary>A point of the request is FrameScale * p + FrameOffset in this file.</summary>
        public double FrameScale;
    }

    /// <summary>
    /// The objects the camera sees that are not cut away or hidden, largest on screen first (clash items first of all),
    /// with the distance to the first object straight ahead in <paramref name="st"/>.
    /// </summary>
    internal static Picked Pick(NwdDocument doc, ViewRequest v, SceneStats st, CancellationToken cancel)
    {
        var fr = doc.Fragments ?? throw new InvalidOperationException("No geometry in this file.");
        // the request in this file's coordinates
        double fs = v.FrameScale > 0 && double.IsFinite(v.FrameScale) ? v.FrameScale : 1;
        double[] ft = v.FrameOffset is { Length: 3 } ? v.FrameOffset : [0, 0, 0];
        double[] M(double[] p) => [fs * p[0] + ft[0], fs * p[1] + ft[1], fs * p[2] + ft[2]];
        double[] viewOrigin = v.Origin is { Length: 3 } ? v.Origin : v.Position;
        double[] o = M(viewOrigin);
        double[] position = M(v.Position);
        double[]? bmin = v.BoxMin is { Length: 3 } ? M(v.BoxMin) : null, bmax = v.BoxMax is { Length: 3 } ? M(v.BoxMax) : null;
        double[]? amin = v.AroundMin is { Length: 3 } ? M(v.AroundMin) : null, amax = v.AroundMax is { Length: 3 } ? M(v.AroundMax) : null;
        var hidden = v.Hidden is { } hid && hid.Length == fr.Count ? hid : null;

        // hidden (1), see-through (2) and selected (4) objects chosen in the selection tree, with everything under them
        byte[]? flags = null;
        int selected = 0;
        void Each(int top, Action<int> act)
        {
            if (top < 0 || top >= doc.Tree.Count) return;
            flags ??= new byte[fr.Count];
            int end = doc.Tree.SubtreeEnd(top);
            for (int n = top; n < end; n++)
                foreach (var f in fr.OfNode(n)) act(f);
        }
        foreach (var step in v.Visibility ?? [])
        {
            byte set = step.Op switch { "hide" => 1, "ghost" => 2, _ => 0 };
            if (step.Nodes == null)   // the whole model
            {
                flags ??= new byte[fr.Count];
                for (int f = 0; f < fr.Count; f++) flags[f] = (byte)((flags[f] & ~3) | set);
            }
            else foreach (var top in step.Nodes) Each(top, f => flags![f] = (byte)((flags[f] & ~3) | set));
        }
        foreach (var top in v.SelectNodes ?? [])
            Each(top, f => { if ((flags![f] & 4) == 0) selected++; flags[f] |= 4; });

        // camera frame
        var d = Norm(v.Direction);
        var r = Norm(Cross(d, v.Up));
        if (double.IsNaN(r[0])) r = Norm(Cross(d, Math.Abs(d[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0]));
        var u = Cross(r, d);
        double aspect = Math.Clamp(v.Aspect, 0.1, 10);
        double tanY = Math.Tan(Math.Clamp(v.Fov, 0.01, 3.0) / 2), tanX = tanY * aspect;
        double halfH = Math.Max(v.Height * fs, 1e-3) / 2, halfW = halfH * aspect;
        const double Slack = 1.15;   // load a little past the edges so a small pan shows no gaps
        var planes = (v.Planes ?? []).Where(p => p is { Length: 6 }).Select(p => M(p).Concat(p[3..6]).ToArray()).ToArray();

        var highlight = new Dictionary<int, SceneRole>();
        foreach (var (nodes, role) in new[] { (v.Item1, SceneRole.Item1), (v.Item2, SceneRole.Item2) })
            foreach (var top in nodes ?? [])
            {
                if (top < 0 || top >= doc.Tree.Count) continue;
                int end = doc.Tree.SubtreeEnd(top);
                for (int n = top; n < end; n++)
                    foreach (var f in fr.OfNode(n)) highlight.TryAdd(f, role);
            }

        // pick what is in view, with its size on screen
        var box = fr.Box;
        var picked = new List<(double size, int f)>();
        double focus = double.MaxValue;
        for (int f = 0; f < fr.Count; f++)
        {
            if (fr.Primitive[f] != 4 || fr.Geometry[f] < 0 || hidden != null && hidden[f]) continue;
            bool item = highlight.ContainsKey(f);
            if (flags != null && (flags[f] & 1) != 0 && !item) continue;
            if (v.SelectedOnly && (flags == null || (flags[f] & 4) == 0)) continue;
            int b = 6 * f;
            double cx = (box[b] + box[b + 3]) / 2, cy = (box[b + 1] + box[b + 4]) / 2, cz = (box[b + 2] + box[b + 5]) / 2;
            double hx = (box[b + 3] - box[b]) / 2, hy = (box[b + 4] - box[b + 1]) / 2, hz = (box[b + 5] - box[b + 2]) / 2;
            if (hx < 0 || hy < 0 || hz < 0 || double.IsNaN(cx)) continue;
            double rad = Math.Sqrt(hx * hx + hy * hy + hz * hz);

            if (bmin != null && bmax != null && !Meets(box, b, bmin, bmax)) continue;
            if (!item && (v.ItemsOnly || amin != null && amax != null && !Meets(box, b, amin, amax))) continue;
            bool cut = false;
            foreach (var p in planes)
            {
                // farthest corner on the kept side
                double s = p[3] * (cx - p[0]) + p[4] * (cy - p[1]) + p[5] * (cz - p[2])
                         + Math.Abs(p[3]) * hx + Math.Abs(p[4]) * hy + Math.Abs(p[5]) * hz;
                if (s < 0) { cut = true; break; }
            }
            if (cut) continue;

            double ex = cx - position[0], ey = cy - position[1], ez = cz - position[2];
            double z = ex * d[0] + ey * d[1] + ez * d[2];
            double x = ex * r[0] + ey * r[1] + ez * r[2];
            double y = ex * u[0] + ey * u[1] + ez * u[2];
            double size;
            if (v.Orthographic)
            {
                if (z + rad < 0) continue;
                if (Math.Abs(x) - rad > halfW * Slack || Math.Abs(y) - rad > halfH * Slack) continue;
                size = rad / halfH;
            }
            else
            {
                if (z + rad < 0.01) continue;
                if (Math.Abs(x) - rad * Math.Sqrt(1 + tanX * tanX) > Math.Max(z, 0) * tanX * Slack) continue;
                if (Math.Abs(y) - rad * Math.Sqrt(1 + tanY * tanY) > Math.Max(z, 0) * tanY * Slack) continue;
                size = z <= rad ? 1e9 : rad / (z * tanY);
            }
            st.InView++;
            // what is selected comes first, unless that is too much to load (a whole model file)
            bool chosen = !item && flags != null && (flags[f] & 4) != 0 && selected <= 20_000;
            if (!item && !chosen && size < v.MinSize) continue;
            picked.Add((item ? double.MaxValue : chosen ? 1e12 : size, f));

            // distance to the first solid object straight ahead, so orbiting turns around something sensible
            if (Math.Abs(x) <= hx + hy + hz && Math.Abs(y) <= hx + hy + hz && (flags == null || (flags[f] & 3) == 0))
            {
                double t = RayBox(position, d, box, b);
                if (t > 0 && t < focus) focus = t;
            }
        }
        picked.Sort((a, b) => b.size.CompareTo(a.size));
        cancel.ThrowIfCancellationRequested();
        st.Focus = focus == double.MaxValue ? -1 : focus / fs;
        return new Picked { List = picked, Highlight = highlight, Flags = flags, ViewOrigin = viewOrigin, Origin = o, FrameScale = fs };
    }

    public static byte[] Build(NwdDocument doc, ViewRequest v, CancellationToken cancel, out SceneStats stats)
    {
        var st = stats = new SceneStats();
        var fr = doc.Fragments ?? throw new InvalidOperationException("No geometry in this file.");
        var geo = doc.Geometry ?? throw new InvalidOperationException("No geometry in this file.");
        var pk = Pick(doc, v, st, cancel);
        var picked = pk.List;
        double fs = pk.FrameScale;

        // decode in parallel, a block at a time, until the budget is used
        var batches = new Dictionary<(SceneRole, int, int), Batch>();
        int budget = Math.Max(10_000, v.Budget);
        const int Block = 1024;
        for (int start = 0; start < picked.Count && budget > 0; start += Block)
        {
            cancel.ThrowIfCancellationRequested();
            int end = Math.Min(picked.Count, start + Block);
            var meshes = new Mesh?[end - start];
            Parallel.For(start, end, new ParallelOptions { CancellationToken = cancel }, i =>
                meshes[i - start] = geo.CachedMesh(fr.Geometry[picked[i].F]));
            for (int i = start; i < end && budget > 0; i++)
            {
                var mesh = meshes[i - start];
                if (mesh == null || mesh.Indices.Length == 0) { st.BoxFallbacks++; continue; }
                int f = picked[i].F;
                var role = pk.Highlight.GetValueOrDefault(f, SceneRole.Context);
                float opacity = 1 - Math.Clamp(fr.Transparency[f], 0, 0.9f);
                if (pk.Flags != null && (pk.Flags[f] & 2) != 0 && role == SceneRole.Context) opacity = Math.Min(opacity, 0.25f);
                var key = (role, fr.Color[f], (int)Math.Round(opacity * 20));
                if (!batches.TryGetValue(key, out var bt))
                    batches[key] = bt = new Batch { Role = role, Color = fr.Color[f], Opacity = opacity };
                bt.Add(mesh, fr.Xform[f], pk.Origin, 1 / fs);
                int tris = mesh.Indices.Length / 3;
                budget -= tris;
                st.Triangles += tris;
                if (role == SceneRole.Context) st.ContextFragments++; else st.ItemFragments++;
            }
        }
        return SceneBuilder.Write(batches.Values.Select(b => (b.Role, b.Color, b.Opacity, b.Pos, b.Idx)), pk.ViewOrigin, st);
    }

    sealed class Batch
    {
        public SceneRole Role;
        public int Color;
        public float Opacity;
        public List<float> Pos = new();
        public List<int> Idx = new();

        public void Add(Mesh mesh, Transform xf, double[] o, double scale = 1)
        {
            int baseV = Pos.Count / 3;
            var p = mesh.Positions;
            Pos.EnsureCapacity(Pos.Count + p.Length);
            for (int k = 0; k + 2 < p.Length; k += 3)
            {
                xf.Apply(p[k], p[k + 1], p[k + 2], out var x, out var y, out var z);
                Pos.Add((float)((x - o[0]) * scale)); Pos.Add((float)((y - o[1]) * scale)); Pos.Add((float)((z - o[2]) * scale));
            }
            Idx.EnsureCapacity(Idx.Count + mesh.Indices.Length);
            foreach (var i in mesh.Indices) Idx.Add(baseV + i);
        }
    }

    /// <summary>Whether fragment box b reaches into the box min..max.</summary>
    internal static bool Meets(double[] box, int b, double[] min, double[] max) =>
        box[b] <= max[0] && box[b + 3] >= min[0] && box[b + 1] <= max[1] && box[b + 4] >= min[1] && box[b + 2] <= max[2] && box[b + 5] >= min[2];

    internal static double RayBox(double[] p, double[] d, double[] box, int b)
    {
        double t0 = 0, t1 = double.MaxValue;
        for (int a = 0; a < 3; a++)
        {
            if (Math.Abs(d[a]) < 1e-12)
            {
                if (p[a] < box[b + a] || p[a] > box[b + 3 + a]) return -1;
                continue;
            }
            double ta = (box[b + a] - p[a]) / d[a], tb = (box[b + 3 + a] - p[a]) / d[a];
            if (ta > tb) (ta, tb) = (tb, ta);
            t0 = Math.Max(t0, ta); t1 = Math.Min(t1, tb);
            if (t0 > t1) return -1;
        }
        return t0;
    }

    static double[] Cross(double[] a, double[] b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    static double[] Norm(double[] a)
    {
        double l = Math.Sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
        return [a[0] / l, a[1] / l, a[2] / l];
    }
}
