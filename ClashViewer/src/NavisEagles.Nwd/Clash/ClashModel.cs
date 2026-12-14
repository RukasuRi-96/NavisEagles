namespace NavisEagles.Nwd.Clash;

public enum ClashStatus { New = 0, Active = 1, Reviewed = 2, Approved = 3, Resolved = 4 }

/// <summary>Clash priority (Navisworks 2026 and later). Values as Navisworks numbers them.</summary>
public enum ClashPriority { NotSet = 0, High = 1, Medium = 2, Low = 3 }

public sealed record ClashComment(string Author, string Body, DateTime? Time, uint Status, uint Id);

public enum Projection { Perspective, Orthographic }

/// <summary>
/// A saved Navisworks camera. Position in metres; rotation quaternion (x, y, z, w); the camera looks
/// down its local -Z axis with +Y up. <see cref="HeightField"/> is the vertical field of view in radians
/// for a perspective camera and the height of the view in metres for an orthographic one.
/// Redlines are stored in the camera's own x/y coordinates (see <see cref="Views.Redline"/>).
/// </summary>
public sealed record Viewpoint(double[] Position, double[] Rotation, double AspectRatio, double HeightField, double Near, double Far)
{
    /// <summary>Height of the walk-through avatar, in the file's units (1.8 m unless changed); 0 when not read.</summary>
    public double AvatarHeight { get; init; }

    /// <summary>
    /// The file has no flag for this that we know of. Perspective cameras store an angle (under π)
    /// and automatic clipping distances whose ratio is large; orthographic ones store a height.
    /// </summary>
    public Projection Projection =>
        HeightField is > 0 and < 3.0 && Near > 0 && Far > 50 * Near ? Projection.Perspective : Projection.Orthographic;

    /// <summary>Vertical field of view in radians; for an orthographic camera, an equivalent 45°.</summary>
    public double FieldOfView => Projection == Projection.Perspective ? HeightField : Math.PI / 4;

    /// <summary>Height of the view in metres (orthographic cameras); 0 for perspective ones.</summary>
    public double ViewHeight => Projection == Projection.Orthographic ? HeightField : 0;

    public double[] Direction => Rotate(0, 0, -1);
    public double[] Up => Rotate(0, 1, 0);
    public double[] Right => Rotate(1, 0, 0);

    double[] Rotate(double vx, double vy, double vz)
    {
        double x = Rotation[0], y = Rotation[1], z = Rotation[2], w = Rotation[3];
        double tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
        return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
    }
}

/// <summary>One side of a clash: the selected object (Comp) and the piece of geometry that clashed (Leaf).
/// Both are 0-based selection tree node indices, or -1.</summary>
public sealed record ClashItemRef(int Leaf, int Comp)
{
    /// <summary>The node to show for this item: the selected object when known, else the geometry.</summary>
    public int Node => Comp >= 0 ? Comp : Leaf;
}

public abstract class ClashNode
{
    public required string Name { get; init; }
    public required Guid Guid { get; init; }
    public List<ClashComment> Comments { get; init; } = new();
    public Viewpoint? Viewpoint { get; set; }
    /// <summary>A status name typed in Navisworks (e.g. "Pending Confirmation"), in place of the built-in ones; "" if none.</summary>
    public string CustomStatus { get; set; } = "";
}

public sealed class ClashResult : ClashNode
{
    /// <summary>Sequential id across the whole file, used by the viewer.</summary>
    public int Id { get; set; }
    public ClashTest Test { get; set; } = null!;
    public ClashGroup? Group { get; set; }
    /// <summary>Penetration (negative) or clearance distance, in metres.</summary>
    public double Distance { get; set; }
    public required ClashItemRef Item1 { get; init; }
    public required ClashItemRef Item2 { get; init; }
    public required double[] Point { get; init; }
    public required double[] Point2 { get; init; }
    public required double[] BoxMin { get; init; }
    public required double[] BoxMax { get; init; }
    public DateTime? Found { get; init; }
    public ClashStatus Status { get; init; }
    public string ApprovedBy { get; init; } = "";
    public DateTime? Approved { get; init; }
    public DateTime? Resolved { get; init; }
    public string AssignedTo { get; init; } = "";
    /// <summary>The clash's description, as typed in Navisworks; empty if none.</summary>
    public string Description { get; init; } = "";
}

public sealed class ClashGroup : ClashNode
{
    /// <summary>The priority given to the group in Navisworks; <see cref="ClashPriority.NotSet"/> if none.</summary>
    public ClashPriority Priority { get; set; }
    public List<ClashNode> Children { get; } = new();
}

public sealed class ClashRule
{
    public required string Description { get; init; }
    public bool Enabled { get; init; }
}

public sealed class ClashTest : ClashNode
{
    public string SelectionA { get; init; } = "";
    public string SelectionB { get; init; } = "";
    /// <summary>In metres.</summary>
    public double Tolerance { get; set; }
    public uint TestType { get; init; }
    public DateTime? LastRun { get; init; }
    public uint TestStatus { get; init; }
    public List<ClashRule> Rules { get; init; } = new();
    public List<ClashNode> Children { get; } = new();
    public List<ClashResult> Results { get; } = new();
    /// <summary>Names of the test folders (Navisworks 2027) the test is in, outermost first; empty if none.</summary>
    public IReadOnlyList<string> Folders { get; set; } = [];
    /// <summary>The folders as one label, e.g. "Station / MEP"; "" if none.</summary>
    public string FolderPath => string.Join(" / ", Folders);
}

public sealed class ClashData
{
    public List<ClashTest> Tests { get; } = new();
    public IEnumerable<ClashResult> AllResults => Tests.SelectMany(t => t.Results);
    public bool HasFolders => Tests.Any(t => t.Folders.Count > 0);
    /// <summary>Set when part of the clash data could not be read: the tests before that point are kept.</summary>
    public string? Warning { get; set; }
}
