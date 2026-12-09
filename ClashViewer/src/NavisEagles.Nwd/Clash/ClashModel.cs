namespace NavisEagles.Nwd.Clash;

public enum ClashStatus { New = 0, Active = 1, Reviewed = 2, Approved = 3, Resolved = 4 }

public sealed record ClashComment(string Author, string Body, DateTime? Time, uint Status, uint Id);

/// <summary>A saved camera. Position in metres; rotation quaternion (x, y, z, w); the camera looks down its local -Z axis with +Y up.</summary>
public sealed record Viewpoint(double[] Position, double[] Rotation, double FieldOfView)
{
    public double[] Direction => Rotate(0, 0, -1);
    public double[] Up => Rotate(0, 1, 0);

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
}

public sealed class ClashResult : ClashNode
{
    /// <summary>Sequential id across the whole file, used by the viewer.</summary>
    public int Id { get; set; }
    public ClashTest Test { get; set; } = null!;
    public ClashGroup? Group { get; set; }
    public double Distance { get; init; }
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
}

public sealed class ClashGroup : ClashNode
{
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
    public double Tolerance { get; init; }
    public uint TestType { get; init; }
    public DateTime? LastRun { get; init; }
    public uint TestStatus { get; init; }
    public List<ClashRule> Rules { get; init; } = new();
    public List<ClashNode> Children { get; } = new();
    public List<ClashResult> Results { get; } = new();

}

public sealed class ClashData
{
    public List<ClashTest> Tests { get; } = new();
    public IEnumerable<ClashResult> AllResults => Tests.SelectMany(t => t.Results);
}
