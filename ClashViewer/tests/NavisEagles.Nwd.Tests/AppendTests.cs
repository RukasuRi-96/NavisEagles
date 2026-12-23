using NavisEagles.Nwd.Api;

namespace NavisEagles.Nwd.Tests;

/// <summary>Lining up an appended file with the open one by its units.</summary>
public class AppendTests
{
    static (double[] Min, double[] Max) Box(double x0, double y0, double z0, double x1, double y1, double z1) => ([x0, y0, z0], [x1, y1, z1]);

    static (double[] Min, double[] Max) Scaled((double[] Min, double[] Max) b, double k) =>
        (b.Min.Select(v => v * k).ToArray(), b.Max.Select(v => v * k).ToArray());

    // a model file in metres, away from the origin as survey coordinates are
    static readonly (double[] Min, double[] Max) Model = Box(-8800, -14000, -5, -8650, -13850, 25);

    [Theory]
    [InlineData(1)]          // metres in both
    [InlineData(1000)]       // the appended copy in millimetres
    [InlineData(1 / 0.3048)] // in feet
    [InlineData(0.001)]      // the open file in millimetres, the appended one in metres
    public void TheAppendedCopyOfAModelLinesUpByItsUnits(double k)
    {
        // the file says it is in metres either way: the shapes have to tell
        var (scale, fits) = ViewerApi.BestScale(Scaled(Model, k), Model, units: 1, sameModels: true);
        Assert.True(fits);
        Assert.InRange(scale / k, 0.999, 1.001);
    }

    [Fact]
    public void TheFileSaysItsUnitsAndTheShapesAgree()
    {
        var (scale, fits) = ViewerApi.BestScale(Scaled(Model, 1 / 0.3048), Model, units: 1 / 0.3048, sameModels: true);
        Assert.True(fits);
        Assert.InRange(scale, 1 / 0.3048 - 1e-6, 1 / 0.3048 + 1e-6);
    }

    [Fact]
    public void ASmallModelInsideTheStationLiesInIt()
    {
        var station = Box(-9000, -14500, -20, -8500, -13500, 40);
        var (scale, fits) = ViewerApi.BestScale(Scaled(Model, 1000), station, units: 1, sameModels: false);
        Assert.True(fits);
        Assert.InRange(scale, 999.9, 1000.1);
    }

    [Fact]
    public void AModelElsewhereIsSaidNotToLineUp()
    {
        var elsewhere = Box(120000, 50000, 0, 120150, 50150, 30);
        var (scale, fits) = ViewerApi.BestScale(elsewhere, Model, units: 1, sameModels: true);
        Assert.False(fits);
        Assert.Equal(1, scale);
    }
}
