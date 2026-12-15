namespace NavisEagles.Nwd.Review;

/// <summary>
/// A section box turned to lie on a surface. Here a box is kept as its least and greatest corner along its
/// own axes, with the rotation from the model's axes to them, so each face moves on its own. Navisworks'
/// viewpoints XML keeps a box as a box along the model's axes turned about its own centre by box-rotation
/// (taken to be so: Autodesk does not describe it). A box that is not turned is the same in both.
/// </summary>
public static class TurnedBox
{
    public static (double[] Min, double[] Max, double[] Rotation) ToNavisworks(double[] min, double[] max, double[]? rot)
    {
        if (!IsTurned(rot)) return (min, max, [0, 0, 0, 1]);
        var q = Normalize(rot!);
        double[] half = [(max[0] - min[0]) / 2, (max[1] - min[1]) / 2, (max[2] - min[2]) / 2];
        var c = Rotate(q, [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]);
        return ([c[0] - half[0], c[1] - half[1], c[2] - half[2]], [c[0] + half[0], c[1] + half[1], c[2] + half[2]], q);
    }

    public static (double[] Min, double[] Max, double[]? Rotation) FromNavisworks(double[] min, double[] max, double[]? rot)
    {
        if (!IsTurned(rot)) return (min, max, null);
        var q = Normalize(rot!);
        double[] half = [(max[0] - min[0]) / 2, (max[1] - min[1]) / 2, (max[2] - min[2]) / 2];
        var c = Rotate([-q[0], -q[1], -q[2], q[3]], [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]);
        return ([c[0] - half[0], c[1] - half[1], c[2] - half[2]], [c[0] + half[0], c[1] + half[1], c[2] + half[2]], q);
    }

    /// <summary>What the box spans along the model's axes.</summary>
    public static (double[] Min, double[] Max) Extent(double[] min, double[] max, double[]? rot)
    {
        if (!IsTurned(rot)) return (min, max);
        var q = Normalize(rot!);
        double[] lo = [double.MaxValue, double.MaxValue, double.MaxValue], hi = [double.MinValue, double.MinValue, double.MinValue];
        foreach (var x in new[] { min[0], max[0] })
        foreach (var y in new[] { min[1], max[1] })
        foreach (var z in new[] { min[2], max[2] })
        {
            var p = Rotate(q, [x, y, z]);
            for (int k = 0; k < 3; k++) { lo[k] = Math.Min(lo[k], p[k]); hi[k] = Math.Max(hi[k], p[k]); }
        }
        return (lo, hi);
    }

    /// <summary>A rotation that turns anything (a zero quaternion, or one too short to mean a turn, means none).</summary>
    public static bool IsTurned(double[]? q) =>
        q is { Length: 4 } && q.All(double.IsFinite) && q.Sum(v => v * v) > 1e-12 && Math.Abs(Normalize(q)[3]) < 1 - 1e-12;

    static double[] Normalize(double[] q)
    {
        double l = Math.Sqrt(q.Sum(v => v * v));
        return l > 0 ? [q[0] / l, q[1] / l, q[2] / l, q[3] / l] : [0, 0, 0, 1];
    }

    /// <summary>v turned by the unit quaternion q (x, y, z, w).</summary>
    public static double[] Rotate(double[] q, double[] v)
    {
        double x = q[0], y = q[1], z = q[2], w = q[3];
        // t = 2 q.xyz × v; v' = v + w t + q.xyz × t
        double tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
        return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
    }
}
