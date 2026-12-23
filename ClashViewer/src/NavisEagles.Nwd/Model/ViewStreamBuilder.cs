using System.Buffers.Binary;

namespace NavisEagles.Nwd.Model;

/// <summary>
/// Like <see cref="ViewSceneBuilder"/>, but for a 3D view that keeps the shapes it was sent: the answer lists every
/// object to draw (which shape, where, in what colour) and carries only the shapes the view does not have yet.
/// Objects that share a shape (a repeated fitting, bolt or louvre) share one copy, and moving the camera mostly
/// sends a short list instead of the whole model again.
///
/// Binary layout ("NWS3", little-endian):
/// <list type="bullet">
/// <item>Header, 64 bytes: "NWS3", u32 object count, f64 origin xyz, f64 focus distance (or -1), i32 objects shown,
/// i32 objects in view, i32 triangles, u32 shape count, i32 objects in view that the view already draws (see
/// <see cref="ViewRequest.Skip"/>), u32 file stamp (different for each file opened, so a view can tell its shapes
/// came from another file).</item>
/// <item>Per object, 64 bytes, largest on screen first: u32 fragment, u32 shape, u8 role (0 model, 1 item 1,
/// 2 item 2), u8 flags (2: see-through, 4: selected, 8: a shape used by many objects), u8 opacity (0 to 255), u8 0,
/// u32 0xRRGGBB, then f32 × 12: the 3 × 4 matrix (row by row) that places the shape relative to the origin.</item>
/// <item>Per shape not in the view's list: u32 shape, u32 vertex count, u32 index count, u32 flags (1: 32-bit
/// indices), f32 positions (3 per vertex, centred on the middle of the shape's box), the indices (16 or 32 bits),
/// then padding to 4 bytes.</item>
/// </list>
/// </summary>
/// <summary>One file of a view drawn from several (see <see cref="ViewStreamBuilder.Build(IReadOnlyList{StreamSource}, ReadOnlySpan{byte}, CancellationToken, out SceneStats)"/>).</summary>
public sealed record StreamSource(NwdDocument Doc, ViewRequest View, int FragBase, int ShapeBase);

public static class ViewStreamBuilder
{
    const int HeaderSize = 64, ObjectSize = 64;
    static readonly System.Runtime.CompilerServices.ConditionalWeakTable<NwdDocument, object> stamps = new();
    static int nextStamp = Environment.TickCount & 0xffff;

    /// <summary>A shape used by at least this many objects is marked as shared (flag 8).</summary>
    public const int SharedUses = 8;
    static readonly System.Runtime.CompilerServices.ConditionalWeakTable<NwdDocument, int[]> useCounts = new();

    /// <summary>Per shape: how many objects of the file use it.</summary>
    static int[] Uses(NwdDocument doc) => useCounts.GetValue(doc, d =>
    {
        var fr = d.Fragments!;
        var n = new int[Math.Max(0, d.Geometry!.Count)];
        for (int f = 0; f < fr.Count; f++)
            if (fr.Primitive[f] == 4 && (uint)fr.Geometry[f] < (uint)n.Length) n[fr.Geometry[f]]++;
        return n;
    });

    /// <summary>A number that differs for each file opened while the program runs.</summary>
    public static uint Stamp(NwdDocument doc) => (uint)(int)stamps.GetValue(doc, _ => Interlocked.Increment(ref nextStamp));

    /// <param name="have">Bit i set: the view already holds shape i.</param>
    public static byte[] Build(NwdDocument doc, ViewRequest v, ReadOnlySpan<byte> have, CancellationToken cancel, out SceneStats stats) =>
        Build([new StreamSource(doc, v, 0, 0)], have, cancel, out stats);

    /// <summary>
    /// What the camera sees in several files drawn together (an NWC or NWD appended to the one open): each source's
    /// objects and shapes are numbered from its FragBase and ShapeBase, and its view request is in the first file's
    /// coordinates (with <see cref="ViewRequest.FrameScale"/> and <see cref="ViewRequest.FrameOffset"/> to reach its own).
    /// The objects of all of them are taken largest on screen first, under one budget.
    /// </summary>
    /// <param name="have">Bit i set: the view already holds shape i (numbered across the sources).</param>
    public static byte[] Build(IReadOnlyList<StreamSource> sources, ReadOnlySpan<byte> have, CancellationToken cancel, out SceneStats stats)
    {
        var st = stats = new SceneStats();
        int ns = sources.Count;
        var pks = new ViewSceneBuilder.Picked[ns];
        var frs = new Fragments[ns];
        var geos = new GeometryStore[ns];
        var uses = new int[ns][];
        var picked = new List<(double Size, int S, int F)>();
        double focus = double.MaxValue;
        byte[]? skip = sources[0].View.Skip is { Length: > 0 } sk ? sk : null;
        for (int s = 0; s < ns; s++)
        {
            var src = sources[s];
            frs[s] = src.Doc.Fragments ?? throw new InvalidOperationException("No geometry in this file.");
            geos[s] = src.Doc.Geometry ?? throw new InvalidOperationException("No geometry in this file.");
            uses[s] = Uses(src.Doc);
            var sst = new SceneStats();
            var pk = pks[s] = ViewSceneBuilder.Pick(src.Doc, src.View, sst, cancel);
            st.InView += sst.InView;
            if (sst.Focus > 0) focus = Math.Min(focus, sst.Focus);
            foreach (var x in pk.List)
            {
                int gf = src.FragBase + x.F;
                // what the view already draws stays out of the answer: it asks for every object a page at a time
                if (skip != null && (gf >> 3) < skip.Length && (skip[gf >> 3] & (1 << (gf & 7))) != 0) { st.Drawn++; continue; }
                picked.Add((x.Size, s, x.F));
            }
        }
        // one file: already in order; several: merge them, largest on screen first
        if (ns > 1) picked.Sort((a, b) => b.Size.CompareTo(a.Size));
        st.Focus = focus == double.MaxValue ? -1 : focus;

        byte[] haveBits = have.ToArray();
        bool Has(int g) => (g >> 3) < haveBits.Length && (haveBits[g >> 3] & (1 << (g & 7))) != 0;

        var objects = new List<(int S, int F)>();     // in order
        var send = new List<(int S, int G)>();        // shapes to send, in order
        var sending = new HashSet<int>();             // by number across the sources
        var meshes = new Dictionary<int, Mesh>();
        int budget = Math.Max(10_000, sources[0].View.Budget);
        const int Block = 1024;
        for (int start = 0; start < picked.Count && budget > 0; start += Block)
        {
            cancel.ThrowIfCancellationRequested();
            int end = Math.Min(picked.Count, start + Block);
            // decode the shapes of this block that are needed, in file order so each compressed chunk is read once
            var need = new SortedSet<(int S, int G)>();
            for (int i = start; i < end; i++)
            {
                var (_, s, f) = picked[i];
                int g = frs[s].Geometry[f], gg = sources[s].ShapeBase + g;
                if (!geos[s].Known(g) || !Has(gg) && !sending.Contains(gg)) need.Add((s, g));
            }
            var list = need.ToArray();
            var got = new Mesh?[list.Length];
            Parallel.For(0, list.Length, new ParallelOptions { CancellationToken = cancel }, k => got[k] = geos[list[k].S].CachedMesh(list[k].G));
            for (int k = 0; k < list.Length; k++) if (got[k] != null) meshes[sources[list[k].S].ShapeBase + list[k].G] = got[k]!;

            for (int i = start; i < end && budget > 0; i++)
            {
                var (_, s, f) = picked[i];
                var geo = geos[s];
                int g = frs[s].Geometry[f], gg = sources[s].ShapeBase + g;
                int tris = geo.Triangles(g);
                if (tris == 0) { st.BoxFallbacks++; continue; }
                if (!Has(gg) && sending.Add(gg))
                {
                    if (!meshes.TryGetValue(gg, out var m)) m = geo.CachedMesh(g);
                    if (m == null) { sending.Remove(gg); st.BoxFallbacks++; continue; }
                    meshes[gg] = m;
                    send.Add((s, g));
                }
                objects.Add((s, f));
                budget -= tris;
                st.Triangles += tris;
                if (pks[s].Highlight.ContainsKey(f)) st.ItemFragments++; else st.ContextFragments++;
            }
        }
        cancel.ThrowIfCancellationRequested();

        // size of the answer
        long size = HeaderSize + (long)ObjectSize * objects.Count;
        foreach (var (s, g) in send)
        {
            var m = meshes[sources[s].ShapeBase + g];
            bool wide = m.Positions.Length / 3 > 65536;
            size += 16 + 4L * m.Positions.Length + Pad4((wide ? 4L : 2L) * m.Indices.Length);
        }
        var o = new byte[size];
        var sp = o.AsSpan();
        var viewOrigin = pks[0].ViewOrigin;
        "NWS3"u8.CopyTo(sp);
        BinaryPrimitives.WriteUInt32LittleEndian(sp[4..], (uint)objects.Count);
        BinaryPrimitives.WriteDoubleLittleEndian(sp[8..], viewOrigin[0]);
        BinaryPrimitives.WriteDoubleLittleEndian(sp[16..], viewOrigin[1]);
        BinaryPrimitives.WriteDoubleLittleEndian(sp[24..], viewOrigin[2]);
        BinaryPrimitives.WriteDoubleLittleEndian(sp[32..], st.Focus);
        BinaryPrimitives.WriteInt32LittleEndian(sp[40..], st.ItemFragments + st.ContextFragments);
        BinaryPrimitives.WriteInt32LittleEndian(sp[44..], st.InView);
        BinaryPrimitives.WriteInt32LittleEndian(sp[48..], st.Triangles);
        BinaryPrimitives.WriteUInt32LittleEndian(sp[52..], (uint)send.Count);
        BinaryPrimitives.WriteInt32LittleEndian(sp[56..], st.Drawn);
        // the open file's stamp: files appended to it number their shapes past its own, never reusing a number
        BinaryPrimitives.WriteUInt32LittleEndian(sp[60..], Stamp(sources[0].Doc));

        int p = HeaderSize;
        foreach (var (s, f) in objects)
        {
            var pk = pks[s];
            var fr = frs[s];
            var geo = geos[s];
            double scale = 1 / pk.FrameScale;
            var org = pk.Origin;
            int g = fr.Geometry[f];
            var role = pk.Highlight.GetValueOrDefault(f, SceneRole.Context);
            // 2: see-through, 4: selected, 8: its shape is used by many objects (worth drawing as copies of one shape)
            byte flags = pk.Flags != null && role == SceneRole.Context ? (byte)(pk.Flags[f] & 6) : (byte)0;
            if ((uint)g < (uint)uses[s].Length && uses[s][g] >= SharedUses) flags |= 8;
            BinaryPrimitives.WriteUInt32LittleEndian(sp[p..], (uint)(sources[s].FragBase + f));
            BinaryPrimitives.WriteUInt32LittleEndian(sp[(p + 4)..], (uint)(sources[s].ShapeBase + g));
            sp[p + 8] = (byte)role;
            sp[p + 9] = flags;
            sp[p + 10] = (byte)Math.Round(255 * (1 - Math.Clamp(fr.Transparency[f], 0, 0.9f)));
            BinaryPrimitives.WriteUInt32LittleEndian(sp[(p + 12)..], (uint)fr.Color[f] & 0xffffff);
            // world = M (q + c) + T, with q the centred shape: the translation is M c + T, relative to the origin
            var xf = fr.Xform[f];
            var m = xf.M;
            var (cx, cy, cz) = geo.Centre(g);
            int q = p + 16;
            for (int row = 0; row < 3; row++)
            {
                double t = m[row] * cx + m[3 + row] * cy + m[6 + row] * cz + xf.T[row] - org[row];
                BinaryPrimitives.WriteSingleLittleEndian(sp[q..], (float)(m[row] * scale));
                BinaryPrimitives.WriteSingleLittleEndian(sp[(q + 4)..], (float)(m[3 + row] * scale));
                BinaryPrimitives.WriteSingleLittleEndian(sp[(q + 8)..], (float)(m[6 + row] * scale));
                BinaryPrimitives.WriteSingleLittleEndian(sp[(q + 12)..], (float)(t * scale));
                q += 16;
            }
            p += ObjectSize;
        }
        foreach (var (s, g) in send)
        {
            var geo = geos[s];
            var m = meshes[sources[s].ShapeBase + g];
            int vc = m.Positions.Length / 3;
            bool wide = vc > 65536;
            BinaryPrimitives.WriteUInt32LittleEndian(sp[p..], (uint)(sources[s].ShapeBase + g));
            BinaryPrimitives.WriteUInt32LittleEndian(sp[(p + 4)..], (uint)vc);
            BinaryPrimitives.WriteUInt32LittleEndian(sp[(p + 8)..], (uint)m.Indices.Length);
            BinaryPrimitives.WriteUInt32LittleEndian(sp[(p + 12)..], wide ? 1u : 0u);
            p += 16;
            var (cx, cy, cz) = geo.Centre(g);
            var pos = m.Positions;
            for (int k = 0; k + 2 < pos.Length; k += 3)
            {
                BinaryPrimitives.WriteSingleLittleEndian(sp[p..], (float)((double)pos[k] - cx));
                BinaryPrimitives.WriteSingleLittleEndian(sp[(p + 4)..], (float)((double)pos[k + 1] - cy));
                BinaryPrimitives.WriteSingleLittleEndian(sp[(p + 8)..], (float)((double)pos[k + 2] - cz));
                p += 12;
            }
            var idx = m.Indices;
            if (wide)
                foreach (var i in idx) { BinaryPrimitives.WriteUInt32LittleEndian(sp[p..], (uint)i); p += 4; }
            else
            {
                foreach (var i in idx) { BinaryPrimitives.WriteUInt16LittleEndian(sp[p..], (ushort)i); p += 2; }
                p = (int)Pad4(p);
            }
        }
        return o;
    }

    static long Pad4(long n) => (n + 3) & ~3L;
}
