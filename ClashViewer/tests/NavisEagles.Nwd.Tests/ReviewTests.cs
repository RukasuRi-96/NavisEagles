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
        // the cloud's box goes out as the arcs Navisworks draws
        var arcs = Clouds.Arcs(a.Redlines[0].Points);
        Assert.Equal(arcs.Length, b.Redlines[0].Points.Length);
        for (int i = 0; i < arcs.Length; i++) Assert.Equal(arcs[i], b.Redlines[0].Points[i], 6);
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

    /// <summary>A small viewpoints XML as Navisworks writes it, in feet, with every kind of markup and comment status.</summary>
    const string NavisworksFeet = """
        <?xml version="1.0" encoding="UTF-8" ?>
        <exchange xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="http://download.autodesk.com/us/navisworks/schemas/nw-exchange-12.0.xsd" units="ft" filename="b.nwd" filepath="C:\y">
          <viewpoints>
            <viewfolder name="Round 2" guid="5a0b6f1e-1111-4111-8111-111111111111">
              <viewfolder name="Level 1">
                <view name="Plan">
                  <viewpoint tool="none" render="shaded" lighting="headlight" focal="10" linear="1" angular="0.78">
                    <camera projection="orthographic" near="1" far="1000" aspect="2" height="32.8084">
                      <position><pos3f x="3.28084" y="6.56168" z="328.084"/></position>
                      <rotation><quaternion a="0" b="0" c="0" d="1"/></rotation>
                    </camera>
                  </viewpoint>
                  <clipplaneset linked="0" current="0" mode="box" enabled="1">
                    <range><box3f><min><pos3f x="0" y="0" z="0"/></min><max><pos3f x="1" y="1" z="1"/></max></box3f></range>
                    <box><box3f><min><pos3f x="0" y="0" z="0"/></min><max><pos3f x="32.8084" y="65.6168" z="9.84252"/></max></box3f></box>
                    <box-rotation><rotation><quaternion a="0" b="0" c="0" d="1"/></rotation></box-rotation>
                  </clipplaneset>
                  <comments>
                    <comment id="1" status="new"><user>A</user><body>Move the duct</body><createddate><date year="2026" month="12" day="1" hour="9" minute="0" second="0"/></createddate></comment>
                    <comment id="2" status="active"><user>B</user><body>Working on it</body></comment>
                    <comment id="3" status="approved"><user>C</user><body>Agreed</body></comment>
                    <comment id="4" status="resolved"><user>D</user><body>Done</body></comment>
                  </comments>
                  <redlines>
                    <rlline thickness="2"><colour red="1" green="0" blue="0"/><start><pos2f x="0" y="0"/></start><end><pos2f x="3.28084" y="0"/></end></rlline>
                    <rlarrow thickness="2"><colour red="0" green="0" blue="1"/><start><pos2f x="0" y="0"/></start><end><pos2f x="0" y="3.28084"/></end></rlarrow>
                    <rlellipse thickness="2"><colour red="0" green="1" blue="0"/><start><pos2f x="-3.28084" y="-3.28084"/></start><end><pos2f x="3.28084" y="3.28084"/></end></rlellipse>
                    <rlcloud thickness="3"><colour red="1" green="0" blue="0"/><points><pos2f x="0" y="0"/><pos2f x="3.28084" y="0"/><pos2f x="3.28084" y="3.28084"/><pos2f x="0" y="3.28084"/></points></rlcloud>
                    <rltext thickness="1"><colour red="0" green="0" blue="0"/><pos><pos2f x="6.56168" y="0"/></pos><text>See detail</text></rltext>
                    <rltag thickness="1" id="1" commentid="1"><colour red="1" green="0" blue="0"/><pos1><pos2f x="0" y="0"/></pos1><pos2><pos2f x="3.28084" y="3.28084"/></pos2><pos3d><pos3f x="0" y="0" z="0"/></pos3d></rltag>
                  </redlines>
                </view>
              </viewfolder>
            </viewfolder>
          </viewpoints>
        </exchange>
        """;

    [Fact]
    public void ReadsEveryMarkupAndCommentStatusOfANavisworksExport()
    {
        var v = Assert.Single(NavisXml.Read(NavisworksFeet.Trim(), 1));   // into a file in metres
        Assert.Equal("Round 2 / Level 1", v.Folder);
        Assert.Equal([1.0, 2, 100], v.Camera.Position.Select(x => Math.Round(x, 4)).ToArray());
        Assert.True(v.Camera.Orthographic);
        Assert.Equal(10, v.Camera.Height, 4);
        Assert.Equal("box", v.Section!.Mode);
        Assert.Equal([10.0, 20, 3], v.Section.BoxMax!.Select(x => Math.Round(x, 4)).ToArray());
        Assert.Equal(["new", "active", "approved", "resolved"], v.Comments.Select(c => c.Status).ToArray());
        Assert.Equal(["A", "B", "C", "D"], v.Comments.Select(c => c.Author).ToArray());
        Assert.Equal(new DateTime(2026, 12, 1, 9, 0, 0), v.Comments[0].Time);
        Assert.Equal(["line", "arrow", "ellipse", "cloud", "text", "text"], v.Redlines.Select(r => r.Kind).ToArray());
        // an orthographic camera's markups are lengths in its plane: feet to metres too
        Assert.Equal(1, v.Redlines[0].Points[2], 4);
        Assert.Equal("#0000ff", v.Redlines[1].Color);
        Assert.Equal("See detail", v.Redlines[4].Text);
        Assert.Equal("Tag 1", v.Redlines[5].Text);
        // no guid: the same id each time the file is read, so loading it again finds the same viewpoints
        Assert.Equal(v.Id, NavisXml.Read(NavisworksFeet.Trim(), 1)[0].Id);
    }

    [Fact]
    public void ReadsXmlInAnyEncodingAndWithANamespace()
    {
        string xml = NavisworksFeet.Trim().Replace("Move the duct", "Déplacer la gaine");
        var utf16 = Encoding.Unicode.GetPreamble().Concat(Encoding.Unicode.GetBytes(xml.Replace("UTF-8", "UTF-16"))).ToArray();
        var utf16NoMark = Encoding.Unicode.GetBytes(xml.Replace("UTF-8", "UTF-16"));
        var utf8Mark = Encoding.UTF8.GetPreamble().Concat(Encoding.UTF8.GetBytes(xml)).ToArray();
        var latin1 = Encoding.Latin1.GetBytes(xml.Replace("UTF-8", "ISO-8859-1"));
        foreach (var bytes in new[] { utf16, utf16NoMark, utf8Mark, latin1 })
            Assert.Equal("Déplacer la gaine", Assert.Single(NavisXml.Read(bytes, 1)).Comments[0].Body);
        // the encoding named in the declaration is not used again on text already read
        Assert.Single(NavisXml.Read(xml.Replace("UTF-8", "UTF-16"), 1));
        // a namespace added by a tool the file passed through
        Assert.Single(NavisXml.Read(xml.Replace("<exchange ", "<exchange xmlns=\"urn:x\" "), 1));
    }

    [Fact]
    public void SaysWhatAnXmlFileHoldsWhenItHasNoViewpoints()
    {
        string Why(string xml) => Assert.Throws<InvalidDataException>(() => NavisXml.Read(xml, 1)).Message;
        Assert.Contains("clash tests", Why("<exchange><batchtest name=\"t\"/></exchange>"));
        Assert.Contains("selection sets", Why("<exchange><selectionsets/></exchange>"));
        Assert.Contains("BCF", Why("<Markup/>"));
        Assert.Contains("Export Viewpoints", Why("<other/>"));
        Assert.Contains("not a valid XML", Why("not xml"));
    }

    [Fact]
    public void KeepsTheXmlFilesLoadedForEachNwd()
    {
        string dir = Path.Combine(Path.GetTempPath(), "cv-xml-" + Guid.NewGuid().ToString("N"));
        try
        {
            string a = Path.Combine(dir, "a", "Block 2.nwd"), b = Path.Combine(dir, "b", "Block 2.nwd");
            var store = new LoadedXmlStore(dir);
            var first = store.Add(a, "round 1.xml", "<exchange/>", out bool r1);
            var second = store.Add(a, "round 2.xml", "<exchange/>", out _);
            Assert.False(r1);
            Assert.Equal((1, 2), (first.No, second.No));
            // the same name again replaces it (updated comments) and keeps its number
            var again = store.Add(a, "ROUND 1.xml", "<exchange><viewpoints/></exchange>", out bool r2);
            Assert.True(r2);
            Assert.Equal(1, again.No);
            var list = new LoadedXmlStore(dir).Load(Path.Combine(dir, "A", "block 2.NWD"));   // kept, whatever the case of the path
            Assert.Equal(["ROUND 1.xml", "round 2.xml"], list.Files.Select(f => f.Name).ToArray());
            Assert.Contains("viewpoints", list.Files[0].Xml);
            Assert.Empty(store.Load(b).Files);   // same name, another folder
            Assert.True(store.Remove(a, 1));
            Assert.False(store.Remove(a, 1));
            // a number is never used twice, so a viewpoint id kept in a progress file cannot point at another file
            Assert.Equal(3, store.Add(a, "round 3.xml", "<exchange/>", out _).No);
            Assert.Equal(["round 2.xml", "round 3.xml"], store.Load(a).Files.Select(f => f.Name).ToArray());
            // with no settings folder, kept while the program runs
            var mem = new LoadedXmlStore(null);
            mem.Add(a, "x.xml", "<exchange/>", out _);
            Assert.Single(mem.Load(a).Files);
        }
        finally
        {
            if (Directory.Exists(dir)) Directory.Delete(dir, true);
        }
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

    [Fact]
    public void CloudIsArcsRoundTheBoxBulgingOutwards()
    {
        double[] box = [-0.1, -0.1, 0.1, -0.1, 0.1, 0.1, -0.1, 0.1];
        Assert.True(Clouds.IsBox(box));
        var p = Clouds.Arcs(box);
        Assert.Equal(16 * 4, p.Length);   // 16 arcs: a corner and a bulge point each
        Assert.False(Clouds.IsBox(p));
        int n = p.Length / 4;
        for (int i = 0; i < n; i++)
        {
            double ax = p[4 * i], ay = p[4 * i + 1], mx = p[4 * i + 2], my = p[4 * i + 3];
            double bx = p[(4 * i + 4) % p.Length], by = p[(4 * i + 5) % p.Length];
            // the bulge point is as far from both corners (on the arc's middle), and outside the box
            Assert.Equal(double.Hypot(mx - ax, my - ay), double.Hypot(mx - bx, my - by), 9);
            Assert.True(Math.Max(Math.Abs(mx), Math.Abs(my)) > 0.1 + 1e-9);
            // corners lie on the box's outline
            Assert.Equal(0.1, Math.Max(Math.Abs(ax), Math.Abs(ay)), 9);
        }
        // drawn the other way round, the arcs still bulge outwards
        double[] back = [-0.1, 0.1, 0.1, 0.1, 0.1, -0.1, -0.1, -0.1];
        var q = Clouds.Arcs(back);
        for (int i = 0; i < q.Length / 4; i++) Assert.True(Math.Max(Math.Abs(q[4 * i + 2]), Math.Abs(q[4 * i + 3])) > 0.1 + 1e-9);
    }

    [Fact]
    public void ReviewOfAnEarlierVersionHasItsCloudsMadeArcs()
    {
        var f = new ReviewFile { Version = 1, Views = [Sample()] };
        var arrow = f.Views[0].Redlines[1].Points.ToArray();
        f.Upgrade();
        Assert.Equal(2, f.Version);
        Assert.Equal(64, f.Views[0].Redlines[0].Points.Length);
        Assert.Equal(arrow, f.Views[0].Redlines[1].Points);   // other markups are left as they are
        // a review of this version is not changed again
        var again = f.Views[0].Redlines[0].Points.ToArray();
        f.Upgrade();
        Assert.Equal(again, f.Views[0].Redlines[0].Points);
    }

    [Fact]
    public void TurnedBoxGoesToNavisworksAndBack()
    {
        double h = Math.PI / 12;   // 30 degrees about the vertical
        double[] q = [0, 0, Math.Sin(h), Math.Cos(h)];
        double[] min = [1, 2, 3], max = [5, 4, 9];
        var (nmin, nmax, nq) = TurnedBox.ToNavisworks(min, max, q);
        // Navisworks' box has the same size, centred where the turned box's centre is
        var c = TurnedBox.Rotate(q, [3, 3, 6]);
        for (int k = 0; k < 3; k++)
        {
            Assert.Equal(max[k] - min[k], nmax[k] - nmin[k], 9);
            Assert.Equal(c[k], (nmin[k] + nmax[k]) / 2, 9);
        }
        var (bmin, bmax, bq) = TurnedBox.FromNavisworks(nmin, nmax, nq);
        for (int k = 0; k < 3; k++) { Assert.Equal(min[k], bmin[k], 9); Assert.Equal(max[k], bmax[k], 9); }
        Assert.NotNull(bq);
        for (int k = 0; k < 4; k++) Assert.Equal(q[k], bq![k], 9);

        // what it spans along the model's axes holds every corner, and is wider than the box itself
        var (lo, hi) = TurnedBox.Extent(min, max, q);
        foreach (var x in new[] { min[0], max[0] })
        foreach (var y in new[] { min[1], max[1] })
        {
            var p = TurnedBox.Rotate(q, [x, y, 3]);
            Assert.InRange(p[0], lo[0] - 1e-9, hi[0] + 1e-9);
            Assert.InRange(p[1], lo[1] - 1e-9, hi[1] + 1e-9);
        }
        Assert.Equal(4 * Math.Cos(2 * h) + 2 * Math.Sin(2 * h), hi[0] - lo[0], 9);

        // a box that is not turned is the same either way
        Assert.False(TurnedBox.IsTurned([0, 0, 0, 1]));
        Assert.False(TurnedBox.IsTurned([0, 0, 0, 0]));
        Assert.False(TurnedBox.IsTurned(null));
        var (smin, smax, sq) = TurnedBox.FromNavisworks(min, max, [0, 0, 0, 1]);
        Assert.Equal(min, smin);
        Assert.Equal(max, smax);
        Assert.Null(sq);
    }

    [Fact]
    public void TurnedSectionBoxIsWrittenWithItsRotationAndReadBack()
    {
        double h = Math.PI / 8;
        var v = Sample();
        v.Section = new ReviewSection { Mode = "box", BoxMin = [1, 2, 3], BoxMax = [5, 4, 9], BoxRotation = [Math.Sin(h), 0, 0, Math.Cos(h)] };
        var xml = NavisXml.Write([v], 1, "Block 2.nwd");
        var q = XDocument.Parse(Encoding.UTF8.GetString(xml)).Descendants("box-rotation").Single().Descendants("quaternion").Single();
        Assert.Equal(Math.Sin(h), (double)q.Attribute("a")!, 6);
        Assert.Equal(Math.Cos(h), (double)q.Attribute("d")!, 6);
        var b = Assert.Single(NavisXml.Read(xml, 1)).Section!;
        Assert.Equal("box", b.Mode);
        for (int k = 0; k < 3; k++) { Assert.Equal(v.Section.BoxMin[k], b.BoxMin![k], 5); Assert.Equal(v.Section.BoxMax[k], b.BoxMax![k], 5); }
        Assert.Equal(Math.Sin(h), b.BoxRotation![0], 6);
    }
}
