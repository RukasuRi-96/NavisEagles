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
    const long CacheLimit = 512L << 20;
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
/// every position is one wedge), the normals, then (0, n, 3, n), edge flags and the triangle
/// corner stream. Both streams use a compact back-reference code (see <see cref="DecodeRefs"/>).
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
        // skip the normals: find the triangle header (n, 3, n) whose corner count 3n follows the edge flags
        int q = p, ntri = 0;
        long limit = p + 64 + 8L * nw;
        while (true)
        {
            q = IndexOfU32(b, 3, q + 4, p);
            if (q < 0 || q > limit) throw new InvalidDataException("no triangle header");
            if (q - 8 < p || q + 8 > b.Length) continue;
            uint n1 = U32(b, q - 4), n2 = U32(b, q + 4);
            if (n1 != n2 || n1 == 0) continue;
            long rr = q + 8 + 4L * ((n1 * 3 + 31) / 32);
            if (rr + 4 > b.Length) continue;
            if (U32(b, (int)rr) == 3 * n1) { ntri = (int)n1; p = (int)rr + 4; break; }
        }
        var idx = DecodeRefs(b, ref p, 3 * ntri, nw);
        var corners = new int[idx.Length];
        for (int i = 0; i < idx.Length; i++) corners[i] = wmap[idx[i]];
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
