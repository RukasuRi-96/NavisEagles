using System.Globalization;
using System.Text;
using System.Xml;
using System.Xml.Linq;

namespace NavisEagles.Nwd.Review;

/// <summary>
/// Navisworks viewpoints exchange XML (schema nw-exchange-12.0): what Navisworks Manage and Simulate
/// write with Saved Viewpoints › Export Viewpoints, and read with Import Viewpoints. A viewpoint holds
/// its camera, section planes or box, comments and redlines.
/// Cameras: a position and a quaternion (a, b, c, d = x, y, z, w) that turns the default camera, which
/// looks down -Z with +Y up. Section planes: a unit normal n and distance d, the plane n·x = d; the side
/// n points to is kept (Top: n = (0, 0, -1) keeps what is below). Redline points are in the camera's own
/// plane, as in the NWD (see <see cref="Views.Redline"/>).
/// </summary>
public static class NavisXml
{
    /// <summary>The folder the exported viewpoints are put in, in Navisworks' Saved Viewpoints.</summary>
    /// <summary>
    /// The schema address Navisworks writes in its own exports. Version 0.8.0 wrote it without "/us", and
    /// Navisworks Manage 2027 refused that file ("The import failed").
    /// </summary>
    public const string SchemaLocation = "http://download.autodesk.com/us/navisworks/schemas/nw-exchange-12.0.xsd";
    public const string RootFolder = "NavisEagles review";

    /// <summary>The folder's name from 0.9 (Eagles Clash Viewer): read back as ours too.</summary>
    const string PrevRootFolder = "Eagles Clash Viewer review";

    /// <summary>The top folder's name before version 0.9, still recognised when its XML is read back.</summary>
    const string OldRootFolder = "Clash Viewer review";

    static readonly (string Name, double PerMetre)[] Units =
        [("m", 1), ("ft", 1 / 0.3048), ("in", 1 / 0.0254), ("cm", 100), ("mm", 1000), ("yrd", 1 / 0.9144), ("km", 0.001), ("mi", 1 / 1609.344)];

    static readonly string[] Statuses = ["new", "active", "approved", "resolved"];
    static readonly string[] Alignments = ["none", "view", "back", "front", "left", "right", "top", "bottom", "surface", "line", "custom"];

    public static string UnitName(double unitsPerMetre)
    {
        foreach (var (name, u) in Units)
            if (Math.Abs(unitsPerMetre / u - 1) < 0.01) return name;
        return "m";
    }

    public static double UnitsPerMetre(string? name)
    {
        foreach (var (n, u) in Units)
            if (string.Equals(n, name?.Trim(), StringComparison.OrdinalIgnoreCase)) return u;
        return name?.Trim().ToLowerInvariant() switch
        {
            "um" => 1e6,
            "mils" => 1 / 0.0000254,
            "uin" => 1 / 0.0000000254,
            _ => 1,
        };
    }

    // ---------- writing ----------

    /// <param name="views">What to export.</param>
    /// <param name="unitsPerMetre">The file's units (coordinates are written in them).</param>
    /// <param name="nwdName">Name of the NWD, written for Navisworks' information.</param>
    /// <param name="rangeMin">Extent of the model (the section planes' range); null to use the views' own.</param>
    public static byte[] Write(IEnumerable<ReviewView> views, double unitsPerMetre, string nwdName, double[]? rangeMin = null, double[]? rangeMax = null)
    {
        var list = views.ToList();
        double u = unitsPerMetre > 0 && double.IsFinite(unitsPerMetre) ? unitsPerMetre : 1;
        var ms = new MemoryStream();
        var settings = new XmlWriterSettings { Indent = true, IndentChars = "  ", Encoding = new UTF8Encoding(false) };
        using (var w = XmlWriter.Create(ms, settings))
        {
            w.WriteStartDocument();
            w.WriteStartElement("exchange");
            w.WriteAttributeString("xmlns", "xsi", null, "http://www.w3.org/2001/XMLSchema-instance");
            w.WriteAttributeString("xsi", "noNamespaceSchemaLocation", "http://www.w3.org/2001/XMLSchema-instance",
                SchemaLocation);
            w.WriteAttributeString("units", UnitName(u));
            w.WriteAttributeString("filename", nwdName);
            w.WriteAttributeString("filepath", "");
            w.WriteStartElement("viewpoints");
            w.WriteStartElement("viewfolder");
            w.WriteAttributeString("name", RootFolder);
            w.WriteAttributeString("guid", StableGuid(OldRootFolder + "\u0001" + nwdName));   // the same as before the name changed

            int commentId = 1;
            // views grouped by their folder path, folders in the order first used
            var tree = new FolderNode("");
            foreach (var v in list)
            {
                var node = tree;
                foreach (var part in SplitFolder(v.Folder)) node = node.Child(part);
                node.Views.Add(v);
            }
            WriteFolder(w, tree, [], ref commentId, u, rangeMin, rangeMax);

            w.WriteEndElement(); // viewfolder
            w.WriteEndElement(); // viewpoints
            w.WriteEndElement(); // exchange
        }
        return ms.ToArray();
    }

    sealed class FolderNode(string name)
    {
        public string Name { get; } = name;
        public List<FolderNode> Folders { get; } = new();
        public List<ReviewView> Views { get; } = new();
        public FolderNode Child(string n)
        {
            var c = Folders.FirstOrDefault(f => f.Name == n);
            if (c == null) Folders.Add(c = new FolderNode(n));
            return c;
        }
    }

    static IEnumerable<string> SplitFolder(string? folder) =>
        (folder ?? "").Split('/', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    static void WriteFolder(XmlWriter w, FolderNode node, List<string> path, ref int commentId, double u, double[]? rmin, double[]? rmax)
    {
        foreach (var v in node.Views) WriteView(w, v, ref commentId, u, rmin, rmax);
        foreach (var f in node.Folders)
        {
            w.WriteStartElement("viewfolder");
            w.WriteAttributeString("name", f.Name);
            var inner = path.Append(f.Name).ToList();
            w.WriteAttributeString("guid", StableGuid(OldRootFolder + "\u0001" + string.Join("\u0001", inner)));
            WriteFolder(w, f, inner, ref commentId, u, rmin, rmax);
            w.WriteEndElement();
        }
    }

    static void WriteView(XmlWriter w, ReviewView v, ref int commentId, double u, double[]? rmin, double[]? rmax)
    {
        var c = v.Camera;
        w.WriteStartElement("view");
        w.WriteAttributeString("name", string.IsNullOrWhiteSpace(v.Name) ? "View" : v.Name);
        w.WriteAttributeString("guid", Guid.TryParse(v.Id, out var g) ? g.ToString() : StableGuid(v.Id));

        var dir = Normalize(c.Direction, [0, 0, -1]);
        double focal = c.Focal > 0 && double.IsFinite(c.Focal) ? c.Focal : 10 * u;
        w.WriteStartElement("viewpoint");
        w.WriteAttributeString("tool", "none");
        w.WriteAttributeString("render", "shaded");
        w.WriteAttributeString("lighting", "headlight");
        w.WriteAttributeString("focal", F(focal));
        w.WriteAttributeString("linear", F(Math.Max(u, focal / 10)));
        w.WriteAttributeString("angular", F(Math.PI / 4));
        w.WriteStartElement("camera");
        w.WriteAttributeString("projection", c.Orthographic ? "ortho" : "persp");
        w.WriteAttributeString("near", F(c.Orthographic ? 0 : Math.Max(0.001 * u, focal / 1000)));
        w.WriteAttributeString("far", F(Math.Max(1000 * u, focal * 1000)));
        w.WriteAttributeString("aspect", F(c.Aspect > 0 && double.IsFinite(c.Aspect) ? c.Aspect : 1.6));
        w.WriteAttributeString("height", F(c.Orthographic ? Math.Max(1e-3, c.Height) : Math.Clamp(c.Fov, 0.01, 3)));
        w.WriteStartElement("position");
        Pos3(w, c.Position);
        w.WriteEndElement();
        var q = Quaternion(dir, c.Up);
        w.WriteStartElement("rotation");
        w.WriteStartElement("quaternion");
        w.WriteAttributeString("a", F(q[0]));
        w.WriteAttributeString("b", F(q[1]));
        w.WriteAttributeString("c", F(q[2]));
        w.WriteAttributeString("d", F(q[3]));
        w.WriteEndElement();
        w.WriteEndElement();
        w.WriteEndElement(); // camera
        w.WriteStartElement("viewer");
        foreach (var (k, val) in new[]
        {
            ("radius", F(0.3 * u)), ("height", F(1.8 * u)), ("actual_height", F(1.8 * u)), ("eye_height", F(0.15 * u)),
            ("avatar", "medium_man"), ("camera_mode", "first"), ("first_to_third_angle", F(0)), ("first_to_third_distance", F(3 * u)),
            ("first_to_third_param", F(1)), ("first_to_third_correction", "1"), ("collision_detection", "0"), ("auto_crouch", "0"),
            ("gravity", "0"), ("gravity_value", F(9.8 * u)), ("terminal_velocity", F(50 * u)),
        })
            w.WriteAttributeString(k, val);
        w.WriteEndElement();
        w.WriteStartElement("up");
        Vec3(w, [0, 0, 1]);
        w.WriteEndElement();
        w.WriteEndElement(); // viewpoint

        if (v.Section is { } s && (s.Mode == "box" ? s.BoxMin is { Length: 3 } && s.BoxMax is { Length: 3 } : s.Planes.Count > 0))
            WriteSection(w, s, c, u, rmin, rmax);

        var comments = v.Comments.Where(x => !string.IsNullOrWhiteSpace(x.Body)).ToList();
        if (comments.Count > 0)
        {
            w.WriteStartElement("comments");
            foreach (var cm in comments)
            {
                w.WriteStartElement("comment");
                w.WriteAttributeString("id", (commentId++).ToString(CultureInfo.InvariantCulture));
                w.WriteAttributeString("status", Statuses.Contains(cm.Status?.ToLowerInvariant()) ? cm.Status!.ToLowerInvariant() : "new");
                w.WriteElementString("user", Clean(cm.Author));
                w.WriteElementString("body", Clean(cm.Body));
                w.WriteStartElement("createddate");
                w.WriteStartElement("date");
                var t = cm.Time == default ? DateTime.Now : cm.Time.ToLocalTime();
                w.WriteAttributeString("year", t.Year.ToString(CultureInfo.InvariantCulture));
                w.WriteAttributeString("month", t.Month.ToString(CultureInfo.InvariantCulture));
                w.WriteAttributeString("day", t.Day.ToString(CultureInfo.InvariantCulture));
                w.WriteAttributeString("hour", t.Hour.ToString(CultureInfo.InvariantCulture));
                w.WriteAttributeString("minute", t.Minute.ToString(CultureInfo.InvariantCulture));
                w.WriteAttributeString("second", t.Second.ToString(CultureInfo.InvariantCulture));
                w.WriteEndElement();
                w.WriteEndElement();
                w.WriteEndElement();
            }
            w.WriteEndElement();
        }

        var redlines = v.Redlines.Where(r => r.Points.Length >= 2).ToList();
        if (redlines.Count > 0)
        {
            w.WriteStartElement("redlines");
            foreach (var r in redlines) WriteRedline(w, r);
            w.WriteEndElement();
        }
        w.WriteEndElement(); // view
    }

    static readonly (string Alignment, double[] Normal)[] DefaultPlanes =
    [
        ("top", [0, 0, -1]), ("bottom", [0, 0, 1]), ("front", [0, 1, 0]), ("back", [0, -1, 0]), ("left", [1, 0, 0]), ("right", [-1, 0, 0]),
    ];

    static void WriteSection(XmlWriter w, ReviewSection s, ReviewCamera c, double u, double[]? rmin, double[]? rmax)
    {
        bool box = s.Mode == "box";
        var planes = box ? [] : s.Planes.Take(6).ToList();
        // the range: the model's extent, else what the section itself spans
        double[] lo, hi;
        if (rmin is { Length: 3 } && rmax is { Length: 3 }) { lo = rmin; hi = rmax; }
        else if (box) (lo, hi) = TurnedBox.Extent(s.BoxMin!, s.BoxMax!, s.BoxRotation);
        else
        {
            var pts = planes.Select(p => p.Point).Append(c.Position).ToList();
            lo = [pts.Min(p => p[0]) - 50 * u, pts.Min(p => p[1]) - 50 * u, pts.Min(p => p[2]) - 50 * u];
            hi = [pts.Max(p => p[0]) + 50 * u, pts.Max(p => p[1]) + 50 * u, pts.Max(p => p[2]) + 50 * u];
        }
        int current = Math.Max(0, planes.FindIndex(p => p.Enabled));
        w.WriteStartElement("clipplaneset");
        w.WriteAttributeString("linked", "0");
        w.WriteAttributeString("current", current.ToString(CultureInfo.InvariantCulture));
        w.WriteAttributeString("mode", box ? "box" : "planes");
        w.WriteAttributeString("enabled", box || planes.Any(p => p.Enabled) ? "1" : "0");
        w.WriteStartElement("range");
        Box3(w, lo, hi);
        w.WriteEndElement();
        w.WriteStartElement("clipplanes");
        // Navisworks has six planes; the ones not used keep their usual alignment
        for (int i = 0; i < 6; i++)
        {
            w.WriteStartElement("clipplane");
            if (i < planes.Count)
            {
                var p = planes[i];
                var n = Normalize(p.Normal, [0, 0, -1]);
                double d = n[0] * p.Point[0] + n[1] * p.Point[1] + n[2] * p.Point[2];
                w.WriteAttributeString("state", p.Enabled ? "enabled" : "disabled");
                w.WriteAttributeString("distance", F(d));
                // an explicit normal and distance: "custom" keeps Navisworks from aligning the plane again
                w.WriteAttributeString("alignment", "custom");
                w.WriteStartElement("plane");
                w.WriteAttributeString("distance", F(d));
                Vec3(w, n);
                w.WriteEndElement();
            }
            else
            {
                var (alignment, n) = DefaultPlanes[i];
                w.WriteAttributeString("state", "default");
                w.WriteAttributeString("distance", F(0));
                w.WriteAttributeString("alignment", alignment);
                w.WriteStartElement("plane");
                w.WriteAttributeString("distance", F(0));
                Vec3(w, n);
                w.WriteEndElement();
            }
            w.WriteEndElement();
        }
        w.WriteEndElement(); // clipplanes
        if (box)
        {
            var (bmin, bmax, q) = TurnedBox.ToNavisworks(s.BoxMin!, s.BoxMax!, s.BoxRotation);
            w.WriteStartElement("box");
            Box3(w, bmin, bmax);
            w.WriteEndElement();
            w.WriteStartElement("box-rotation");
            w.WriteStartElement("rotation");
            w.WriteStartElement("quaternion");
            w.WriteAttributeString("a", F(q[0]));
            w.WriteAttributeString("b", F(q[1]));
            w.WriteAttributeString("c", F(q[2]));
            w.WriteAttributeString("d", F(q[3]));
            w.WriteEndElement();
            w.WriteEndElement();
            w.WriteEndElement();
        }
        w.WriteEndElement(); // clipplaneset
    }

    static void WriteRedline(XmlWriter w, ReviewRedline r)
    {
        var p = r.Points;
        int thickness = Math.Clamp(r.Thickness, 1, 20);
        void Start(string name)
        {
            w.WriteStartElement(name);
            w.WriteAttributeString("thickness", thickness.ToString(CultureInfo.InvariantCulture));
            Colour(w, r.Color);
        }
        void Point(string name, int i)
        {
            w.WriteStartElement(name);
            Pos2(w, p[i], p[i + 1]);
            w.WriteEndElement();
        }
        switch (r.Kind?.ToLowerInvariant())
        {
            case "text":
                Start("rltext");
                Point("pos", 0);
                w.WriteElementString("text", Clean(r.Text));
                w.WriteEndElement();
                break;
            case "cloud":
            {
                // Navisworks draws an arc from each corner through the next point to the corner after it
                var c = Clouds.IsBox(p) ? Clouds.Arcs(p) : p;
                Start("rlcloud");
                w.WriteStartElement("points");
                for (int i = 0; i + 1 < c.Length; i += 2) Pos2(w, c[i], c[i + 1]);
                w.WriteEndElement();
                w.WriteEndElement();
                break;
            }
            case "freehand":
            {
                // the schema has no freehand stroke: write it as a chain of short lines, at most 400
                int n = p.Length / 2;
                int step = Math.Max(1, (int)Math.Ceiling((n - 1) / 400.0));
                var idx = Enumerable.Range(0, n).Where(i => i % step == 0 || i == n - 1).ToList();
                for (int k = 0; k + 1 < idx.Count; k++)
                {
                    Start("rlline");
                    Point("start", 2 * idx[k]);
                    Point("end", 2 * idx[k + 1]);
                    w.WriteEndElement();
                }
                break;
            }
            default:
                if (p.Length < 4) break;
                Start(r.Kind?.ToLowerInvariant() switch { "arrow" => "rlarrow", "ellipse" => "rlellipse", _ => "rlline" });
                Point("start", 0);
                Point("end", 2);
                w.WriteEndElement();
                break;
        }
    }

    static void Colour(XmlWriter w, string? hex)
    {
        int rgb = ParseColour(hex);
        w.WriteStartElement("colour");
        w.WriteAttributeString("red", F(((rgb >> 16) & 255) / 255.0));
        w.WriteAttributeString("green", F(((rgb >> 8) & 255) / 255.0));
        w.WriteAttributeString("blue", F((rgb & 255) / 255.0));
        w.WriteEndElement();
    }

    static int ParseColour(string? hex)
    {
        var s = (hex ?? "").Trim().TrimStart('#');
        return s.Length == 6 && int.TryParse(s, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out int v) ? v : 0xff0000;
    }

    static void Pos3(XmlWriter w, double[] p)
    {
        w.WriteStartElement("pos3f");
        w.WriteAttributeString("x", F(At(p, 0)));
        w.WriteAttributeString("y", F(At(p, 1)));
        w.WriteAttributeString("z", F(At(p, 2)));
        w.WriteEndElement();
    }

    static void Vec3(XmlWriter w, double[] p)
    {
        w.WriteStartElement("vec3f");
        w.WriteAttributeString("x", F(At(p, 0)));
        w.WriteAttributeString("y", F(At(p, 1)));
        w.WriteAttributeString("z", F(At(p, 2)));
        w.WriteEndElement();
    }

    static void Pos2(XmlWriter w, double x, double y)
    {
        w.WriteStartElement("pos2f");
        w.WriteAttributeString("x", F(x));
        w.WriteAttributeString("y", F(y));
        w.WriteEndElement();
    }

    static void Box3(XmlWriter w, double[] lo, double[] hi)
    {
        w.WriteStartElement("box3f");
        w.WriteStartElement("min");
        Pos3(w, [Math.Min(At(lo, 0), At(hi, 0)), Math.Min(At(lo, 1), At(hi, 1)), Math.Min(At(lo, 2), At(hi, 2))]);
        w.WriteEndElement();
        w.WriteStartElement("max");
        Pos3(w, [Math.Max(At(lo, 0), At(hi, 0)), Math.Max(At(lo, 1), At(hi, 1)), Math.Max(At(lo, 2), At(hi, 2))]);
        w.WriteEndElement();
        w.WriteEndElement();
    }

    static double At(double[]? a, int i) => a != null && i < a.Length && double.IsFinite(a[i]) ? a[i] : 0;

    // numbers as Navisworks writes them: ten decimals
    static string F(double v) => (double.IsFinite(v) ? v : 0).ToString("0.0000000000", CultureInfo.InvariantCulture);

    /// <summary>Text without characters XML cannot hold.</summary>
    static string Clean(string? s) => new((s ?? "").Where(ch => ch is '\t' or '\n' or '\r' || (ch >= ' ' && ch != '￾' && ch != '￿')).ToArray());

    static string StableGuid(string key) => new Guid(System.Security.Cryptography.MD5.HashData(Encoding.UTF8.GetBytes(key))).ToString();

    static double[] Normalize(double[]? v, double[] fallback)
    {
        if (v is not { Length: >= 3 }) return fallback;
        double l = Math.Sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
        return l > 1e-12 && double.IsFinite(l) ? [v[0] / l, v[1] / l, v[2] / l] : fallback;
    }

    /// <summary>The rotation (x, y, z, w) that turns the default camera (looking down -Z, +Y up) to look along dir with up as near to up as it can.</summary>
    public static double[] Quaternion(double[] dir, double[]? up)
    {
        var d = Normalize(dir, [0, 0, -1]);
        var u = Normalize(up, [0, 0, 1]);
        // up square to the direction; a direction along up takes another up
        double dot = u[0] * d[0] + u[1] * d[1] + u[2] * d[2];
        double[] y = [u[0] - dot * d[0], u[1] - dot * d[1], u[2] - dot * d[2]];
        double yl = Math.Sqrt(y[0] * y[0] + y[1] * y[1] + y[2] * y[2]);
        if (yl < 1e-6)
        {
            double[] alt = Math.Abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
            dot = alt[0] * d[0] + alt[1] * d[1] + alt[2] * d[2];
            y = [alt[0] - dot * d[0], alt[1] - dot * d[1], alt[2] - dot * d[2]];
            yl = Math.Sqrt(y[0] * y[0] + y[1] * y[1] + y[2] * y[2]);
        }
        y = [y[0] / yl, y[1] / yl, y[2] / yl];
        double[] z = [-d[0], -d[1], -d[2]];
        double[] x = [y[1] * z[2] - y[2] * z[1], y[2] * z[0] - y[0] * z[2], y[0] * z[1] - y[1] * z[0]];
        // rotation matrix with columns x, y, z, to a quaternion
        double m00 = x[0], m01 = y[0], m02 = z[0], m10 = x[1], m11 = y[1], m12 = z[1], m20 = x[2], m21 = y[2], m22 = z[2];
        double tr = m00 + m11 + m22, qx, qy, qz, qw;
        if (tr > 0)
        {
            double s = Math.Sqrt(tr + 1) * 2;
            qw = s / 4; qx = (m21 - m12) / s; qy = (m02 - m20) / s; qz = (m10 - m01) / s;
        }
        else if (m00 > m11 && m00 > m22)
        {
            double s = Math.Sqrt(1 + m00 - m11 - m22) * 2;
            qw = (m21 - m12) / s; qx = s / 4; qy = (m01 + m10) / s; qz = (m02 + m20) / s;
        }
        else if (m11 > m22)
        {
            double s = Math.Sqrt(1 + m11 - m00 - m22) * 2;
            qw = (m02 - m20) / s; qx = (m01 + m10) / s; qy = s / 4; qz = (m12 + m21) / s;
        }
        else
        {
            double s = Math.Sqrt(1 + m22 - m00 - m11) * 2;
            qw = (m10 - m01) / s; qx = (m02 + m20) / s; qy = (m12 + m21) / s; qz = s / 4;
        }
        double l = Math.Sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
        return [qx / l, qy / l, qz / l, qw / l];
    }

    public static double[] Rotate(double[] q, double vx, double vy, double vz)
    {
        double x = q[0], y = q[1], z = q[2], w = q[3];
        double tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
        return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
    }

    // ---------- reading ----------

    /// <summary>Reads a viewpoints XML file's bytes (see <see cref="Read(string, double)"/>).</summary>
    public static List<ReviewView> Read(byte[] xml, double unitsPerMetre) => Read(Text(xml), unitsPerMetre);

    /// <summary>The text of an XML file in whichever encoding it was written: UTF-8 (with or without a byte order
    /// mark, as Navisworks writes it), UTF-16 either way round, or a single-byte encoding when it is not UTF-8.</summary>
    public static string Text(byte[] b)
    {
        if (b.Length >= 3 && b[0] == 0xef && b[1] == 0xbb && b[2] == 0xbf) return Encoding.UTF8.GetString(b, 3, b.Length - 3);
        if (b.Length >= 2 && b[0] == 0xff && b[1] == 0xfe) return Encoding.Unicode.GetString(b, 2, b.Length - 2);
        if (b.Length >= 2 && b[0] == 0xfe && b[1] == 0xff) return Encoding.BigEndianUnicode.GetString(b, 2, b.Length - 2);
        if (b.Length >= 2 && b[0] == '<' && b[1] == 0) return Encoding.Unicode.GetString(b);
        if (b.Length >= 2 && b[0] == 0 && b[1] == '<') return Encoding.BigEndianUnicode.GetString(b);
        try { return new UTF8Encoding(false, true).GetString(b); }
        catch (DecoderFallbackException) { return Encoding.Latin1.GetString(b); }
    }

    /// <summary>
    /// Reads the viewpoints of a viewpoints XML (ours or one exported by Navisworks) into this file's units.
    /// Throws <see cref="InvalidDataException"/>, with a message for the person, when it is not one.
    /// </summary>
    public static List<ReviewView> Read(string xml, double unitsPerMetre)
    {
        XDocument doc;
        try
        {
            // read from text, so the encoding named in the XML declaration (the file's, before it became text) is not used again
            using var reader = XmlReader.Create(new StringReader(xml.TrimStart('\uFEFF')), new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null });
            doc = XDocument.Load(reader);
        }
        catch (XmlException e)
        {
            throw new InvalidDataException($"This is not a valid XML file ({e.Message.TrimEnd('.')}).");
        }
        var root = doc.Root;
        // Navisworks writes no namespace; some tools that pass the file on add one
        if (root != null && root.DescendantsAndSelf().Any(e => e.Name.Namespace != XNamespace.None))
            foreach (var e in root.DescendantsAndSelf())
            {
                e.Name = e.Name.LocalName;
                foreach (var a in e.Attributes().Where(a => a.IsNamespaceDeclaration || a.Name.Namespace != XNamespace.None).ToList())
                {
                    a.Remove();
                    if (!a.IsNamespaceDeclaration && e.Attribute(a.Name.LocalName) == null) e.SetAttributeValue(a.Name.LocalName, a.Value);
                }
            }
        if (root?.Name.LocalName != "exchange")
            throw new InvalidDataException(root?.Name.LocalName is "BCF" or "Markup" or "VisualizationInfo"
                ? "This is a BCF file, not Navisworks viewpoints XML."
                : "This is not Navisworks viewpoints XML (in Navisworks: Saved Viewpoints, right-click, Export Viewpoints).");
        var vps = root.Element("viewpoints") ?? throw new InvalidDataException(root.Element("batchtest") != null
            ? "This XML holds clash tests, not viewpoints. For comments on viewpoints, Navisworks exports them from Saved Viewpoints (right-click, Export Viewpoints)."
            : root.Element("selectionsets") != null || root.Element("findspec") != null
                ? "This XML holds search or selection sets, not viewpoints. For comments on viewpoints, Navisworks exports them from Saved Viewpoints (right-click, Export Viewpoints)."
                : "This Navisworks XML file has no viewpoints.");
        double u = unitsPerMetre > 0 && double.IsFinite(unitsPerMetre) ? unitsPerMetre : 1;
        double k = u / UnitsPerMetre((string?)root.Attribute("units") ?? "m");
        var result = new List<ReviewView>();
        void Walk(XElement parent, List<string> folders)
        {
            foreach (var e in parent.Elements())
            {
                switch (e.Name.LocalName)
                {
                    case "viewfolder":
                    case "animation":
                        string name = (string?)e.Attribute("name") ?? "";
                        // our own export's folder is left out, so a round trip keeps the same folders
                        bool ours = folders.Count == 0 && (name == RootFolder || name == PrevRootFolder || name == OldRootFolder) && e.Name.LocalName == "viewfolder";
                        Walk(e, ours ? folders : folders.Append(name).ToList());
                        break;
                    case "view":
                        if (ReadView(e, folders, k, result.Count) is { } v) result.Add(v);
                        break;
                }
            }
        }
        Walk(vps, []);
        return result;
    }

    static double D(XElement? e, string attr, double fallback = 0) =>
        e?.Attribute(attr) is { } a && double.TryParse(a.Value, NumberStyles.Float, CultureInfo.InvariantCulture, out var v) && double.IsFinite(v) ? v : fallback;

    static double[]? P3(XElement? e) => e?.Element("pos3f") is { } p ? [D(p, "x"), D(p, "y"), D(p, "z")] : null;
    static double[]? V3(XElement? e) => e?.Element("vec3f") is { } p ? [D(p, "x"), D(p, "y"), D(p, "z")] : null;
    static double[]? P2(XElement? e) => e?.Element("pos2f") is { } p ? [D(p, "x"), D(p, "y")] : null;
    static double[] Scale(double[] p, double k) => p.Select(v => v * k).ToArray();

    static ReviewView? ReadView(XElement view, List<string> folders, double k, int index)
    {
        var vp = view.Element("viewpoint");
        var cam = vp?.Element("camera");
        var pos = P3(cam?.Element("position"));
        var qe = cam?.Element("rotation")?.Element("quaternion");
        if (cam == null || pos == null || qe == null) return null;
        double[] q = [D(qe, "a"), D(qe, "b"), D(qe, "c"), D(qe, "d", 1)];
        double ql = Math.Sqrt(q.Sum(x => x * x));
        q = ql > 1e-12 ? q.Select(x => x / ql).ToArray() : [0, 0, 0, 1];
        bool ortho = ((string?)cam.Attribute("projection") ?? "").StartsWith("ortho", StringComparison.OrdinalIgnoreCase);
        double height = D(cam, "height", ortho ? 10 : Math.PI / 4);
        var v = new ReviewView
        {
            // without a guid, one made from what it is, so reading the same file again gives the same viewpoints
            Id = Guid.TryParse((string?)view.Attribute("guid"), out var g) ? g.ToString()
                : StableGuid($"{index}\u0001{(string?)view.Attribute("name")}\u0001{string.Join("/", folders)}\u0001{string.Join(",", pos.Select(F))}"),
            Name = (string?)view.Attribute("name") is { Length: > 0 } n ? n : "View",
            Folder = string.Join(" / ", folders.Where(f => f.Length > 0)),
            Camera = new ReviewCamera
            {
                Position = Scale(pos, k),
                Direction = Rotate(q, 0, 0, -1),
                Up = Rotate(q, 0, 1, 0),
                Orthographic = ortho,
                Fov = ortho ? Math.PI / 4 : Math.Clamp(height, 0.01, 3),
                Height = ortho ? height * k : 0,
                Aspect = D(cam, "aspect", 1.6) is > 0 and var a ? a : 1.6,
                Focal = D(vp, "focal", 0) * k,
            },
        };

        if (view.Element("clipplaneset") is { } cps && (string?)cps.Attribute("enabled") != "0")
        {
            bool box = (string?)cps.Attribute("mode") == "box";
            if (box)
            {
                var b = cps.Element("box")?.Element("box3f");
                var lo = P3(b?.Element("min"));
                var hi = P3(b?.Element("max"));
                var bq = cps.Element("box-rotation")?.Element("rotation")?.Element("quaternion");
                double[]? boxQ = bq == null ? null : [D(bq, "a"), D(bq, "b"), D(bq, "c"), D(bq, "d")];
                if (lo != null && hi != null)
                {
                    var (bmin, bmax, rot) = TurnedBox.FromNavisworks(Scale(lo, k), Scale(hi, k), boxQ);
                    v.Section = new ReviewSection { Mode = "box", BoxMin = bmin, BoxMax = bmax, BoxRotation = rot };
                }
            }
            else
            {
                var planes = new List<ReviewPlane>();
                foreach (var cp in cps.Element("clipplanes")?.Elements("clipplane") ?? [])
                {
                    if ((string?)cp.Attribute("state") != "enabled") continue;
                    var pe = cp.Element("plane");
                    var nn = V3(pe);
                    if (nn == null) continue;
                    double l = Math.Sqrt(nn.Sum(x => x * x));
                    if (l < 1e-12) continue;
                    nn = nn.Select(x => x / l).ToArray();
                    double d = D(pe, "distance", D(cp, "distance")) / l * k;
                    string al = ((string?)cp.Attribute("alignment") ?? "custom").ToLowerInvariant();
                    planes.Add(new ReviewPlane { Point = [nn[0] * d, nn[1] * d, nn[2] * d], Normal = nn, Alignment = Alignments.Contains(al) ? al : "custom" });
                }
                if (planes.Count > 0) v.Section = new ReviewSection { Mode = "planes", Planes = planes };
            }
        }

        foreach (var c in view.Element("comments")?.Elements("comment") ?? [])
        {
            var date = c.Element("createddate")?.Element("date");
            DateTime time = DateTime.Now;
            if (date != null)
            {
                try
                {
                    time = new DateTime((int)D(date, "year", 2000), (int)D(date, "month", 1), (int)D(date, "day", 1),
                        (int)D(date, "hour"), (int)D(date, "minute"), (int)D(date, "second"), DateTimeKind.Local);
                }
                catch (ArgumentOutOfRangeException) { }
            }
            string status = ((string?)c.Attribute("status") ?? "new").ToLowerInvariant();
            v.Comments.Add(new ReviewComment
            {
                Id = (int)D(c, "id"),
                Author = (string?)c.Element("user") ?? "",
                Body = (string?)c.Element("body") ?? "",
                Status = Statuses.Contains(status) ? status : "new",
                Time = time,
            });
        }

        // redline points are in the camera's plane: lengths only for an orthographic camera
        double rk = ortho ? k : 1;
        foreach (var r in view.Element("redlines")?.Elements() ?? [])
        {
            string colour = r.Element("colour") is { } col
                ? $"#{(int)Math.Round(Math.Clamp(D(col, "red"), 0, 1) * 255):x2}{(int)Math.Round(Math.Clamp(D(col, "green"), 0, 1) * 255):x2}{(int)Math.Round(Math.Clamp(D(col, "blue"), 0, 1) * 255):x2}"
                : "#ff0000";
            int thick = (int)Math.Clamp(D(r, "thickness", 3), 1, 20);
            ReviewRedline? Line(string kind)
            {
                var a = P2(r.Element("start"));
                var b = P2(r.Element("end"));
                return a == null || b == null ? null : new ReviewRedline { Kind = kind, Points = Scale([.. a, .. b], rk), Color = colour, Thickness = thick };
            }
            ReviewRedline? red = r.Name.LocalName switch
            {
                "rlline" => Line("line"),
                "rlarrow" => Line("arrow"),
                "rlellipse" => Line("ellipse"),
                "rlcloud" => r.Element("points")?.Elements("pos2f").SelectMany(p => new[] { D(p, "x"), D(p, "y") }).ToArray() is { Length: >= 4 } pts
                    ? new ReviewRedline { Kind = "cloud", Points = Clouds.IsBox(pts) ? Clouds.Arcs(Scale(pts, rk)) : Scale(pts, rk), Color = colour, Thickness = thick } : null,
                "rltext" => P2(r.Element("pos")) is { } tp
                    ? new ReviewRedline { Kind = "text", Points = Scale(tp, rk), Text = (string?)r.Element("text") ?? "", Color = colour, Thickness = thick } : null,
                "rltag" => P2(r.Element("pos2")) is { } tag
                    ? new ReviewRedline { Kind = "text", Points = Scale(tag, rk), Text = $"Tag {(string?)r.Attribute("id") ?? ""}".Trim(), Color = colour, Thickness = thick } : null,
                _ => null,
            };
            if (red != null) v.Redlines.Add(red);
        }
        return v;
    }
}
