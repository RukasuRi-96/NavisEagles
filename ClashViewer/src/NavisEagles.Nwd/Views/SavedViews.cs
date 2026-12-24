using System.Buffers.Binary;
using System.Text;
using NavisEagles.Nwd.Clash;

namespace NavisEagles.Nwd.Views;

/// <summary>A section plane: the part of the model on the side the normal points to is kept.</summary>
public sealed record ClipPlane(double[] Point, double[] Normal);

public enum RedlineKind { Line, Ellipse, Cloud, Freehand, Text, Arrow }

/// <summary>
/// A redline markup. Points are x, y pairs in the camera's own plane: metres from the view centre
/// for an orthographic camera, and units at 1 m in front of the camera for a perspective one,
/// so (x / (tan(fov / 2) * aspect), y / tan(fov / 2)) is the position on screen from -1 to 1.
/// Ellipses are given by two opposite corners; arrows point from the first point to the second.
/// </summary>
public sealed record Redline(RedlineKind Kind, double[] Points, string? Text, int Color, int Thickness);

public abstract class SavedItem
{
    public required string Name { get; init; }
    public required Guid Guid { get; init; }
}

public sealed class SavedFolder : SavedItem
{
    public List<SavedItem> Children { get; } = new();
}

public sealed class SavedView : SavedItem
{
    public int Id { get; set; }
    /// <summary>Names of the folders above this viewpoint, outermost first.</summary>
    public required IReadOnlyList<string> Folders { get; init; }
    public required Viewpoint Camera { get; init; }
    public List<ClipPlane> Planes { get; } = new();
    public List<Redline> Redlines { get; } = new();
    public List<ClashComment> Comments { get; } = new();

    /// <summary>The text redlines, which teams often use as the comments of a viewpoint.</summary>
    public IEnumerable<string> Notes => Redlines.Where(r => r.Kind == RedlineKind.Text && !string.IsNullOrWhiteSpace(r.Text)).Select(r => r.Text!.Trim());
}

/// <summary>
/// Reader for the saved viewpoints (LcOpSavedViewsElement): a tree of folders and viewpoints.
/// A viewpoint holds its camera, the six section planes, its redlines and its comments.
/// The part of the camera record between the avatar and the section planes varies in length and
/// is not understood; the reader finds the section planes by their shape (6, then planes with
/// unit normals). Each plane has a state, as in Navisworks' viewpoint XML: 0 default (never used),
/// 1 enabled, 2 disabled (used, then switched off; it keeps its position but does not cut). If the data does not match what is expected, reading stops and
/// <see cref="Warning"/> says so; the viewpoints read until then are kept.
/// </summary>
public sealed class SavedViews
{
    public List<SavedItem> Items { get; } = new();
    public List<SavedView> All { get; } = new();
    public string? Warning { get; private set; }

    public SavedView? this[int id] => id >= 0 && id < All.Count ? All[id] : null;

    readonly byte[] b;
    int p;

    /// <summary>Section plane states: 0 default, 1 enabled, 2 disabled.</summary>
    const uint Enabled = 1, MaxState = 2;

    SavedViews(byte[] data) { b = data; }

    public static SavedViews Empty => new([]);

    public static SavedViews Read(byte[] data)
    {
        var sv = new SavedViews(data);
        if (data.Length < 8) return sv;
        try
        {
            uint n = sv.U32();
            if (n > 100_000) throw new InvalidDataException("too many viewpoints");
            for (int i = 0; i < n; i++) sv.Node(sv.Items, []);
        }
        catch (Exception e) when (e is InvalidDataException or EndOfStreamException or ArgumentOutOfRangeException or IndexOutOfRangeException or OverflowException or DecoderFallbackException)
        {
            int seen = Math.Max(sv.CountLookAlikes(), sv.All.Count + 1);
            sv.Warning = sv.All.Count == 0
                ? $"The saved viewpoints in this file could not be read (about {seen} are in it). (details: {e.Message})"
                : $"Only {sv.All.Count} of about {seen} saved viewpoints could be read; the rest are in a form this version does not understand. (details: {e.Message})";
            return sv;
        }
        // Self-check: every viewpoint holds one block of six section planes. Count those blocks over
        // the whole data, independently of the reader, so a viewpoint it skipped cannot go unnoticed.
        int found = sv.CountLookAlikes();
        if (found > sv.All.Count)
            sv.Warning = $"Only {sv.All.Count} of about {found} saved viewpoints could be read; the rest are in a form this version does not understand.";
        else if (data.Length - sv.p > 64)
            sv.Warning = $"{data.Length - sv.p:N0} bytes after the {sv.All.Count} saved viewpoints read are in a form this version does not understand, so some viewpoints may be missing.";
        return sv;
    }

    /// <summary>
    /// The number of places in the data that look like a viewpoint's six section planes (6, then six
    /// planes, each with a state, an alignment and a unit normal), counted without the reader.
    /// </summary>
    int CountLookAlikes()
    {
        int n = 0;
        for (int q = 0; q + 0x200 <= b.Length; q += 4)
        {
            if (Rd(q) != 6 || Rd(q + 4) > MaxState || Rd(q + 8) > 12) continue;
            int at = q + 4;
            bool all = true;
            for (int i = 0; i < 6 && all; i++)
            {
                if (at + 88 > b.Length || Rd(at) > MaxState || Rd(at + 4) > 12) { all = false; break; }
                int r = (at + 8 + 7) & ~7;
                double nx = F(r + 24), ny = F(r + 32), nz = F(r + 40);
                all = Math.Abs(Math.Sqrt(nx * nx + ny * ny + nz * nz) - 1) < 1e-6;
                at = r + 72;
            }
            if (all) { n++; q = at - 4; }
        }
        return n;
    }

    /// <summary>
    /// Reads one folder or viewpoint into <paramref name="into"/>. A folder is added before its contents are
    /// read, so if reading stops part way, the viewpoints read until then still show in their folders.
    /// </summary>
    void Node(List<SavedItem> into, List<string> folders)
    {
        uint kind = U32();
        string name = Str();
        U32();
        var guid = new Guid(b.AsSpan(Need(16), 16)); p += 16;
        U32();
        if (kind == 4)
        {
            var folder = new SavedFolder { Name = name, Guid = guid };
            uint n = U32();
            if (n > 100_000) throw new InvalidDataException("bad folder size");
            into.Add(folder);
            var inner = new List<string>(folders) { name };
            for (int i = 0; i < n; i++) Node(folder.Children, inner);
            return;
        }
        if (kind != 0) throw new InvalidDataException($"unknown saved item kind {kind}");

        // camera: object id, a small kind number (0 or 1 seen), then position, rotation, aspect, field of view or height, near, far
        U32();
        if (U32() > 16) throw new InvalidDataException("unknown camera class");
        Align8();
        var pos = F64s(3);
        var rot = F64s(4);
        double aspect = F64();
        var hf = F64s(3);
        var more = F64s(6);   // two zeros, then the avatar: radius, height, eye height, step
        var view = new SavedView
        {
            Name = name, Guid = guid, Folders = folders,
            Camera = new Viewpoint(pos, rot, aspect, hf[0], hf[1], hf[2]) { AvatarHeight = more[3] },
            Id = All.Count,
        };

        // section planes: count 6, then per plane: state, alignment, point, normal, in-plane axis
        p = FindPlanes(p);
        U32();
        for (int i = 0; i < 6; i++)
        {
            uint state = U32();
            U32();
            Align8();
            var point = F64s(3);
            var normal = F64s(3);
            F64s(3);
            if (state == Enabled) view.Planes.Add(new ClipPlane(point, normal));
        }
        // linked flag, current plane, section box and its rotation (not used: no file with a box has been seen)
        p += 0x90;

        uint nr = U32();
        if (nr > 100_000) throw new InvalidDataException("bad redline count");
        for (int i = 0; i < nr; i++) view.Redlines.Add(ReadRedline());

        uint nc = U32();
        if (nc > 100_000) throw new InvalidDataException("bad comment count");
        for (int i = 0; i < nc; i++)
        {
            // same layout as Clash Detective comments: author, body, time, status, id
            string author = Str(), body = Str();
            Align8();
            ulong t = U64();
            uint st = U32(), id = U32();
            U32();
            view.Comments.Add(new ClashComment(author, body, t > 0 && t < 32503680000 ? DateTime.UnixEpoch.AddSeconds(t).ToLocalTime() : null, st, id));
        }
        All.Add(view);
        into.Add(view);
    }

    Redline ReadRedline()
    {
        uint type = U32();
        switch (type)
        {
            case 4:
            {
                string text = Str();
                Align8();
                var xy = F64s(2);
                var (color, thick) = Style();
                return new Redline(RedlineKind.Text, xy, text, color, thick);
            }
            case 0 or 1 or 5 or 6 or 7:
            {
                Align8();
                var pts = F64s(4);
                var (color, thick) = Style();
                var kind = type switch { 1 => RedlineKind.Ellipse, 5 => RedlineKind.Arrow, _ => RedlineKind.Line };
                return new Redline(kind, pts, null, color, thick);
            }
            case 2 or 3:
            {
                uint n = U32();
                if (n > 1_000_000) throw new InvalidDataException("bad redline size");
                Align8();
                var pts = F64s(2 * (int)n);
                var (color, thick) = Style();
                return new Redline(type == 2 ? RedlineKind.Cloud : RedlineKind.Freehand, pts, null, color, thick);
            }
            default:
                throw new InvalidDataException($"unknown redline type {type}");
        }
    }

    (int Color, int Thickness) Style()
    {
        int thick = (int)U32();
        Align8();
        var rgb = F64s(3);
        U32();   // line pattern (0xffff: solid)
        static int C(double v) => (int)Math.Round(Math.Clamp(v, 0, 1) * 255);
        return (C(rgb[0]) << 16 | C(rgb[1]) << 8 | C(rgb[2]), Math.Clamp(thick, 1, 20));
    }

    int FindPlanes(int from)
    {
        for (int q = from; q + 0x200 <= b.Length && q < from + 1024; q += 4)
        {
            if (Rd(q) != 6 || Rd(q + 4) > MaxState || Rd(q + 8) > 12) continue;
            int r = (q + 12 + 7) & ~7;
            double nx = F(r + 24), ny = F(r + 32), nz = F(r + 40);
            if (Math.Abs(Math.Sqrt(nx * nx + ny * ny + nz * nz) - 1) < 1e-6) return q;
        }
        throw new InvalidDataException("section planes not found");
    }

    int Need(int n)
    {
        if (p < 0 || p + n > b.Length) throw new InvalidDataException("unexpected end of the saved viewpoints");
        return p;
    }
    uint Rd(int q) => BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(q, 4));
    double F(int q) => BinaryPrimitives.ReadDoubleLittleEndian(b.AsSpan(q, 8));
    uint U32() { var v = Rd(Need(4)); p += 4; return v; }
    void Align8() => p = (p + 7) & ~7;
    double F64() { Align8(); var v = F(Need(8)); p += 8; return v; }
    ulong U64() { Align8(); var v = BinaryPrimitives.ReadUInt64LittleEndian(b.AsSpan(Need(8), 8)); p += 8; return v; }
    double[] F64s(int n) { var v = new double[n]; for (int i = 0; i < n; i++) v[i] = F64(); return v; }
    string Str()
    {
        uint len = U32();
        if (len == uint.MaxValue) return ""; // a text left out
        if (len > 1 << 20) throw new InvalidDataException("bad text length");
        int n = (int)len;
        var s = Encoding.UTF8.GetString(b.AsSpan(Need(n), n));
        p += (n + 3) & ~3;
        return s;
    }
}
