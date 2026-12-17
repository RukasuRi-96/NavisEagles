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
    public static byte[] Build(NwdDocument doc, ViewRequest v, ReadOnlySpan<byte> have, CancellationToken cancel, out SceneStats stats)
    {
        var st = stats = new SceneStats();
        var fr = doc.Fragments ?? throw new InvalidOperationException("No geometry in this file.");
        var geo = doc.Geometry ?? throw new InvalidOperationException("No geometry in this file.");
        var pk = ViewSceneBuilder.Pick(doc, v, st, cancel);
        var picked = pk.List;
        if (v.Skip is { Length: > 0 } skip)
        {
            // what the view already draws stays out of the answer: it asks for every object a page at a time
            picked = picked.Where(x => (x.F >> 3) >= skip.Length || (skip[x.F >> 3] & (1 << (x.F & 7))) == 0).ToList();
            st.Drawn = pk.List.Count - picked.Count;
        }
        var uses = Uses(doc);
        byte[] haveBits = have.ToArray();
        bool Has(int g) => (g >> 3) < haveBits.Length && (haveBits[g >> 3] & (1 << (g & 7))) != 0;

        var objects = new List<int>();            // fragments, in order
        var send = new List<int>();               // shapes to send, in order
        var sending = new HashSet<int>();
        var meshes = new Dictionary<int, Mesh>();
        int budget = Math.Max(10_000, v.Budget);
        const int Block = 1024;
        for (int start = 0; start < picked.Count && budget > 0; start += Block)
        {
            cancel.ThrowIfCancellationRequested();
            int end = Math.Min(picked.Count, start + Block);
            // decode the shapes of this block that are needed, in file order so each compressed chunk is read once
            var need = new SortedSet<int>();
            for (int i = start; i < end; i++)
            {
                int g = fr.Geometry[picked[i].F];
                if (!geo.Known(g) || !Has(g) && !sending.Contains(g)) need.Add(g);
            }
            var list = need.ToArray();
            var got = new Mesh?[list.Length];
            Parallel.For(0, list.Length, new ParallelOptions { CancellationToken = cancel }, k => got[k] = geo.CachedMesh(list[k]));
            for (int k = 0; k < list.Length; k++) if (got[k] != null) meshes[list[k]] = got[k]!;

            for (int i = start; i < end && budget > 0; i++)
            {
                int f = picked[i].F, g = fr.Geometry[f];
                int tris = geo.Triangles(g);
                if (tris == 0) { st.BoxFallbacks++; continue; }
                if (!Has(g) && sending.Add(g))
                {
                    if (!meshes.TryGetValue(g, out var m)) m = geo.CachedMesh(g);
                    if (m == null) { sending.Remove(g); st.BoxFallbacks++; continue; }
                    meshes[g] = m;
                    send.Add(g);
                }
                objects.Add(f);
                budget -= tris;
                st.Triangles += tris;
                if (pk.Highlight.ContainsKey(f)) st.ItemFragments++; else st.ContextFragments++;
            }
        }
        cancel.ThrowIfCancellationRequested();

        // size of the answer
        long size = HeaderSize + (long)ObjectSize * objects.Count;
        foreach (var g in send)
        {
            var m = meshes[g];
            bool wide = m.Positions.Length / 3 > 65536;
            size += 16 + 4L * m.Positions.Length + Pad4((wide ? 4L : 2L) * m.Indices.Length);
        }
        var o = new byte[size];
        var s = o.AsSpan();
        "NWS3"u8.CopyTo(s);
        BinaryPrimitives.WriteUInt32LittleEndian(s[4..], (uint)objects.Count);
        BinaryPrimitives.WriteDoubleLittleEndian(s[8..], pk.ViewOrigin[0]);
        BinaryPrimitives.WriteDoubleLittleEndian(s[16..], pk.ViewOrigin[1]);
        BinaryPrimitives.WriteDoubleLittleEndian(s[24..], pk.ViewOrigin[2]);
        BinaryPrimitives.WriteDoubleLittleEndian(s[32..], st.Focus);
        BinaryPrimitives.WriteInt32LittleEndian(s[40..], st.ItemFragments + st.ContextFragments);
        BinaryPrimitives.WriteInt32LittleEndian(s[44..], st.InView);
        BinaryPrimitives.WriteInt32LittleEndian(s[48..], st.Triangles);
        BinaryPrimitives.WriteUInt32LittleEndian(s[52..], (uint)send.Count);
        BinaryPrimitives.WriteInt32LittleEndian(s[56..], st.Drawn);
        BinaryPrimitives.WriteUInt32LittleEndian(s[60..], Stamp(doc));

        double scale = 1 / pk.FrameScale;
        var org = pk.Origin;
        int p = HeaderSize;
        foreach (int f in objects)
        {
            int g = fr.Geometry[f];
            var role = pk.Highlight.GetValueOrDefault(f, SceneRole.Context);
            // 2: see-through, 4: selected, 8: its shape is used by many objects (worth drawing as copies of one shape)
            byte flags = pk.Flags != null && role == SceneRole.Context ? (byte)(pk.Flags[f] & 6) : (byte)0;
            if ((uint)g < (uint)uses.Length && uses[g] >= SharedUses) flags |= 8;
            BinaryPrimitives.WriteUInt32LittleEndian(s[p..], (uint)f);
            BinaryPrimitives.WriteUInt32LittleEndian(s[(p + 4)..], (uint)g);
            s[p + 8] = (byte)role;
            s[p + 9] = flags;
            s[p + 10] = (byte)Math.Round(255 * (1 - Math.Clamp(fr.Transparency[f], 0, 0.9f)));
            BinaryPrimitives.WriteUInt32LittleEndian(s[(p + 12)..], (uint)fr.Color[f] & 0xffffff);
            // world = M (q + c) + T, with q the centred shape: the translation is M c + T, relative to the origin
            var xf = fr.Xform[f];
            var m = xf.M;
            var (cx, cy, cz) = geo.Centre(g);
            int q = p + 16;
            for (int row = 0; row < 3; row++)
            {
                double t = m[row] * cx + m[3 + row] * cy + m[6 + row] * cz + xf.T[row] - org[row];
                BinaryPrimitives.WriteSingleLittleEndian(s[q..], (float)(m[row] * scale));
                BinaryPrimitives.WriteSingleLittleEndian(s[(q + 4)..], (float)(m[3 + row] * scale));
                BinaryPrimitives.WriteSingleLittleEndian(s[(q + 8)..], (float)(m[6 + row] * scale));
                BinaryPrimitives.WriteSingleLittleEndian(s[(q + 12)..], (float)(t * scale));
                q += 16;
            }
            p += ObjectSize;
        }
        foreach (int g in send)
        {
            var m = meshes[g];
            int vc = m.Positions.Length / 3;
            bool wide = vc > 65536;
            BinaryPrimitives.WriteUInt32LittleEndian(s[p..], (uint)g);
            BinaryPrimitives.WriteUInt32LittleEndian(s[(p + 4)..], (uint)vc);
            BinaryPrimitives.WriteUInt32LittleEndian(s[(p + 8)..], (uint)m.Indices.Length);
            BinaryPrimitives.WriteUInt32LittleEndian(s[(p + 12)..], wide ? 1u : 0u);
            p += 16;
            var (cx, cy, cz) = geo.Centre(g);
            var pos = m.Positions;
            for (int k = 0; k + 2 < pos.Length; k += 3)
            {
                BinaryPrimitives.WriteSingleLittleEndian(s[p..], (float)((double)pos[k] - cx));
                BinaryPrimitives.WriteSingleLittleEndian(s[(p + 4)..], (float)((double)pos[k + 1] - cy));
                BinaryPrimitives.WriteSingleLittleEndian(s[(p + 8)..], (float)((double)pos[k + 2] - cz));
                p += 12;
            }
            var idx = m.Indices;
            if (wide)
                foreach (var i in idx) { BinaryPrimitives.WriteUInt32LittleEndian(s[p..], (uint)i); p += 4; }
            else
            {
                foreach (var i in idx) { BinaryPrimitives.WriteUInt16LittleEndian(s[p..], (ushort)i); p += 2; }
                p = (int)Pad4(p);
            }
        }
        return o;
    }

    static long Pad4(long n) => (n + 3) & ~3L;
}
