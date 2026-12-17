using System.Buffers.Binary;
using NavisEagles.Nwd.Clash;

namespace NavisEagles.Nwd.Model;

public enum SceneRole : byte { Context = 0, Item1 = 1, Item2 = 2 }

public sealed class SceneOptions
{
    /// <summary>How far around the clash to show other objects, in metres. 0 shows only the two items.</summary>
    public double ContextMargin { get; init; } = 3;
    /// <summary>Upper limit on context triangles, nearest first.</summary>
    public int MaxContextTriangles { get; init; } = 1_500_000;
    /// <summary>The file's length units per metre (<see cref="NwdDocument.UnitsPerMetre"/>); the margin is in metres.</summary>
    public double UnitsPerMetre { get; init; } = 1;
}

public sealed class SceneStats
{
    public int ItemFragments, ContextFragments, Triangles, BoxFallbacks, SkippedLines, InView;
    /// <summary>Objects in view that the view already draws (<see cref="ViewRequest.Skip"/>), so were not sent.</summary>
    public int Drawn;
    /// <summary>Distance from the camera to the first object straight ahead, or -1.</summary>
    public double Focus = -1;
}

/// <summary>
/// Builds the 3D scene around one clash: the two clashing objects and nearby context,
/// as triangle batches relative to the clash point (so single precision is enough).
/// Binary layout (little-endian): "NWS2", u32 batch count, f64 origin xyz, f64 focus distance (or -1),
/// u32 objects shown, u32 objects in view, u32 triangles, u32 0, then per batch:
/// u8 role, 3 pad bytes, u32 0xRRGGBB (the object's own colour), f32 opacity, u32 vertex count,
/// u32 index count, f32 positions[3 * vertex count], u32 indices[index count].
/// </summary>
public static class SceneBuilder
{
    sealed class Batch
    {
        public SceneRole Role;
        public int Color;
        public float Opacity = 1;
        public List<float> Pos = new();
        public List<int> Idx = new();
    }

    public static byte[] Build(NwdDocument doc, ClashResult res, SceneOptions opt, out SceneStats statsOut)
    {
        var stats = statsOut = new SceneStats();
        var fr = doc.Fragments ?? throw new InvalidOperationException("No geometry in this file.");
        var geo = doc.Geometry ?? throw new InvalidOperationException("No geometry in this file.");
        var tree = doc.Tree;
        double ox = res.Point[0], oy = res.Point[1], oz = res.Point[2];
        var batches = new Dictionary<(SceneRole, int), Batch>();
        var used = new HashSet<int>();

        foreach (var (item, role) in new[] { (res.Item1, SceneRole.Item1), (res.Item2, SceneRole.Item2) })
        {
            foreach (var f in ItemFragments(doc, item))
            {
                if (!used.Add(f)) continue;
                stats.ItemFragments++;
                Add(f, role, fr.Color[f], 1 - Math.Clamp(fr.Transparency[f], 0, 0.9f));
            }
        }

        if (opt.ContextMargin > 0)
        {
            double u = opt.UnitsPerMetre, m = opt.ContextMargin * u;
            double x0 = Math.Min(res.BoxMin[0], ox) - m, y0 = Math.Min(res.BoxMin[1], oy) - m, z0 = Math.Min(res.BoxMin[2], oz) - m;
            double x1 = Math.Max(res.BoxMax[0], ox) + m, y1 = Math.Max(res.BoxMax[1], oy) + m, z1 = Math.Max(res.BoxMax[2], oz) + m;
            var near = new List<(double d, int f)>();
            var box = fr.Box;
            for (int f = 0; f < fr.Count; f++)
            {
                int b = 6 * f;
                if (box[b] > x1 || box[b + 3] < x0 || box[b + 1] > y1 || box[b + 4] < y0 || box[b + 2] > z1 || box[b + 5] < z0) continue;
                if (used.Contains(f)) continue;
                double cx = Math.Clamp(ox, box[b], box[b + 3]) - ox, cy = Math.Clamp(oy, box[b + 1], box[b + 4]) - oy, cz = Math.Clamp(oz, box[b + 2], box[b + 5]) - oz;
                near.Add((cx * cx + cy * cy + cz * cz, f));
            }
            near.Sort((a, b) => a.d.CompareTo(b.d));
            int budget = opt.MaxContextTriangles;
            stats.InView = stats.ItemFragments;
            foreach (var (_, f) in near)
            {
                // skip huge objects (site, terrain) whose box is much larger than the view
                int b = 6 * f;
                double span = Math.Max(box[b + 3] - box[b], Math.Max(box[b + 4] - box[b + 1], box[b + 5] - box[b + 2]));
                if (span > 40 * Math.Max(m, u) + 200 * u) continue;
                // lines are not drawn (Add counts them); the rest are counted either way, so the view can say
                // when the budget left some out
                bool shape = fr.Primitive[f] == 4;
                if (shape) stats.InView++;
                if (budget <= 0) continue;
                if (shape) stats.ContextFragments++;
                budget -= Add(f, SceneRole.Context, fr.Color[f], 1 - Math.Clamp(fr.Transparency[f], 0, 0.9f));
            }
        }
        return Write(batches.Values.Select(b => (b.Role, b.Color, b.Opacity, b.Pos, b.Idx)), [ox, oy, oz], stats);

        int Add(int f, SceneRole role, int color, float opacity)
        {
            if (fr.Primitive[f] != 4) { stats.SkippedLines++; return 0; }
            var key = (role, color ^ ((int)(opacity * 10) << 24));
            if (!batches.TryGetValue(key, out var bt))
                batches[key] = bt = new Batch { Role = role, Color = color, Opacity = opacity };
            var xf = fr.Xform[f];
            int baseV = bt.Pos.Count / 3;
            var mesh = geo.CachedMesh(fr.Geometry[f]);
            if (mesh == null)
            {
                if (role == SceneRole.Context) return 0;
                stats.BoxFallbacks++;
                var lb = fr.LocalBox.AsSpan(6 * f, 6);
                for (int c = 0; c < 8; c++)
                {
                    xf.Apply((c & 1) != 0 ? lb[3] : lb[0], (c & 2) != 0 ? lb[4] : lb[1], (c & 4) != 0 ? lb[5] : lb[2], out var x, out var y, out var z);
                    bt.Pos.Add((float)(x - ox)); bt.Pos.Add((float)(y - oy)); bt.Pos.Add((float)(z - oz));
                }
                foreach (var i in BoxIndices) bt.Idx.Add(baseV + i);
                stats.Triangles += 12;
                return 12;
            }
            var p = mesh.Positions;
            for (int v = 0; v + 2 < p.Length; v += 3)
            {
                xf.Apply(p[v], p[v + 1], p[v + 2], out var x, out var y, out var z);
                bt.Pos.Add((float)(x - ox)); bt.Pos.Add((float)(y - oy)); bt.Pos.Add((float)(z - oz));
            }
            foreach (var i in mesh.Indices) bt.Idx.Add(baseV + i);
            int tris = mesh.Indices.Length / 3;
            stats.Triangles += tris;
            return tris;
        }
    }

    static readonly int[] BoxIndices =
    [
        0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4,
        2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5,
    ];

    /// <summary>Fragments of the clashing object: everything under the selected object, plus the clashing geometry.</summary>
    public static List<int> ItemFragments(NwdDocument doc, ClashItemRef item)
    {
        var fr = doc.Fragments!;
        var tree = doc.Tree;
        var seen = new HashSet<int>();
        var list = new List<int>();
        foreach (var top in new[] { item.Comp, item.Leaf })
        {
            if (top < 0 || top >= tree.Count) continue;
            int end = tree.SubtreeEnd(top);
            for (int n = top; n < end; n++)
                foreach (var f in fr.OfNode(n)) if (seen.Add(f)) list.Add(f);
        }
        return list;
    }

    public static byte[] Write(IEnumerable<(SceneRole Role, int Color, float Opacity, List<float> Pos, List<int> Idx)> batches, double[] origin, SceneStats stats)
    {
        var list = batches.Where(b => b.Idx.Count > 0).OrderBy(b => b.Role == SceneRole.Context ? 0 : 1).ToList();
        long size = 56;
        foreach (var b in list) size += 20 + 4L * b.Pos.Count + 4L * b.Idx.Count;
        var o = new byte[size];
        var s = o.AsSpan();
        "NWS2"u8.CopyTo(s);
        BinaryPrimitives.WriteUInt32LittleEndian(s[4..], (uint)list.Count);
        BinaryPrimitives.WriteDoubleLittleEndian(s[8..], origin[0]);
        BinaryPrimitives.WriteDoubleLittleEndian(s[16..], origin[1]);
        BinaryPrimitives.WriteDoubleLittleEndian(s[24..], origin[2]);
        BinaryPrimitives.WriteDoubleLittleEndian(s[32..], stats.Focus);
        BinaryPrimitives.WriteInt32LittleEndian(s[40..], stats.ItemFragments + stats.ContextFragments);
        BinaryPrimitives.WriteInt32LittleEndian(s[44..], stats.InView);
        BinaryPrimitives.WriteInt32LittleEndian(s[48..], stats.Triangles);
        int p = 56;
        foreach (var b in list)
        {
            o[p] = (byte)b.Role;
            BinaryPrimitives.WriteInt32LittleEndian(s[(p + 4)..], b.Color);
            BinaryPrimitives.WriteSingleLittleEndian(s[(p + 8)..], b.Opacity);
            BinaryPrimitives.WriteInt32LittleEndian(s[(p + 12)..], b.Pos.Count / 3);
            BinaryPrimitives.WriteInt32LittleEndian(s[(p + 16)..], b.Idx.Count);
            p += 20;
            foreach (var v in b.Pos) { BinaryPrimitives.WriteSingleLittleEndian(s[p..], v); p += 4; }
            foreach (var v in b.Idx) { BinaryPrimitives.WriteInt32LittleEndian(s[p..], v); p += 4; }
        }
        return o;
    }
}
