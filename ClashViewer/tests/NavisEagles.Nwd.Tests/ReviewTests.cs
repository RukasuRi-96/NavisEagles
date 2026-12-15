using System.Text;
using System.Xml.Linq;
using NavisEagles.Nwd.Review;

namespace NavisEagles.Nwd.Tests;

/// <summary>The review: Navisworks viewpoints XML written and read back, and the review kept per NWD.</summary>
public class ReviewTests
{
    static ReviewView Sample() => new()
    {
        Id = "6f1b2c3d-0000-4000-8000-000000000001",
        Name = "Duct through beam",
        Folder = "Level 2 / Ducts",
        Source = "Clash12",
        Camera = new ReviewCamera
        {
            Position = [10, 20, 5], Direction = [1, 1, -0.5], Up = [0, 0, 1], Fov = 0.9, Aspect = 1.5, Focal = 7,
        },
        Section = new ReviewSection
        {
            Mode = "planes",
            Planes = [new ReviewPlane { Point = [0, 0, 3.5], Normal = [0, 0, -1], Alignment = "top" }, new ReviewPlane { Point = [12, 0, 0], Normal = [1, 0, 0], Enabled = false }],
        },
        Redlines =
        [
            new ReviewRedline { Kind = "cloud", Points = [-0.1, -0.1, 0.1, -0.1, 0.1, 0.1, -0.1, 0.1], Color = "#ff0000", Thickness = 3 },
            new ReviewRedline { Kind = "arrow", Points = [0.3, 0.2, 0.05, 0.02], Color = "#1565c0", Thickness = 2 },
            new ReviewRedline { Kind = "text", Points = [0.2, 0.25], Text = "Move the duct up 150 & check <hangers>", Color = "#000000", Thickness = 1 },
            new ReviewRedline { Kind = "freehand", Points = [0, 0, 0.01, 0.02, 0.02, 0.03, 0.04, 0.03], Color = "#00ff00", Thickness = 4 },
        ],
        Comments =
        [
            new ReviewComment { Author = "A. Engineer", Body = "Duct clashes with the beam.", Status = "active", Time = new DateTime(2026, 12, 14, 9, 30, 5) },
            new ReviewComment { Author = "B. Checker", Body = "Agreed, raise it.", Status = "approved", Time = new DateTime(2026, 12, 15, 16, 2, 0) },
        ],
    };

    [Fact]
    public void QuaternionTurnsTheDefaultCameraToLookAlongTheDirection()
    {
        foreach (double[] dir in new[] { new[] { 1.0, 1, -0.5 }, [0, 0, -1], [0, 0, 1], [-1, 0, 0], [0.2, -3, 0.1] })
        {
            var q = NavisXml.Quaternion(dir, [0, 0, 1]);
            var d = NavisXml.Rotate(q, 0, 0, -1);
            double l = Math.Sqrt(dir.Sum(v => v * v));
            for (int i = 0; i < 3; i++) Assert.Equal(dir[i] / l, d[i], 6);
            var up = NavisXml.Rotate(q, 0, 1, 0);
            // up stays square to the direction, and leans up unless looking straight up or down
            Assert.Equal(0, up[0] * d[0] + up[1] * d[1] + up[2] * d[2], 6);
            if (Math.Abs(d[2]) < 0.99) Assert.True(up[2] > 0);
        }
        // looking down -Z with +Y up is no turn at all
        var id = NavisXml.Quaternion([0, 0, -1], [0, 1, 0]);
        Assert.Equal(1, Math.Abs(id[3]), 9);
    }

    [Fact]
    public void WritesNavisworksViewpointsXml()
    {
        var xml = NavisXml.Write([Sample()], 1 / 0.3048, "Block 2.nwd", [0, 0, 0], [100, 50, 20]);
        var doc = XDocument.Parse(Encoding.UTF8.GetString(xml));
        var root = doc.Root!;
        Assert.Equal("exchange", root.Name.LocalName);
        Assert.Equal("ft", (string?)root.Attribute("units"));
        // the schema address Navisworks writes itself: with another one, Navisworks refuses the file
        XNamespace xsi = "http://www.w3.org/2001/XMLSchema-instance";
        Assert.Equal("http://download.autodesk.com/us/navisworks/schemas/nw-exchange-12.0.xsd", (string?)root.Attribute(xsi + "noNamespaceSchemaLocation"));
        // numbers with ten decimals, as Navisworks writes them
        Assert.Matches(@"^-?\d+\.\d{10}$", (string)root.Descendants("pos3f").First().Attribute("x")!);
        var top = root.Element("viewpoints")!.Element("viewfolder")!;
        Assert.Equal(NavisXml.RootFolder, (string?)top.Attribute("name"));
        // the view's own folders under ours
        var view = top.Element("viewfolder")!.Element("viewfolder")!.Element("view")!;
        Assert.Equal("Duct through beam", (string?)view.Attribute("name"));
        Assert.Equal("6f1b2c3d-0000-4000-8000-000000000001", (string?)view.Attribute("guid"));
        // in the order the schema asks for
        Assert.Equal(["viewpoint", "clipplaneset", "comments", "redlines"], view.Elements().Select(e => e.Name.LocalName));
        var cam = view.Element("viewpoint")!.Element("camera")!;
        Assert.Equal("persp", (string?)cam.Attribute("projection"));
        Assert.Equal(0.9, (double)cam.Attribute("height")!, 9);

        var set = view.Element("clipplaneset")!;
        Assert.Equal("planes", (string?)set.Attribute("mode"));
        Assert.Equal("1", (string?)set.Attribute("enabled"));
        var planes = set.Element("clipplanes")!.Elements("clipplane").ToList();
        Assert.Equal(6, planes.Count);
        Assert.Equal(["enabled", "disabled", "default", "default", "default", "default"], planes.Select(p => (string?)p.Attribute("state")));
        // the top plane: n = (0, 0, -1) and n·x = d through z = 3.5
        var p0 = planes[0].Element("plane")!;
        Assert.Equal(-3.5, (double)p0.Attribute("distance")!, 9);
        Assert.Equal(-1, (double)p0.Element("vec3f")!.Attribute("z")!, 9);

        var comments = view.Element("comments")!.Elements("comment").ToList();
        Assert.Equal(["1", "2"], comments.Select(c => (string?)c.Attribute("id")));
        Assert.Equal("active", (string?)comments[0].Attribute("status"));
        Assert.Equal("A. Engineer", (string?)comments[0].Element("user"));
        Assert.Equal("30", (string?)comments[0].Element("createddate")!.Element("date")!.Attribute("minute"));

        var red = view.Element("redlines")!.Elements().Select(e => e.Name.LocalName).ToList();
        // the freehand stroke of four points becomes three lines
        Assert.Equal(["rlcloud", "rlarrow", "rltext", "rlline", "rlline", "rlline"], red);
        Assert.Equal("Move the duct up 150 & check <hangers>", (string?)view.Element("redlines")!.Element("rltext")!.Element("text"));
        Assert.Equal(0.0823529412, (double)view.Element("redlines")!.Element("rlarrow")!.Element("colour")!.Attribute("red")!, 6);
    }

    [Fact]
    public void ReadsBackWhatItWrote()
    {
        var a = Sample();
        var xml = NavisXml.Write([a], 1, "Block 2.nwd");
        var b = Assert.Single(NavisXml.Read(xml, 1));
        Assert.Equal(a.Id, b.Id);
        Assert.Equal(a.Name, b.Name);
        Assert.Equal("Level 2 / Ducts", b.Folder);   // our own top folder is left out
        double l = Math.Sqrt(a.Camera.Direction.Sum(v => v * v));
        for (int i = 0; i < 3; i++)
        {
            Assert.Equal(a.Camera.Position[i], b.Camera.Position[i], 6);
            Assert.Equal(a.Camera.Direction[i] / l, b.Camera.Direction[i], 6);
        }
        Assert.Equal(0.9, b.Camera.Fov, 6);
        Assert.False(b.Camera.Orthographic);
        // only the enabled plane is kept
        var plane = Assert.Single(b.Section!.Planes);
        Assert.Equal(3.5, plane.Point[2], 6);
        Assert.Equal(-1, plane.Normal[2], 6);
        Assert.Equal(["active", "approved"], b.Comments.Select(c => c.Status));
        Assert.Equal("Agreed, raise it.", b.Comments[1].Body);
        Assert.Equal(new DateTime(2026, 12, 15, 16, 2, 0), b.Comments[1].Time);
        Assert.Equal(["cloud", "arrow", "text", "line", "line", "line"], b.Redlines.Select(r => r.Kind));
        Assert.Equal(a.Redlines[0].Points, b.Redlines[0].Points);
        Assert.Equal("#1565c0", b.Redlines[1].Color);
        Assert.Equal(a.Redlines[2].Text, b.Redlines[2].Text);
    }

    [Fact]
    public void ReadsAnotherFilesUnitsIntoThisFiles()
    {
        // written in metres, read into a file in feet: lengths grow by 3.28; redlines of a perspective view do not change
        var box = new ReviewView
        {
            Name = "Box",
            Camera = new ReviewCamera { Position = [1, 2, 3], Direction = [0, 0, -1], Up = [0, 1, 0], Orthographic = true, Height = 10 },
            Section = new ReviewSection { Mode = "box", BoxMin = [0, 0, 0], BoxMax = [1, 2, 3] },
            Redlines = [new ReviewRedline { Kind = "line", Points = [0, 0, 1, 1] }],
        };
        var xml = NavisXml.Write([box], 1, "x.nwd");
        var b = Assert.Single(NavisXml.Read(xml, 1 / 0.3048));
        Assert.True(b.Camera.Orthographic);
        Assert.Equal(10 / 0.3048, b.Camera.Height, 6);
        Assert.Equal(2 / 0.3048, b.Camera.Position[1], 6);
        Assert.Equal("box", b.Section!.Mode);
        Assert.Equal(3 / 0.3048, b.Section.BoxMax![2], 6);
        // an orthographic view's markups are lengths too
        Assert.Equal(1 / 0.3048, b.Redlines[0].Points[2], 6);
    }

    [Fact]
    public void ReadsAViewpointsFileWrittenByNavisworks()
    {
        // the layout Navisworks writes, with a folder, an animation and a view with no camera that is skipped
        const string xml = """
            <?xml version="1.0" encoding="UTF-8" ?>
            <exchange xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" units="mm" filename="a.nwd" filepath="C:\x">
              <viewpoints>
                <viewfolder name="Coordination" guid="0d1c7c2e-1111-4111-8111-111111111111">
                  <view name="North core" guid="0d1c7c2e-2222-4222-8222-222222222222">
                    <viewpoint tool="none" render="shaded" lighting="headlight" focal="5000" linear="1000" angular="0.7853981634">
                      <camera projection="persp" near="10" far="100000" aspect="1.6" height="0.7853981634">
                        <position><pos3f x="1000" y="2000" z="3000"/></position>
                        <rotation><quaternion a="0" b="0" c="0" d="1"/></rotation>
                      </camera>
                      <up><vec3f x="0" y="0" z="1"/></up>
                    </viewpoint>
                    <clipplaneset linked="0" current="0" mode="planes" enabled="1">
                      <range><box3f><min><pos3f x="0" y="0" z="0"/></min><max><pos3f x="1" y="1" z="1"/></max></box3f></range>
                      <clipplanes>
                        <clipplane state="enabled" distance="-2500" alignment="top"><plane distance="-2500"><vec3f x="0" y="0" z="-1"/></plane></clipplane>
                        <clipplane state="default" distance="0" alignment="bottom"><plane distance="0"><vec3f x="0" y="0" z="1"/></plane></clipplane>
                      </clipplanes>
                    </clipplaneset>
                    <comments>
                      <comment id="7" status="resolved"><user>X</user><body>Done</body><createddate><date year="2026" month="3" day="4" hour="5" minute="6" second="7"/></createddate></comment>
                    </comments>
                  </view>
                  <view name="Broken"><viewpoint/></view>
                </viewfolder>
              </viewpoints>
            </exchange>
            """;
        var v = Assert.Single(NavisXml.Read(Encoding.UTF8.GetBytes(xml.Trim()), 1));
        Assert.Equal("Coordination", v.Folder);
        Assert.Equal(1, v.Camera.Position[0], 9);
        Assert.Equal(-1, v.Camera.Direction[2], 9);
        Assert.Equal(5, v.Camera.Focal, 9);
        var p = Assert.Single(v.Section!.Planes);
        Assert.Equal(2.5, p.Point[2], 9);
        Assert.Equal("top", p.Alignment);
        Assert.Equal("resolved", Assert.Single(v.Comments).Status);
    }

    [Fact]
    public void RefusesFilesThatAreNotViewpoints()
    {
        Assert.Throws<InvalidDataException>(() => NavisXml.Read("not xml"u8.ToArray(), 1));
        Assert.Throws<InvalidDataException>(() => NavisXml.Read("<other/>"u8.ToArray(), 1));
        Assert.Throws<InvalidDataException>(() => NavisXml.Read("<exchange><batchtest/></exchange>"u8.ToArray(), 1));
    }

    [Fact]
    public void KeepsEachFilesReviewApart()
    {
        string dir = Path.Combine(Path.GetTempPath(), "cv-review-" + Guid.NewGuid().ToString("N"));
        try
        {
            var store = new ReviewStore(dir);
            string a = Path.Combine(dir, "a", "Block 2.nwd");
            store.Save(a, new ReviewFile { Views = [Sample()] });
            Assert.Single(store.Load(a).Views);
            Assert.Single(store.Load(Path.Combine(dir, "A", "block 2.NWD")).Views);   // Windows paths: case does not matter
            Assert.Empty(store.Load(Path.Combine(dir, "b", "Block 2.nwd")).Views);   // same name, another folder
            Assert.StartsWith("block 2-", Path.GetFileName(store.FileFor(a)));
            var back = store.Load(a).Views[0];
            Assert.Equal("Duct through beam", back.Name);
            Assert.Equal(4, back.Redlines.Count);
            Assert.Equal("top", back.Section!.Planes[0].Alignment);
        }
        finally
        {
            if (Directory.Exists(dir)) Directory.Delete(dir, true);
        }
    }
}
