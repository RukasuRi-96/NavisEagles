using System.Buffers.Binary;
using NavisEagles.Nwd.Container;

namespace NavisEagles.Nwd.Model;

/// <summary>A decoded triangle mesh in the fragment's local coordinates.</summary>
public sealed class Mesh
{
    public required float[] Positions;   // xyz per vertex
    public required int[] Indices;       // 3 per triangle, into Positions / 3
}

/// <summary>
/// Geometry blobs (LcOpNwdGeometry): a chunked section whose index lists every blob's size.
/// Blobs are decoded on demand.
/// </summary>
public sealed class GeometryStore
{
    readonly Section section;
    readonly long[] offsets;
    readonly int[] sizes;

    public GeometryStore(Section s, uint[] blobSizes)
    {
        section = s;
        sizes = new int[blobSizes.Length];
        offsets = new long[blobSizes.Length];
        long o = 0;
        for (int i = 0; i < blobSizes.Length; i++) { offsets[i] = o; sizes[i] = (int)blobSizes[i]; o += blobSizes[i]; }
        triangles = new int[blobSizes.Length];
        Array.Fill(triangles, -1);
        centres = new float[3 * blobSizes.Length];
    }

    // What is known about each blob once decoded, kept after its mesh leaves the cache: the triangle
    // count (-1 not decoded yet, 0 no mesh) and the middle of its box, which the 3D view's copy is centred on.
    readonly int[] triangles;
    readonly float[] centres;

    /// <summary>Triangles of blob i (0 when it is no mesh), decoding it if it has not been decoded yet.</summary>
    public int Triangles(int i)
    {
        if ((uint)i >= (uint)sizes.Length) return 0;
        int n = Volatile.Read(ref triangles[i]);
        if (n >= 0) return n;
        CachedMesh(i);
        return Math.Max(0, triangles[i]);
    }

    /// <summary>Whether blob i has been decoded (its triangle count and middle are known).</summary>
    public bool Known(int i) => (uint)i < (uint)sizes.Length && Volatile.Read(ref triangles[i]) >= 0;

    /// <summary>The middle of blob i's box (in its own coordinates), once it has been decoded.</summary>
    public (float X, float Y, float Z) Centre(int i) => (centres[3 * i], centres[3 * i + 1], centres[3 * i + 2]);

    void Learn(int i, Mesh? m)
    {
        if (m != null && m.Positions.Length >= 3)
        {
            var p = m.Positions;
            float x0 = p[0], y0 = p[1], z0 = p[2], x1 = x0, y1 = y0, z1 = z0;
            for (int k = 3; k + 2 < p.Length; k += 3)
            {
                float x = p[k], y = p[k + 1], z = p[k + 2];
                if (x < x0) x0 = x; else if (x > x1) x1 = x;
                if (y < y0) y0 = y; else if (y > y1) y1 = y;
                if (z < z0) z0 = z; else if (z > z1) z1 = z;
            }
            // rounded to a float, so the same blob always gets the same middle
            centres[3 * i] = (float)((x0 + (double)x1) / 2);
            centres[3 * i + 1] = (float)((y0 + (double)y1) / 2);
            centres[3 * i + 2] = (float)((z0 + (double)z1) / 2);
        }
        Volatile.Write(ref triangles[i], m == null ? 0 : m.Indices.Length / 3);
    }

    public int Count => sizes.Length;

    public byte[] Blob(int i) => section.ReadBlock(offsets[i], sizes[i]);

    /// <summary>Decode blob i as a triangle mesh; null for lines, points or data this reader does not understand.</summary>
    public Mesh? Mesh(int i)
    {
        if ((uint)i >= (uint)sizes.Length) return null;
        try { return MeshDecoder.Decode(Blob(i)); }
        catch (Exception e) when (e is InvalidDataException or IndexOutOfRangeException or ArgumentOutOfRangeException) { return null; }
    }

    // Recently used meshes, so moving the camera does not decode the same geometry again.
    readonly Dictionary<int, (Mesh? Mesh, long Used)> cache = new();
    readonly object cacheGate = new();
    long cacheBytes, clock;
    // the 3D view keeps its own copy of what it was sent, so this only needs to cover one view's worth of new shapes
    const long CacheLimit = 256L << 20;
    static readonly Mesh NoMesh = new() { Positions = [], Indices = [] };

    /// <summary>Like <see cref="Mesh"/>, keeping recently used meshes in memory. Safe to call from several threads.</summary>
    public Mesh? CachedMesh(int i)
    {
        lock (cacheGate)
        {
            if (cache.TryGetValue(i, out var hit))
            {
                cache[i] = (hit.Mesh, ++clock);
                return ReferenceEquals(hit.Mesh, NoMesh) ? null : hit.Mesh;
            }
        }
        var m = Mesh(i) ?? NoMesh;
        Learn(i, ReferenceEquals(m, NoMesh) ? null : m);
        lock (cacheGate)
        {
            if (cache.TryAdd(i, (m, ++clock)))
            {
                cacheBytes += 64 + 4L * (m.Positions.Length + m.Indices.Length);
                if (cacheBytes > CacheLimit) Trim();
            }
        }
        return ReferenceEquals(m, NoMesh) ? null : m;
    }

    /// <summary>Triangle count of blob i if it has been decoded, else -1.</summary>
    public int KnownTriangles(int i)
    {
        lock (cacheGate) return cache.TryGetValue(i, out var hit) ? hit.Mesh!.Indices.Length / 3 : -1;
    }

    void Trim()
    {
        // drop the least recently used meshes until the cache is at 70 % of its limit
        foreach (var (key, value) in cache.OrderBy(kv => kv.Value.Used).ToList())
        {
            if (cacheBytes <= CacheLimit * 7 / 10) break;
            cache.Remove(key);
            cacheBytes -= 64 + 4L * (value.Mesh!.Positions.Length + value.Mesh.Indices.Length);
        }
    }
}

/// <summary>
/// Decoder for mesh blobs. Layout: u32 100, u32 kind (0x5e mesh, 0x5f lines), u32 id, u32 class 0x3c,
/// u32 wedge count, u32 float count, the positions, a wedge-to-position stream (absent when
/// every position is one wedge), the normals, then (0, n, b, n) and the faces: triangles (b = 3), or
/// polygons whose corner counts take b bits each (models exported from Revit as NWC); then the corner
/// count and the corner stream (none when the count is 0: the faces then use the wedges in order). Both streams use a compact back-reference code (see <see cref="DecodeRefs"/>).
/// </summary>
public static class MeshDecoder
{
    public static Mesh? Decode(byte[] b)
    {
        if (b.Length < 24) return null;
        if (U32(b, 0) != 100) throw new InvalidDataException("not a geometry blob");
        uint kind = U32(b, 4);
        if (kind != 0x5e) return null;
        if (U32(b, 12) != 0x3c) throw new InvalidDataException("unknown mesh class");
        int nw = (int)U32(b, 16), nf = (int)U32(b, 20);
        int p = 24;
        int npos = nf / 3;
        if (nf < 0 || p + 4L * nf > b.Length) throw new InvalidDataException("bad position count");
        var pos = new float[nf];
        for (int i = 0; i < nf; i++) pos[i] = BinaryPrimitives.ReadSingleLittleEndian(b.AsSpan(p + 4 * i));
        p += 4 * nf;
        int[] wmap;
        if (nw != npos)
        {
            wmap = DecodeRefs(b, ref p, nw, npos);
            p = (p + 3) & ~3;
        }
        else
        {
            wmap = new int[nw];
            for (int i = 0; i < nw; i++) wmap[i] = i;
        }
        p += 4;
        // skip the normals: find the face header (0, n, b, n) for n faces with b bits each, then the face data
        // ((n * b + 31) / 32 words), the corner count and the corner stream. With b = 3 the faces are
        // triangles (models published from Autodesk Docs); otherwise each face's b bits are its number of
        // corners, packed from the high bit of each word (polygons, in models exported from Revit as NWC).
        // A corner count of 0 means each face uses the next corners in order, one per wedge.
        int q = p - 4;
        int[]? sizes = null;
        int faces = 0, total = 0;
        bool sequential = false;
        long limit = p + 64 + 8L * nw;
        while (true)
        {
            q += 4;
            if (q > limit || q + 8 > b.Length) throw new InvalidDataException("no triangle header");
            uint bits = U32(b, q);
            // the word before n is 0 for polygon faces; the triangle header of Docs models need not have it
            if (bits is < 3 or > 24 || q - 8 < p || bits != 3 && U32(b, q - 8) != 0) continue;
            uint n1 = U32(b, q - 4), n2 = U32(b, q + 4);
            if (n1 != n2 || n1 == 0 || n1 > 50_000_000) continue;
            int data = q + 8;
            long rr = data + 4L * ((n1 * bits + 31) / 32);
            if (rr + 4 > b.Length) continue;
            uint c = U32(b, (int)rr);
            if (bits == 3 && (c == 3 * n1 || c == 0 && 3 * n1 == nw))
            {
                faces = (int)n1; total = 3 * faces; sizes = null;
            }
            else
            {
                var sz = FaceSizes(b, data, (int)n1, (int)bits);
                long sum = 0;
                foreach (var v in sz) { if (v < 3) { sum = -1; break; } sum += v; }
                if (sum <= 0 || !(c == sum || c == 0 && sum == nw)) continue;
                faces = (int)n1; total = (int)sum; sizes = sz;
            }
            sequential = c == 0;
            p = (int)rr + 4;
            break;
        }
        int[] idx;
        if (sequential)
        {
            idx = new int[total];
            for (int i = 0; i < idx.Length; i++) idx[i] = i;
        }
        else idx = DecodeRefs(b, ref p, total, nw);
        int[] corners;
        // a wedge can name a position past the stored ones (seen in a few NWC meshes): such faces are dropped
        bool bad = false;
        foreach (int w in wmap) if (w >= npos) { bad = true; break; }
        if (sizes == null)
        {
            corners = new int[idx.Length];
            for (int i = 0; i < idx.Length; i++) corners[i] = wmap[idx[i]];
            if (bad) corners = DropFaces(corners, npos);
        }
        else
        {
            var tri = new List<int>(3 * (total - 2 * faces));
            int at = 0;
            var poly = new List<int>();
            foreach (int size in sizes)
            {
                poly.Clear();
                bool ok = true;
                for (int k = 0; k < size; k++) { int w = wmap[idx[at + k]]; ok &= w < npos; poly.Add(w); }
                at += size;
                if (ok) Triangulate(pos, poly, tri);
            }
            corners = tri.ToArray();
        }
        return new Mesh { Positions = pos, Indices = corners };
    }

    /// <summary>
    /// Back-reference code. Byte t:
    /// 0x00-0x3f: t+1 new values (next, next+1, ...);
    /// 0x40-0x7f: out[i - (t &amp; 0x3f)]; 0x80-0xbf: out[i - 1 - (t &amp; 0x3f)];
    /// 0xe0-0xef + 1 byte: out[i - k] with a 12-bit k; 0xf0-0xff + 2 bytes: a 20-bit absolute value.
    /// </summary>
    public static int[] DecodeRefs(byte[] b, ref int p, int count, int limit)
    {
        var o = new int[count];
        int n = 0, next = 0;
        while (n < count)
        {
            int t = b[p++];
            if (t < 0x40)
            {
                for (int k = 0; k <= t; k++)
                {
                    if (n >= count) throw new InvalidDataException("run too long");
                    o[n++] = next++;
                }
                continue;
            }
            int v;
            if (t < 0x80) v = o[Back(n, t & 0x3f)];
            else if (t < 0xc0) v = o[Back(n, 1 + (t & 0x3f))];
            else if (t >= 0xf0) { v = ((t & 0xf) << 16) | b[p] | (b[p + 1] << 8); p += 2; }
            else if (t >= 0xe0) { int k = ((t & 0xf) << 8) | b[p]; p += 1; v = o[Back(n, k)]; }
            else throw new InvalidDataException($"unknown token 0x{t:x}");
            if ((uint)v >= (uint)limit) throw new InvalidDataException("reference out of range");
            o[n++] = v;
        }
        return o;
    }

    static int[] DropFaces(int[] corners, int npos)
    {
        var o = new List<int>(corners.Length);
        for (int i = 0; i + 2 < corners.Length; i += 3)
            if (corners[i] < npos && corners[i + 1] < npos && corners[i + 2] < npos) { o.Add(corners[i]); o.Add(corners[i + 1]); o.Add(corners[i + 2]); }
        return o.ToArray();
    }

    /// <summary>n values of b bits each, packed from the high bit of each 32-bit word.</summary>
    static int[] FaceSizes(byte[] buf, int at, int n, int b)
    {
        var o = new int[n];
        for (int i = 0; i < n; i++)
        {
            int v = 0;
            for (int k = 0; k < b; k++)
            {
                int bit = i * b + k;
                uint w = U32(buf, at + 4 * (bit >> 5));
                v = (v << 1) | (int)((w >> (31 - (bit & 31))) & 1);
            }
            o[i] = v;
        }
        return o;
    }

    /// <summary>Triangles for a polygon of position indices: a fan for 3 or 4 corners, else ear clipping in its plane.</summary>
    static void Triangulate(float[] pos, List<int> poly, List<int> tri)
    {
        int m = poly.Count;
        if (m <= 4)
        {
            for (int k = 1; k + 1 < m; k++) { tri.Add(poly[0]); tri.Add(poly[k]); tri.Add(poly[k + 1]); }
            return;
        }
        // the polygon's normal (Newell), then drop its largest axis to work in 2D
        double nx = 0, ny = 0, nz = 0;
        for (int k = 0; k < m; k++)
        {
            int a = 3 * poly[k], c = 3 * poly[(k + 1) % m];
            nx += (pos[a + 1] - pos[c + 1]) * (pos[a + 2] + pos[c + 2]);
            ny += (pos[a + 2] - pos[c + 2]) * (pos[a] + pos[c]);
            nz += (pos[a] - pos[c]) * (pos[a + 1] + pos[c + 1]);
        }
        int ax = Math.Abs(nx) >= Math.Abs(ny) && Math.Abs(nx) >= Math.Abs(nz) ? 0 : Math.Abs(ny) >= Math.Abs(nz) ? 1 : 2;
        int u = ax == 0 ? 1 : 0, v = ax == 2 ? 1 : 2;
        double sign = (ax == 0 ? nx : ax == 1 ? ny : nz) >= 0 ? 1 : -1;
        if (ax == 1) sign = -sign;   // (z, x) is the right-handed pair for the y axis; (x, z) is not
        double X(int i) => pos[3 * i + u];
        double Y(int i) => pos[3 * i + v];
        double Cross(int a, int b2, int c) => ((X(b2) - X(a)) * (Y(c) - Y(a)) - (Y(b2) - Y(a)) * (X(c) - X(a))) * sign;
        var ring = new List<int>(poly);
        int guard = 0;
        while (ring.Count > 3 && guard++ < 4 * m * m)
        {
            bool cut = false;
            for (int k = 0; k < ring.Count; k++)
            {
                int a = ring[(k + ring.Count - 1) % ring.Count], b2 = ring[k], c = ring[(k + 1) % ring.Count];
                if (Cross(a, b2, c) <= 0) continue;   // a reflex or flat corner is no ear
                bool inside = false;
                foreach (int pIdx in ring)
                {
                    if (pIdx == a || pIdx == b2 || pIdx == c) continue;
                    if (Cross(a, b2, pIdx) >= 0 && Cross(b2, c, pIdx) >= 0 && Cross(c, a, pIdx) >= 0) { inside = true; break; }
                }
                if (inside) continue;
                tri.Add(a); tri.Add(b2); tri.Add(c);
                ring.RemoveAt(k);
                cut = true;
                break;
            }
            if (!cut) break;
        }
        // what is left (a degenerate polygon): a fan
        for (int k = 1; k + 1 < ring.Count; k++) { tri.Add(ring[0]); tri.Add(ring[k]); tri.Add(ring[k + 1]); }
    }

    static int Back(int n, int k)
    {
        int j = n - k;
        if (k <= 0 || j < 0) throw new InvalidDataException("bad back reference");
        return j;
    }

    static uint U32(byte[] b, int p) => BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(p));

    static int IndexOfU32(byte[] b, uint v, int from, int alignBase)
    {
        // 4-byte aligned relative to alignBase
        int start = from;
        int mis = (start - alignBase) & 3;
        if (mis != 0) start += 4 - mis;
        for (int q = start; q + 4 <= b.Length; q += 4)
            if (U32(b, q) == v) return q;
        return -1;
    }
}
