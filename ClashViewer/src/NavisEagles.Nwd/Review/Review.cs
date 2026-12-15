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
    public int Version { get; set; } = 1;
    public List<ReviewView> Views { get; set; } = new();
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
    public double[]? BoxMin { get; set; }
    public double[]? BoxMax { get; set; }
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
    public string? FileFor(string nwdPath)
    {
        if (folder == null) return null;
        string full = Path.GetFullPath(nwdPath).ToLowerInvariant();
        string hash = Convert.ToHexString(SHA1.HashData(Encoding.UTF8.GetBytes(full)))[..10].ToLowerInvariant();
        // Windows paths: the same file whatever the case of its letters
        string stem = new string(Path.GetFileNameWithoutExtension(full).Select(c => Path.GetInvalidFileNameChars().Contains(c) ? '_' : c).ToArray());
        if (stem.Length > 60) stem = stem[..60];
        return Path.Combine(folder, "reviews", $"{stem}-{hash}.json");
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
        try { return JsonSerializer.Deserialize<ReviewFile>(bytes, Api.ViewerApi.JsonOptions) ?? new ReviewFile(); }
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
