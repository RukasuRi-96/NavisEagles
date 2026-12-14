using NavisEagles.Nwd.Clash;
using NavisEagles.Nwd.Compare;

namespace NavisEagles.Nwd.Tests;

/// <summary>The geometry checks behind Compare, on boxes made here.</summary>
public class CompareTests
{
    /// <summary>The 12 triangles of a box from (x0, y0, z0) to (x1, y1, z1), facing outwards.</summary>
    static float[] Box(double x0, double y0, double z0, double x1, double y1, double z1)
    {
        double[][] c = [[x0, y0, z0], [x1, y0, z0], [x0, y1, z0], [x1, y1, z0], [x0, y0, z1], [x1, y0, z1], [x0, y1, z1], [x1, y1, z1]];
        int[] tri = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
        return tri.SelectMany(i => c[i].Select(v => (float)v)).ToArray();
    }

    static TriangleSet Set(params float[][] parts) => new(parts.SelectMany(p => p).ToArray(), approximate: false);

    [Fact]
    public void OverlappingBoxesIntersect()
    {
        var a = Set(Box(0, 0, 0, 1, 1, 1));
        var b = Set(Box(0.7, 0.2, 0.2, 1.7, 0.8, 0.8));
        var (cross, distance) = TriangleSet.Proximity(a, b);
        Assert.True(cross);
        Assert.Equal(0, distance);
        // they overlap by 0.3 along x, less than any other way
        Assert.InRange(TriangleSet.OverlapDepth(a, b), 0.29, 0.31);
    }

    [Fact]
    public void BoxesApartGiveTheGap()
    {
        var a = Set(Box(0, 0, 0, 1, 1, 1));
        var b = Set(Box(1.2, 0, 0, 2, 1, 1));
        var (cross, distance) = TriangleSet.Proximity(a, b);
        Assert.False(cross);
        Assert.InRange(distance, 0.199, 0.201);
        // beyond the distance asked about, it is not worked out
        Assert.True(double.IsPositiveInfinity(TriangleSet.Proximity(a, Set(Box(5, 0, 0, 6, 1, 1)), farther: 1).Distance));
    }

    [Fact]
    public void ABoxInsideAnotherIsFoundAlthoughNoSurfacesCross()
    {
        var outer = Set(Box(0, 0, 0, 3, 3, 3));
        var inner = Set(Box(1, 1, 1, 2, 2, 2));
        Assert.False(TriangleSet.Proximity(outer, inner).Intersect);
        Assert.True(outer.Contains(1.5, 1.5, 1.5));
        Assert.True(outer.Contains(0.01, 2.9, 0.5));
        Assert.False(outer.Contains(3.5, 1.5, 1.5));
        Assert.False(outer.Contains(-1, -1, -1));
        // a T shape made of two boxes: the space under the flange, beside the web, is outside
        var tee = Set(Box(0, 0, 2, 3, 1, 2.5), Box(1.25, 0, 0, 1.75, 1, 2));
        Assert.True(tee.Contains(1.5, 0.5, 1));
        Assert.True(tee.Contains(0.2, 0.5, 2.2));
        Assert.False(tee.Contains(0.5, 0.5, 1));
    }

    [Theory]
    [InlineData(@"C:\Models\ABC-R-ARCH-L01-B2.nwc", "ABC-R-ARCH-L01-B2.rvt")]
    [InlineData("abc_r_arch_l01_b2.nwd", "ABC-R-ARCH-L01-B2")]
    [InlineData("/home/a/Block 2 MEP.ifc", "block2mep")]
    public void ModelsAreMatchedByNameWhateverTheFolderCaseOrFormat(string a, string b) =>
        Assert.Equal(ModelMatcher.Key(a), ModelMatcher.Key(b));

    [Fact]
    public void DifferentModelsKeepDifferentKeys() =>
        Assert.NotEqual(ModelMatcher.Key("ABC-R-ARCH-L01-B2.nwc"), ModelMatcher.Key("ABC-R-MECH-L01-B2.nwc"));

    static Viewpoint Camera(double avatarHeight) => new([0, 0, 0], [0, 0, 0, 1], 1.6, 0.8, 0.1, 100) { AvatarHeight = avatarHeight };

    [Fact]
    public void FileUnitsComeFromTheWalkThroughAvatar()
    {
        // the avatar is 1.8 m tall unless changed: 5.9 in a file in feet, 1800 in millimetres
        Assert.Equal(1 / 0.3048, NwdDocument.DetectUnits([Camera(1.8 / 0.3048), Camera(1.8 / 0.3048), null]), 6);
        Assert.Equal(1, NwdDocument.DetectUnits([Camera(1.8), Camera(1.75)]));
        Assert.Equal(1000, NwdDocument.DetectUnits([Camera(1800)]));
        // most cameras decide; with none, or an odd height, metres
        Assert.Equal(1 / 0.3048, NwdDocument.DetectUnits([Camera(1.8), Camera(5.9), Camera(5.9)]), 6);
        Assert.Equal(1, NwdDocument.DetectUnits([]));
        Assert.Equal(1, NwdDocument.DetectUnits([Camera(0)]));
        Assert.Equal(1, NwdDocument.DetectUnits([Camera(9)]));
    }
}
