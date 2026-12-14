using NavisEagles.Nwd.Model;

namespace NavisEagles.Nwd.Compare;

/// <summary>
/// The triangles of one clash item in model coordinates, relative to an origin near the clash (so single
/// precision is enough), with a bounding volume hierarchy for distance and overlap queries.
/// </summary>
public sealed class TriangleSet
{
    /// <summary>9 values per triangle: the three corners.</summary>
    public float[] V { get; }
    public int Count => V.Length / 9;
    /// <summary>True when some of the item's geometry could not be read and its box stands in for it.</summary>
    public bool Approximate { get; }
    public double[] Min { get; } = [double.MaxValue, double.MaxValue, double.MaxValue];
    public double[] Max { get; } = [double.MinValue, double.MinValue, double.MinValue];
    public bool IsEmpty => V.Length == 0;

    // the hierarchy: per node a box (6 floats), then either two children or a range of triangles
    float[] nodeBox = [];
    int[] nodeLeft = [], nodeRight = [], nodeStart = [], nodeCount = [];
    int[] order = [];

    public TriangleSet(float[] v, bool approximate)
    {
        V = v;
        Approximate = approximate;
        for (int i = 0; i < v.Length; i += 3)
            for (int a = 0; a < 3; a++)
            {
                if (v[i + a] < Min[a]) Min[a] = v[i + a];
                if (v[i + a] > Max[a]) Max[a] = v[i + a];
            }
        Build();
    }

    /// <summary>
    /// The triangles of the given fragments, relative to <paramref name="origin"/>. Only triangles that reach into
    /// <paramref name="clipMin"/>..<paramref name="clipMax"/> are kept when a clip box is given (in model coordinates).
    /// </summary>
    public static TriangleSet From(NwdDocument doc, IEnumerable<int> fragments, double[] origin, double[]? clipMin = null, double[]? clipMax = null)
    {
        var fr = doc.Fragments!;
        var geo = doc.Geometry!;
        var o = new List<float>();
        bool approx = false;
        Span<double> w = stackalloc double[9];
        foreach (int f in fragments)
        {
            if (fr.Primitive[f] != 4) continue;
            int b = 6 * f;
            if (clipMin != null && clipMax != null &&
                (fr.Box[b] > clipMax[0] || fr.Box[b + 3] < clipMin[0] || fr.Box[b + 1] > clipMax[1] || fr.Box[b + 4] < clipMin[1] ||
                 fr.Box[b + 2] > clipMax[2] || fr.Box[b + 5] < clipMin[2]))
                continue;
            var xf = fr.Xform[f];
            Mesh? mesh = null;
            try { if (fr.Geometry[f] >= 0) mesh = geo.CachedMesh(fr.Geometry[f]); }
            catch (Exception e) when (e is InvalidDataException or IndexOutOfRangeException or ArgumentException) { }
            if (mesh == null || mesh.Indices.Length == 0)
            {
                // the box stands in for geometry that could not be read
                approx = true;
                var lb = fr.LocalBox.AsSpan(6 * f, 6);
                var c = new double[24];
                for (int k = 0; k < 8; k++)
                {
                    xf.Apply((k & 1) != 0 ? lb[3] : lb[0], (k & 2) != 0 ? lb[4] : lb[1], (k & 4) != 0 ? lb[5] : lb[2], out var x, out var y, out var z);
                    c[3 * k] = x - origin[0]; c[3 * k + 1] = y - origin[1]; c[3 * k + 2] = z - origin[2];
                }
                foreach (int k in BoxIndices) { o.Add((float)c[3 * k]); o.Add((float)c[3 * k + 1]); o.Add((float)c[3 * k + 2]); }
                continue;
            }
            var p = mesh.Positions;
            var idx = mesh.Indices;
            for (int t = 0; t + 2 < idx.Length; t += 3)
            {
                for (int k = 0; k < 3; k++)
                {
                    int q = 3 * idx[t + k];
                    xf.Apply(p[q], p[q + 1], p[q + 2], out var x, out var y, out var z);
                    w[3 * k] = x; w[3 * k + 1] = y; w[3 * k + 2] = z;
                }
                if (clipMin != null && clipMax != null)
                {
                    bool outside = false;
                    for (int a = 0; a < 3 && !outside; a++)
                        outside = Math.Max(w[a], Math.Max(w[3 + a], w[6 + a])) < clipMin[a] || Math.Min(w[a], Math.Min(w[3 + a], w[6 + a])) > clipMax[a];
                    if (outside) continue;
                }
                for (int k = 0; k < 9; k++) o.Add((float)(w[k] - origin[k % 3]));
            }
        }
        return new TriangleSet(o.ToArray(), approx);
    }

    static readonly int[] BoxIndices =
    [
        0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4,
        2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5,
    ];

    void Build()
    {
        int n = Count;
        order = new int[n];
        for (int i = 0; i < n; i++) order[i] = i;
        int cap = Math.Max(1, 2 * n);
        nodeBox = new float[6 * cap];
        nodeLeft = new int[cap]; nodeRight = new int[cap]; nodeStart = new int[cap]; nodeCount = new int[cap];
        if (n == 0) return;
        var cent = new float[3 * n];
        for (int t = 0; t < n; t++)
            for (int a = 0; a < 3; a++)
                cent[3 * t + a] = (V[9 * t + a] + V[9 * t + 3 + a] + V[9 * t + 6 + a]) / 3;
        int used = 0;
        var stack = new Stack<(int node, int start, int count)>();
        int root = used++;
        stack.Push((root, 0, n));
        while (stack.Count > 0)
        {
            var (node, start, count) = stack.Pop();
            float x0 = float.MaxValue, y0 = float.MaxValue, z0 = float.MaxValue, x1 = float.MinValue, y1 = float.MinValue, z1 = float.MinValue;
            float c0x = float.MaxValue, c0y = float.MaxValue, c0z = float.MaxValue, c1x = float.MinValue, c1y = float.MinValue, c1z = float.MinValue;
            for (int i = start; i < start + count; i++)
            {
                int t = order[i];
                for (int k = 0; k < 3; k++)
                {
                    int q = 9 * t + 3 * k;
                    x0 = Math.Min(x0, V[q]); y0 = Math.Min(y0, V[q + 1]); z0 = Math.Min(z0, V[q + 2]);
                    x1 = Math.Max(x1, V[q]); y1 = Math.Max(y1, V[q + 1]); z1 = Math.Max(z1, V[q + 2]);
                }
                c0x = Math.Min(c0x, cent[3 * t]); c0y = Math.Min(c0y, cent[3 * t + 1]); c0z = Math.Min(c0z, cent[3 * t + 2]);
                c1x = Math.Max(c1x, cent[3 * t]); c1y = Math.Max(c1y, cent[3 * t + 1]); c1z = Math.Max(c1z, cent[3 * t + 2]);
            }
            int nb = 6 * node;
            nodeBox[nb] = x0; nodeBox[nb + 1] = y0; nodeBox[nb + 2] = z0; nodeBox[nb + 3] = x1; nodeBox[nb + 4] = y1; nodeBox[nb + 5] = z1;
            if (count <= 4)
            {
                nodeLeft[node] = -1; nodeStart[node] = start; nodeCount[node] = count;
                continue;
            }
            // split at the middle of the longest side of the centres' box
            float ex = c1x - c0x, ey = c1y - c0y, ez = c1z - c0z;
            int axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
            float mid = axis == 0 ? (c0x + c1x) / 2 : axis == 1 ? (c0y + c1y) / 2 : (c0z + c1z) / 2;
            int lo = start, hi = start + count - 1;
            while (lo <= hi)
            {
                if (cent[3 * order[lo] + axis] < mid) lo++;
                else { (order[lo], order[hi]) = (order[hi], order[lo]); hi--; }
            }
            int leftCount = lo - start;
            if (leftCount == 0 || leftCount == count) leftCount = count / 2;   // all centres alike
            int l = used++, r = used++;
            nodeLeft[node] = l; nodeRight[node] = r;
            stack.Push((l, start, leftCount));
            stack.Push((r, start + leftCount, count - leftCount));
        }
    }

    /// <summary>
    /// Whether a point (relative to the origin) is inside the closed surface these triangles make: a ray from it
    /// crosses the surface an odd number of times. Three rays in skewed directions vote, so a small gap in a
    /// surface, or a ray grazing an edge, does not decide it alone.
    /// </summary>
    public bool Contains(double x, double y, double z)
    {
        if (Count == 0) return false;
        int odd = 0;
        foreach (var d in RayDirections) if ((Hits(x, y, z, d) & 1) == 1) odd++;
        return odd >= 2;
    }

    static readonly double[][] RayDirections = [Unit(0.577, 0.581, 0.573), Unit(-0.612, 0.317, 0.724), Unit(0.213, -0.828, -0.519)];

    static double[] Unit(double x, double y, double z)
    {
        double l = Math.Sqrt(x * x + y * y + z * z);
        return [x / l, y / l, z / l];
    }

    /// <summary>How many triangles the ray from (x, y, z) in direction d passes through.</summary>
    int Hits(double x, double y, double z, double[] d)
    {
        int hits = 0;
        var stack = new Stack<int>();
        stack.Push(0);
        Span<double> t = stackalloc double[9];
        while (stack.Count > 0)
        {
            int node = stack.Pop();
            if (!RayMeetsBox(x, y, z, d, node)) continue;
            if (nodeLeft[node] >= 0) { stack.Push(nodeLeft[node]); stack.Push(nodeRight[node]); continue; }
            for (int i = nodeStart[node]; i < nodeStart[node] + nodeCount[node]; i++)
            {
                int q = 9 * order[i];
                for (int k = 0; k < 9; k++) t[k] = V[q + k];
                if (RayThrough(x, y, z, d, t)) hits++;
            }
        }
        return hits;
    }

    bool RayMeetsBox(double x, double y, double z, double[] d, int node)
    {
        int b = 6 * node;
        double near = 0, far = double.MaxValue;
        double[] o = [x, y, z];
        for (int k = 0; k < 3; k++)
        {
            double lo = nodeBox[b + k] - 1e-5, hi = nodeBox[b + 3 + k] + 1e-5;
            if (Math.Abs(d[k]) < 1e-12)
            {
                if (o[k] < lo || o[k] > hi) return false;
                continue;
            }
            double t1 = (lo - o[k]) / d[k], t2 = (hi - o[k]) / d[k];
            if (t1 > t2) (t1, t2) = (t2, t1);
            near = Math.Max(near, t1); far = Math.Min(far, t2);
            if (near > far) return false;
        }
        return true;
    }

    /// <summary>Möller–Trumbore: the ray from (x, y, z) along d passes through triangle t (ahead of its start).</summary>
    static bool RayThrough(double x, double y, double z, double[] d, ReadOnlySpan<double> t)
    {
        double e1x = t[3] - t[0], e1y = t[4] - t[1], e1z = t[5] - t[2];
        double e2x = t[6] - t[0], e2y = t[7] - t[1], e2z = t[8] - t[2];
        double hx = d[1] * e2z - d[2] * e2y, hy = d[2] * e2x - d[0] * e2z, hz = d[0] * e2y - d[1] * e2x;
        double det = e1x * hx + e1y * hy + e1z * hz;
        if (Math.Abs(det) < 1e-12) return false;
        double inv = 1 / det;
        double sx = x - t[0], sy = y - t[1], sz = z - t[2];
        double u = (sx * hx + sy * hy + sz * hz) * inv;
        if (u < 0 || u > 1) return false;
        double cx = sy * e1z - sz * e1y, cy = sz * e1x - sx * e1z, cz = sx * e1y - sy * e1x;
        double v = (d[0] * cx + d[1] * cy + d[2] * cz) * inv;
        if (v < 0 || u + v > 1) return false;
        return (e2x * cx + e2y * cy + e2z * cz) * inv > 1e-7;
    }

    /// <summary>
    /// How the two sets meet: whether a triangle edge of one passes through a triangle of the other (they
    /// intersect), and the smallest distance between them (0 when touching or intersecting). Distances above
    /// <paramref name="farther"/> are not worked out exactly: <see cref="double.PositiveInfinity"/> is returned for them.
    /// </summary>
    public static (bool Intersect, double Distance) Proximity(TriangleSet a, TriangleSet b, double farther = 5)
    {
        if (a.IsEmpty || b.IsEmpty) return (false, double.PositiveInfinity);
        double best = farther;
        bool cross = false;
        var stack = new Stack<(int, int)>();
        stack.Push((0, 0));
        Span<double> ta = stackalloc double[9], tb = stackalloc double[9];
        while (stack.Count > 0)
        {
            var (na, nbn) = stack.Pop();
            double lb = BoxDistance(a.nodeBox, na, b.nodeBox, nbn);
            if (lb > best || cross && lb > 0) continue;
            bool leafA = a.nodeLeft[na] < 0, leafB = b.nodeLeft[nbn] < 0;
            if (leafA && leafB)
            {
                for (int i = a.nodeStart[na]; i < a.nodeStart[na] + a.nodeCount[na]; i++)
                {
                    a.Load(a.order[i], ta);
                    for (int j = b.nodeStart[nbn]; j < b.nodeStart[nbn] + b.nodeCount[nbn]; j++)
                    {
                        b.Load(b.order[j], tb);
                        if (TriTri.Crosses(ta, tb) || TriTri.Crosses(tb, ta)) { cross = true; best = 0; return (true, 0); }
                        if (best > 0)
                        {
                            double d = TriTri.Distance(ta, tb);
                            if (d < best) best = d;
                        }
                    }
                }
                continue;
            }
            // open the larger box first
            if (leafB || !leafA && a.Size(na) >= b.Size(nbn))
            {
                stack.Push((a.nodeLeft[na], nbn)); stack.Push((a.nodeRight[na], nbn));
            }
            else
            {
                stack.Push((na, b.nodeLeft[nbn])); stack.Push((na, b.nodeRight[nbn]));
            }
        }
        return (cross, best >= farther ? double.PositiveInfinity : best);
    }

    double Size(int node)
    {
        int b = 6 * node;
        return nodeBox[b + 3] - nodeBox[b] + nodeBox[b + 4] - nodeBox[b + 1] + nodeBox[b + 5] - nodeBox[b + 2];
    }

    void Load(int t, Span<double> o)
    {
        for (int k = 0; k < 9; k++) o[k] = V[9 * t + k];
    }

    static double BoxDistance(float[] a, int na, float[] b, int nb)
    {
        double s = 0;
        int p = 6 * na, q = 6 * nb;
        for (int k = 0; k < 3; k++)
        {
            double gap = Math.Max(a[p + k] - b[q + 3 + k], b[q + k] - a[p + 3 + k]);
            if (gap > 0) s += gap * gap;
        }
        return Math.Sqrt(s);
    }

    /// <summary>
    /// How far the two sets overlap: the shortest move, among many directions, that would take the parts of
    /// them inside <paramref name="regionMin"/>..<paramref name="regionMax"/> apart. An estimate of the
    /// penetration depth Navisworks reports for a hard clash.
    /// </summary>
    public static double OverlapDepth(TriangleSet a, TriangleSet b, double[]? regionMin = null, double[]? regionMax = null)
    {
        var pa = a.Points(regionMin, regionMax);
        var pb = b.Points(regionMin, regionMax);
        if (pa.Count == 0 || pb.Count == 0) return 0;
        double best = double.MaxValue;
        foreach (var d in Directions)
        {
            double aMin = double.MaxValue, aMax = double.MinValue, bMin = double.MaxValue, bMax = double.MinValue;
            for (int i = 0; i < pa.Count; i += 3)
            {
                double s = pa[i] * d[0] + pa[i + 1] * d[1] + pa[i + 2] * d[2];
                if (s < aMin) aMin = s;
                if (s > aMax) aMax = s;
            }
            for (int i = 0; i < pb.Count; i += 3)
            {
                double s = pb[i] * d[0] + pb[i + 1] * d[1] + pb[i + 2] * d[2];
                if (s < bMin) bMin = s;
                if (s > bMax) bMax = s;
            }
            double overlap = Math.Min(aMax - bMin, bMax - aMin);
            if (overlap < best) best = overlap;
        }
        return Math.Max(0, best);
    }

    /// <summary>The corners of the triangles, each triangle first clipped to the box when one is given.</summary>
    List<float> Points(double[]? min, double[]? max)
    {
        var o = new List<float>(V.Length);
        if (min == null || max == null)
        {
            o.AddRange(V);
            return o;
        }
        var poly = new List<double>(48);
        var next = new List<double>(48);
        for (int t = 0; t < V.Length; t += 9)
        {
            bool inside = true, outside = false;
            for (int a = 0; a < 3 && !outside; a++)
            {
                double lo = Math.Min(V[t + a], Math.Min(V[t + 3 + a], V[t + 6 + a])), hi = Math.Max(V[t + a], Math.Max(V[t + 3 + a], V[t + 6 + a]));
                if (hi < min[a] || lo > max[a]) outside = true;
                if (lo < min[a] || hi > max[a]) inside = false;
            }
            if (outside) continue;
            if (inside) { for (int k = 0; k < 9; k++) o.Add(V[t + k]); continue; }
            poly.Clear();
            for (int k = 0; k < 9; k++) poly.Add(V[t + k]);
            // Sutherland–Hodgman against the six sides of the box
            for (int side = 0; side < 6 && poly.Count > 0; side++)
            {
                int a = side % 3;
                bool upper = side >= 3;
                double lim = upper ? max[a] : min[a];
                next.Clear();
                int m = poly.Count / 3;
                for (int i = 0; i < m; i++)
                {
                    int j = (i + 1) % m;
                    double pi = poly[3 * i + a], pj = poly[3 * j + a];
                    bool inI = upper ? pi <= lim : pi >= lim, inJ = upper ? pj <= lim : pj >= lim;
                    if (inI) { next.Add(poly[3 * i]); next.Add(poly[3 * i + 1]); next.Add(poly[3 * i + 2]); }
                    if (inI != inJ)
                    {
                        double f = (lim - pi) / (pj - pi);
                        for (int k = 0; k < 3; k++) next.Add(poly[3 * i + k] + f * (poly[3 * j + k] - poly[3 * i + k]));
                    }
                }
                (poly, next) = (next, poly);
            }
            foreach (var v in poly) o.Add((float)v);
        }
        return o;
    }

    /// <summary>Directions spread evenly over a half sphere (a direction and its opposite give the same overlap).</summary>
    public static readonly double[][] Directions = MakeDirections(96);

    static double[][] MakeDirections(int n)
    {
        var o = new List<double[]> { new double[] { 1, 0, 0 }, new double[] { 0, 1, 0 }, new double[] { 0, 0, 1 } };
        double golden = Math.PI * (3 - Math.Sqrt(5));
        for (int i = 0; i < n; i++)
        {
            double z = 1 - (i + 0.5) / n;   // 1..0: the upper half
            double r = Math.Sqrt(1 - z * z), t = golden * i;
            o.Add([r * Math.Cos(t), r * Math.Sin(t), z]);
        }
        return o.ToArray();
    }
}

/// <summary>Triangle tests on 9 doubles per triangle.</summary>
static class TriTri
{
    /// <summary>True when an edge of <paramref name="a"/> passes through the inside of <paramref name="b"/> (not only touching it).</summary>
    public static bool Crosses(ReadOnlySpan<double> a, ReadOnlySpan<double> b)
    {
        for (int e = 0; e < 3; e++)
        {
            int p = 3 * e, q = 3 * ((e + 1) % 3);
            if (SegmentThrough(a[p], a[p + 1], a[p + 2], a[q], a[q + 1], a[q + 2], b)) return true;
        }
        return false;
    }

    static bool SegmentThrough(double px, double py, double pz, double qx, double qy, double qz, ReadOnlySpan<double> t)
    {
        // Möller–Trumbore with the segment p..q
        double dx = qx - px, dy = qy - py, dz = qz - pz;
        double e1x = t[3] - t[0], e1y = t[4] - t[1], e1z = t[5] - t[2];
        double e2x = t[6] - t[0], e2y = t[7] - t[1], e2z = t[8] - t[2];
        double hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
        double det = e1x * hx + e1y * hy + e1z * hz;
        double scale = Math.Sqrt((e1x * e1x + e1y * e1y + e1z * e1z) * (e2x * e2x + e2y * e2y + e2z * e2z) * (dx * dx + dy * dy + dz * dz));
        if (Math.Abs(det) <= 1e-9 * scale) return false;   // parallel: at most touching
        double inv = 1 / det;
        double sx = px - t[0], sy = py - t[1], sz = pz - t[2];
        double u = (sx * hx + sy * hy + sz * hz) * inv;
        const double Eps = 1e-6;
        if (u <= Eps || u >= 1 - Eps) return false;
        double cx = sy * e1z - sz * e1y, cy = sz * e1x - sx * e1z, cz = sx * e1y - sy * e1x;
        double v = (dx * cx + dy * cy + dz * cz) * inv;
        if (v <= Eps || u + v >= 1 - Eps) return false;
        double s = (e2x * cx + e2y * cy + e2z * cz) * inv;
        return s > Eps && s < 1 - Eps;
    }

    /// <summary>Smallest distance between two triangles that do not cross each other.</summary>
    public static double Distance(ReadOnlySpan<double> a, ReadOnlySpan<double> b)
    {
        double best = double.MaxValue;
        for (int k = 0; k < 3; k++)
        {
            best = Math.Min(best, PointTriangle(a[3 * k], a[3 * k + 1], a[3 * k + 2], b));
            best = Math.Min(best, PointTriangle(b[3 * k], b[3 * k + 1], b[3 * k + 2], a));
        }
        for (int i = 0; i < 3; i++)
            for (int j = 0; j < 3; j++)
            {
                int p = 3 * i, q = 3 * ((i + 1) % 3), r = 3 * j, s = 3 * ((j + 1) % 3);
                best = Math.Min(best, SegmentSegment(a[p], a[p + 1], a[p + 2], a[q], a[q + 1], a[q + 2], b[r], b[r + 1], b[r + 2], b[s], b[s + 1], b[s + 2]));
            }
        return best;
    }

    /// <summary>Distance from a point to a triangle (closest point by Voronoi regions).</summary>
    static double PointTriangle(double px, double py, double pz, ReadOnlySpan<double> t)
    {
        double ax = t[0], ay = t[1], az = t[2], bx = t[3], by = t[4], bz = t[5], cx = t[6], cy = t[7], cz = t[8];
        double abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
        double apx = px - ax, apy = py - ay, apz = pz - az;
        double d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
        if (d1 <= 0 && d2 <= 0) return Len(apx, apy, apz);
        double bpx = px - bx, bpy = py - by, bpz = pz - bz;
        double d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
        if (d3 >= 0 && d4 <= d3) return Len(bpx, bpy, bpz);
        double vc = d1 * d4 - d3 * d2;
        if (vc <= 0 && d1 >= 0 && d3 <= 0)
        {
            double v = d1 / (d1 - d3);
            return Len(px - (ax + v * abx), py - (ay + v * aby), pz - (az + v * abz));
        }
        double cpx = px - cx, cpy = py - cy, cpz = pz - cz;
        double d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
        if (d6 >= 0 && d5 <= d6) return Len(cpx, cpy, cpz);
        double vb = d5 * d2 - d1 * d6;
        if (vb <= 0 && d2 >= 0 && d6 <= 0)
        {
            double w = d2 / (d2 - d6);
            return Len(px - (ax + w * acx), py - (ay + w * acy), pz - (az + w * acz));
        }
        double va = d3 * d6 - d5 * d4;
        if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0)
        {
            double w = (d4 - d3) / (d4 - d3 + (d5 - d6));
            return Len(px - (bx + w * (cx - bx)), py - (by + w * (cy - by)), pz - (bz + w * (cz - bz)));
        }
        double den = va + vb + vc;
        if (Math.Abs(den) < 1e-300) return Len(apx, apy, apz);   // a degenerate triangle
        double vv = vb / den, ww = vc / den;
        return Len(px - (ax + abx * vv + acx * ww), py - (ay + aby * vv + acy * ww), pz - (az + abz * vv + acz * ww));
    }

    /// <summary>Distance between segments p1..q1 and p2..q2.</summary>
    static double SegmentSegment(double p1x, double p1y, double p1z, double q1x, double q1y, double q1z,
                                 double p2x, double p2y, double p2z, double q2x, double q2y, double q2z)
    {
        double d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z;
        double d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z;
        double rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z;
        double a = d1x * d1x + d1y * d1y + d1z * d1z, e = d2x * d2x + d2y * d2y + d2z * d2z, f = d2x * rx + d2y * ry + d2z * rz;
        double s, t;
        const double Tiny = 1e-18;
        if (a <= Tiny && e <= Tiny) return Len(rx, ry, rz);
        if (a <= Tiny) { s = 0; t = Math.Clamp(f / e, 0, 1); }
        else
        {
            double c = d1x * rx + d1y * ry + d1z * rz;
            if (e <= Tiny) { t = 0; s = Math.Clamp(-c / a, 0, 1); }
            else
            {
                double b = d1x * d2x + d1y * d2y + d1z * d2z;
                double den = a * e - b * b;
                s = den > Tiny ? Math.Clamp((b * f - c * e) / den, 0, 1) : 0;
                t = (b * s + f) / e;
                if (t < 0) { t = 0; s = Math.Clamp(-c / a, 0, 1); }
                else if (t > 1) { t = 1; s = Math.Clamp((b - c) / a, 0, 1); }
            }
        }
        return Len(p1x + d1x * s - (p2x + d2x * t), p1y + d1y * s - (p2y + d2y * t), p1z + d1z * s - (p2z + d2z * t));
    }

    static double Len(double x, double y, double z) => Math.Sqrt(x * x + y * y + z * z);
}
