using NavisEagles.Nwd.Container;

namespace NavisEagles.Nwd.Model;

/// <summary>Placement of a piece of geometry in the world (metres).</summary>
public sealed class Transform
{
    // world = M * local + T, with M a 3x3 matrix stored by columns
    public readonly double[] M = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    public readonly double[] T = [0, 0, 0];
    public static readonly Transform Identity = new();

    public static Transform Translation(double x, double y, double z)
    {
        var t = new Transform();
        t.T[0] = x; t.T[1] = y; t.T[2] = z;
        return t;
    }

    /// <summary>Translation, rotation quaternion (x, y, z, w) and uniform scale.</summary>
    public static Transform FromTrs(double tx, double ty, double tz, double qx, double qy, double qz, double qw, double s)
    {
        var t = Translation(tx, ty, tz);
        double xx = qx * qx, yy = qy * qy, zz = qz * qz, xy = qx * qy, xz = qx * qz, yz = qy * qz, wx = qw * qx, wy = qw * qy, wz = qw * qz;
        // column 0
        t.M[0] = (1 - 2 * (yy + zz)) * s; t.M[1] = 2 * (xy + wz) * s; t.M[2] = 2 * (xz - wy) * s;
        // column 1
        t.M[3] = 2 * (xy - wz) * s; t.M[4] = (1 - 2 * (xx + zz)) * s; t.M[5] = 2 * (yz + wx) * s;
        // column 2
        t.M[6] = 2 * (xz + wy) * s; t.M[7] = 2 * (yz - wx) * s; t.M[8] = (1 - 2 * (xx + yy)) * s;
        return t;
    }

    public void Apply(double x, double y, double z, out double ox, out double oy, out double oz)
    {
        ox = M[0] * x + M[3] * y + M[6] * z + T[0];
        oy = M[1] * x + M[4] * y + M[7] * z + T[1];
        oz = M[2] * x + M[5] * y + M[8] * z + T[2];
    }
}

/// <summary>
/// Geometry fragments (LcOpNwdFragments): each places one geometry blob, with a transform
/// and a material, under one node of the selection tree.
/// </summary>
public sealed class Fragments
{
    public int Count { get; private set; }
    /// <summary>0-based selection tree node of each fragment.</summary>
    public int[] Node = [];
    /// <summary>0-based geometry blob of each fragment, or -1.</summary>
    public int[] Geometry = [];
    /// <summary>4 = triangles, 8 = lines.</summary>
    public byte[] Primitive = [];
    public Transform[] Xform = [];
    /// <summary>Diffuse colour as 0xRRGGBB, and transparency 0..1.</summary>
    public int[] Color = [];
    public float[] Transparency = [];
    /// <summary>World bounding box: 6 values per fragment (min xyz, max xyz).</summary>
    public double[] Box = [];
    /// <summary>Local bounding box: 6 values per fragment.</summary>
    public float[] LocalBox = [];

    int[] byNodeStart = [];
    int[] byNode = [];

    /// <summary>A geometry blob's box and number, and the position it was stored around (null for none).</summary>
    sealed record GeoObj(float[] Box, uint Index, double[]? Origin);
    sealed record MatObj(int Color, float Transparency);

    public static Fragments Parse(byte[] data, int nodeCount)
    {
        var f = new Fragments();
        f.ParseAll(data, nodeCount);
        return f;
    }

    readonly Dictionary<uint, object> objs = new();
    Reader r = null!;

    void ParseAll(byte[] data, int nodeCount)
    {
        r = new Reader(new Section(data), 0);
        int n = (int)r.U32();
        Count = n;
        Node = new int[n]; Geometry = new int[n]; Primitive = new byte[n]; Xform = new Transform[n];
        Color = new int[n]; Transparency = new float[n]; Box = new double[6 * n]; LocalBox = new float[6 * n];
        for (int i = 0; i < n; i++)
        {
            long start = r.Pos;
            uint a = r.U32();
            object? o;
            if (a == 1) o = objs[r.U32()];
            else o = ReadNew(a, r.U32(), start, i);
            if (o is not FragObj fo) throw new InvalidDataException($"Fragment {i} is not a fragment at 0x{start:x}.");
            Node[i] = fo.Node; Geometry[i] = fo.Geo; Primitive[i] = fo.Prim; Xform[i] = Intern(fo.Xf);
            Color[i] = fo.Color; Transparency[i] = fo.Transparency;
            Array.Copy(fo.LocalBox, 0, LocalBox, 6 * i, 6);
            WorldBox(fo.Xf, fo.LocalBox, Box.AsSpan(6 * i, 6));
        }
        objs.Clear();
        shared.Clear();

        // group fragments by node
        byNodeStart = new int[nodeCount + 1];
        for (int i = 0; i < n; i++) if ((uint)Node[i] < (uint)nodeCount) byNodeStart[Node[i] + 1]++;
        for (int k = 0; k < nodeCount; k++) byNodeStart[k + 1] += byNodeStart[k];
        byNode = new int[byNodeStart[nodeCount]];
        var fill = (int[])byNodeStart.Clone();
        for (int i = 0; i < n; i++) if ((uint)Node[i] < (uint)nodeCount) byNode[fill[Node[i]]++] = i;
    }

    sealed record FragObj(int Node, int Geo, byte Prim, Transform Xf, int Color, float Transparency, float[] LocalBox);

    // Many fragments store their own copy of the same placement (copies of a family at one spot, items
    // with no rotation); keeping one object per distinct placement saves memory on large models.
    readonly record struct XfKey(double M0, double M1, double M2, double M3, double M4, double M5,
        double M6, double M7, double M8, double T0, double T1, double T2);
    readonly Dictionary<XfKey, Transform> shared = new();

    Transform Intern(Transform t)
    {
        if (ReferenceEquals(t, Transform.Identity)) return t;
        var m = t.M; var v = t.T;
        var k = new XfKey(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], v[0], v[1], v[2]);
        if (shared.TryGetValue(k, out var s)) return s;
        shared[k] = t;
        return t;
    }

    object? Ptr()
    {
        long start = r.Pos;
        uint a = r.U32();
        if (a == 0) return null;
        if (a == 1) return objs[r.U32()];
        return ReadNew(a, r.U32(), start, -1);
    }

    object ReadNew(uint id, uint cls, long start, int fragIndex)
    {
        object o;
        switch (cls)
        {
            case 0x0d:
            {
                r.F64();
                r.U32();
                uint prim = r.U32();
                r.U32();
                uint k = r.U32();
                var xf = Ptr() as Transform;
                var app = Ptr();
                var geo = Ptr() as GeoObj;
                var mat = app as MatObj;
                // A fragment with no placement of its own sits at the position its geometry was stored around (pipe
                // and duct lengths in some MEP models). One that has a placement does not use that position: its
                // placement already puts the geometry where it belongs (checked against the same objects in another file).
                xf ??= geo?.Origin is { } at ? Transform.Translation(at[0], at[1], at[2]) : Transform.Identity;
                o = new FragObj((int)k - 1, geo != null ? (int)geo.Index - 1 : -1, (byte)prim, xf,
                    mat?.Color ?? 0xbfbfbf, mat?.Transparency ?? 0, geo?.Box ?? new float[6]);
                break;
            }
            case 0x0e:
            {
                var t = r.F64s(3);
                o = Transform.Translation(t[0], t[1], t[2]);
                break;
            }
            case 0x0f:
            {
                var d = r.F64s(7);
                o = Transform.FromTrs(d[0], d[1], d[2], d[3], d[4], d[5], d[6], 1);
                break;
            }
            case 0x10:
            {
                var d = r.F64s(8);
                o = Transform.FromTrs(d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7]);
                break;
            }
            case 0x11:
            {
                var m = r.F32s(14);
                var t = r.F64s(3);
                var x = Transform.Translation(t[0], t[1], t[2]);
                x.M[0] = m[0]; x.M[1] = m[1]; x.M[2] = m[2];
                x.M[3] = m[4]; x.M[4] = m[5]; x.M[5] = m[6];
                x.M[6] = m[8]; x.M[7] = m[9]; x.M[8] = m[10];
                o = x;
                break;
            }
            case 0x37:
            {
                // flags 1, 9, 0x19, 0x21, 0x29 and 0x61 seen; 0x20 is set on models published from Autodesk Docs
                uint flags = r.U32();
                var mat = Ptr();
                if ((flags & 0x20) != 0) Ptr();   // then their material definition (0xb9) follows
                if ((flags & 0x08) != 0) r.U32(); // and with 0x08, a u32 (0x1b02)
                if ((flags & 0x40) != 0) r.U32(); // and with 0x40, a u32 (0 or 1; seen on models appended in 2026)
                o = mat as MatObj ?? new MatObj(0xbfbfbf, 0);
                break;
            }
            case 0xb9:
            {
                // a material definition as JSON text (not used: the colour is in the 0x36 material). Two layouts:
                // [-1] [JSON] [u32], or [JSON] [-1] [u32 n] and n texture files (see Reader.SkipMaterialImage)
                if (r.PeekU32() == uint.MaxValue)
                {
                    r.U32();
                    r.Str();
                    r.U32();
                }
                else
                {
                    r.Str();
                    r.U32();
                    uint files = r.U32();
                    if (files > 10000) throw new InvalidDataException($"Material definition with {files} files at 0x{start:x}.");
                    for (int k = 0; k < files; k++) r.SkipMaterialImage();
                }
                o = cls;
                break;
            }
            case 0x36:
            {
                // ambient, diffuse, specular and emissive colours and shininess (13 f32), then the transparency
                // (f32: 0 for most objects, 0.9 for clear glass). The shininess (often 0.244 or 0.5) is not a transparency.
                var m = r.F32s(13);
                float transparency = r.F32();
                if (!(transparency >= 0)) transparency = 0;
                int rgb = (Byte(m[3]) << 16) | (Byte(m[4]) << 8) | Byte(m[5]);
                o = new MatObj(rgb, Math.Min(transparency, 1));
                break;
            }
            case 0x5d:
            {
                var box = r.F32s(6);
                r.Align8();   // what follows is 8-byte aligned (seen after a material definition of odd length)
                // the position the geometry was stored around (zero in older files), then 8 bytes not understood
                var at = r.F64s(3);
                r.Skip(8);
                uint c = r.U32();
                bool placedAt = at.All(double.IsFinite) && (at[0] != 0 || at[1] != 0 || at[2] != 0);
                o = new GeoObj(box, c, placedAt ? at : null);
                break;
            }
            default:
                throw new InvalidDataException($"Unknown fragment object class 0x{cls:x} (id {id}) at 0x{start:x}" + (fragIndex >= 0 ? $", fragment {fragIndex}." : "."));
        }
        objs[id] = o;
        return o;
    }

    static int Byte(float v) => (int)Math.Clamp(MathF.Round(v * 255), 0, 255);

    static void WorldBox(Transform xf, float[] lb, Span<double> wb)
    {
        double[] lo = [double.MaxValue, double.MaxValue, double.MaxValue], hi = [double.MinValue, double.MinValue, double.MinValue];
        for (int c = 0; c < 8; c++)
        {
            xf.Apply((c & 1) != 0 ? lb[3] : lb[0], (c & 2) != 0 ? lb[4] : lb[1], (c & 4) != 0 ? lb[5] : lb[2], out var x, out var y, out var z);
            lo[0] = Math.Min(lo[0], x); lo[1] = Math.Min(lo[1], y); lo[2] = Math.Min(lo[2], z);
            hi[0] = Math.Max(hi[0], x); hi[1] = Math.Max(hi[1], y); hi[2] = Math.Max(hi[2], z);
        }
        wb[0] = lo[0]; wb[1] = lo[1]; wb[2] = lo[2]; wb[3] = hi[0]; wb[4] = hi[1]; wb[5] = hi[2];
    }

    /// <summary>Fragments placed directly on node i.</summary>
    public ReadOnlySpan<int> OfNode(int node) =>
        (uint)node < (uint)(byNodeStart.Length - 1) ? byNode.AsSpan(byNodeStart[node], byNodeStart[node + 1] - byNodeStart[node]) : [];
}
