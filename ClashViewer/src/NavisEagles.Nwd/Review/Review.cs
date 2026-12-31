using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace NavisEagles.Nwd.Review;

/// <summary>
/// The review of one NWD made in this program: viewpoints with their camera, section cut, markups
/// (redlines) and comments. Kept in the settings folder, never next to the NWD, and exchanged with
/// Navisworks as viewpoints XML (see <see cref="NavisXml"/>). Coordinates are in the file's own units.
/// </summary>
public sealed class ReviewFile
{
    /// <summary>2 from 0.9.0: clouds are kept as Navisworks keeps them (see <see cref="Clouds"/>).</summary>
    public int Version { get; set; } = 2;
    public List<ReviewView> Views { get; set; } = new();

    /// <summary>Brings a review saved by an earlier version up to date.</summary>
    public ReviewFile Upgrade()
    {
        if (Version < 2)
            foreach (var r in Views.SelectMany(v => v.Redlines))
                if (r.Kind == "cloud" && Clouds.IsBox(r.Points)) r.Points = Clouds.Arcs(r.Points);
        Version = Math.Max(Version, 2);
        return this;
    }
}

/// <summary>
/// Revision clouds as Navisworks keeps them: corner and bulge points taking turns, each arc running from
/// one corner through the next bulge point to the corner after it, the last arc closing the outline.
/// Versions 0.8.x kept only the four corners of the box dragged, which Navisworks drew as two large arcs.
/// </summary>
public static class Clouds
{
    /// <summary>Four corners of a box lined up with the view, as 0.8.x saved a cloud.</summary>
    public static bool IsBox(double[] p) =>
        p.Length == 8 && p[1] == p[3] && p[2] == p[4] && p[5] == p[7] && p[6] == p[0] && p[0] != p[2] && p[1] != p[5];

    /// <summary>Corner and bulge points round a closed outline: about 16 arcs, each bulging outwards by half its width.</summary>
    public static double[] Arcs(double[] outline)
    {
        int n = outline.Length / 2;
        if (n < 2) return (double[])outline.Clone();
        double area = 0, perimeter = 0;
        for (int i = 0; i < n; i++)
        {
            int j = (i + 1) % n;
            area += outline[2 * i] * outline[2 * j + 1] - outline[2 * j] * outline[2 * i + 1];
            perimeter += double.Hypot(outline[2 * j] - outline[2 * i], outline[2 * j + 1] - outline[2 * i + 1]);
        }
        if (perimeter <= 0) return (double[])outline.Clone();
        double target = perimeter / 16, turn = area >= 0 ? 1 : -1;
        var o = new List<double>();
        for (int i = 0; i < n; i++)
        {
            int j = (i + 1) % n;
            double ax = outline[2 * i], ay = outline[2 * i + 1], bx = outline[2 * j], by = outline[2 * j + 1];
            double len = double.Hypot(bx - ax, by - ay);
            if (len <= perimeter * 1e-9) continue;
            int m = Math.Max(1, (int)Math.Round(len / target, MidpointRounding.AwayFromZero));
            double ux = (bx - ax) / len, uy = (by - ay) / len, nx = uy * turn, ny = -ux * turn, bulge = len / m / 2;
            for (int k = 0; k < m; k++)
            {
                o.Add(ax + (bx - ax) * k / m); o.Add(ay + (by - ay) * k / m);
                double t = (k + 0.5) / m;
                o.Add(ax + (bx - ax) * t + nx * bulge); o.Add(ay + (by - ay) * t + ny * bulge);
            }
        }
        return o.ToArray();
    }
}

public sealed class ReviewView
{
    /// <summary>A GUID; also the viewpoint's guid in the XML, so importing the same viewpoint twice does not copy it.</summary>
    public string Id { get; set; } = Guid.NewGuid().ToString();
    public string Name { get; set; } = "View";
    /// <summary>Folder path in Navisworks' Saved Viewpoints, " / " between folders; empty for none.</summary>
    public string Folder { get; set; } = "";
    public DateTime Created { get; set; } = DateTime.Now;
    /// <summary>What it was made from, such as a clash ("Clash12 · Walls vs Ducts"); shown only here.</summary>
    public string? Source { get; set; }
    public ReviewCamera Camera { get; set; } = new();
    public ReviewSection? Section { get; set; }
    public List<ReviewRedline> Redlines { get; set; } = new();
    public List<ReviewComment> Comments { get; set; } = new();
}

public sealed class ReviewCamera
{
    public double[] Position { get; set; } = [0, 0, 0];
    public double[] Direction { get; set; } = [0, 0, -1];
    public double[] Up { get; set; } = [0, 1, 0];
    public bool Orthographic { get; set; }
    /// <summary>Vertical field of view in radians (perspective).</summary>
    public double Fov { get; set; } = Math.PI / 4;
    /// <summary>Height of the view in the file's units (orthographic).</summary>
    public double Height { get; set; } = 10;
    /// <summary>Width / height of the view the markups were drawn on.</summary>
    public double Aspect { get; set; } = 1.6;
    /// <summary>How far ahead the view turns around (Navisworks' focal distance); 0 when not known.</summary>
    public double Focal { get; set; }
}

public sealed class ReviewSection
{
    /// <summary>"planes" or "box".</summary>
    public string Mode { get; set; } = "planes";
    public List<ReviewPlane> Planes { get; set; } = new();
    /// <summary>The box: its least and greatest corner along its own axes (the model's, unless turned).</summary>
    public double[]? BoxMin { get; set; }
    public double[]? BoxMax { get; set; }
    /// <summary>A box turned to lie on a surface: the rotation (quaternion x, y, z, w) from the model's axes to its own; null when not turned.</summary>
    public double[]? BoxRotation { get; set; }
}

public sealed class ReviewPlane
{
    /// <summary>A point on the plane.</summary>
    public double[] Point { get; set; } = [0, 0, 0];
    /// <summary>Points to the side that is kept.</summary>
    public double[] Normal { get; set; } = [0, 0, -1];
    public bool Enabled { get; set; } = true;
    /// <summary>top, bottom, front, back, left, right, view, surface or custom (as Navisworks names them).</summary>
    public string Alignment { get; set; } = "custom";
}

public sealed class ReviewRedline
{
    /// <summary>line, arrow, ellipse, cloud, freehand or text.</summary>
    public string Kind { get; set; } = "line";
    /// <summary>x, y pairs in the camera's own plane, as the markups saved in an NWD (see <see cref="Views.Redline"/>).</summary>
    public double[] Points { get; set; } = [];
    public string? Text { get; set; }
    /// <summary>#rrggbb.</summary>
    public string Color { get; set; } = "#ff0000";
    public int Thickness { get; set; } = 3;
}

public sealed class ReviewComment
{
    public int Id { get; set; }
    public string Author { get; set; } = "";
    public string Body { get; set; } = "";
    /// <summary>new, active, approved or resolved (Navisworks' comment statuses).</summary>
    public string Status { get; set; } = "new";
    public DateTime Time { get; set; } = DateTime.Now;
}

/// <summary>Keeps each NWD's review in a JSON file of its own in the settings folder (in memory when there is none).</summary>
public sealed class ReviewStore(string? folder)
{
    readonly Dictionary<string, byte[]> memory = new(StringComparer.OrdinalIgnoreCase);
    readonly object gate = new();

    /// <summary>The file a review of this NWD is kept in: its name and a hash of its full path.</summary>
    public string? FileFor(string nwdPath) => folder == null ? null : PathFor(folder, nwdPath, ".json");

    /// <summary>A file kept for this NWD in the settings folder: its name and a hash of its full path, then <paramref name="ending"/>.</summary>
    internal static string PathFor(string folder, string nwdPath, string ending)
    {
        string full = Path.GetFullPath(nwdPath).ToLowerInvariant();
        string hash = Convert.ToHexString(SHA1.HashData(Encoding.UTF8.GetBytes(full)))[..10].ToLowerInvariant();
        // Windows paths: the same file whatever the case of its letters
        string stem = new string(Path.GetFileNameWithoutExtension(full).Select(c => Path.GetInvalidFileNameChars().Contains(c) ? '_' : c).ToArray());
        if (stem.Length > 60) stem = stem[..60];
        return Path.Combine(folder, "reviews", $"{stem}-{hash}{ending}");
    }

    public ReviewFile Load(string nwdPath)
    {
        byte[]? bytes;
        lock (gate)
        {
            var f = FileFor(nwdPath);
            if (f == null) bytes = memory.GetValueOrDefault(nwdPath);
            else
            {
                try { bytes = File.Exists(f) ? File.ReadAllBytes(f) : null; }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException) { bytes = null; }
            }
        }
        if (bytes == null) return new ReviewFile();
        try
        {
            var r = JsonSerializer.Deserialize<ReviewFile>(bytes, Api.ViewerApi.JsonOptions);
            return r == null ? new ReviewFile() : r.Upgrade();
        }
        catch (JsonException) { return new ReviewFile(); }
    }

    public void Save(string nwdPath, ReviewFile review)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(review, Api.ViewerApi.JsonOptions);
        lock (gate)
        {
            var f = FileFor(nwdPath);
            if (f == null) { memory[nwdPath] = bytes; return; }
            Directory.CreateDirectory(Path.GetDirectoryName(f)!);
            // write next to it first, so a crash half-way leaves the last good copy
            string tmp = f + ".tmp";
            File.WriteAllBytes(tmp, bytes);
            File.Move(tmp, f, overwrite: true);
        }
    }
}
