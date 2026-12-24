using System.Text;
using NavisEagles.Nwd.Clash;
using NavisEagles.Nwd.Container;
using NavisEagles.Nwd.Model;

namespace NavisEagles.Nwd.Tests;

/// <summary>Layouts met in consultants' files, built by hand: each case once broke the reader.</summary>
public class FormatTests
{
    sealed class W
    {
        readonly MemoryStream s = new();
        public long Pos => s.Length;
        public W U32(uint v) { s.Write(BitConverter.GetBytes(v)); return this; }
        public W I32(int v) { s.Write(BitConverter.GetBytes(v)); return this; }
        public W Align8() { while (s.Length % 8 != 0) s.WriteByte(0); return this; }
        public W F64(params double[] v) { Align8(); foreach (var d in v) s.Write(BitConverter.GetBytes(d)); return this; }
        public W U64(ulong v) { Align8(); s.Write(BitConverter.GetBytes(v)); return this; }
        public W F32(params float[] v) { foreach (var f in v) s.Write(BitConverter.GetBytes(f)); return this; }
        public W Bytes(int n) { s.Write(new byte[n]); return this; }
        public W Raw(byte[] b) { s.Write(b); return this; }
        public W Align4() { while (s.Length % 4 != 0) s.WriteByte(0); return this; }
        public W Guid() { s.Write(System.Guid.NewGuid().ToByteArray()); return this; }
        public W Str(string t)
        {
            var b = Encoding.UTF8.GetBytes(t);
            U32((uint)b.Length); s.Write(b);
            while (s.Length % 4 != 0) s.WriteByte(0);
            return this;
        }
        public byte[] Done() => s.ToArray();
    }

    // ---- Clash Detective ----

    static W ClashFile(Action<W> children, uint childCount)
    {
        var w = new W().U32(2).U32(0x35).Str("Clash Detective").U32(0).Guid().U32(0).U32(1);
        w.U32(0x32).Str("ARC vs MEP").U32(0).Guid().U32(0)
            .U32(0)                                   // no viewpoint
            .Str("ARC").U32(0).Str("MEP").U32(0).U32(0).U32(0)
            .F64(0.01).F64(0).U32(0)
            .U32(0)                                   // no rules
            .U32(1).U64(1_765_000_000).U32(1).U32(0).I32(-1)
            .U32(childCount);
        children(w);
        return w;
    }

    static void Viewpoint(W w, uint id, uint cls)
    {
        w.U32(id).U32(cls).F64(1, 2, 3).F64(0, 0, 0, 1).F64(1.5).F64(0.8, 0.1, 500).F64(0, 0).F64(0, 0, 0, 0)
            .Str("").F64(0, 0, 0, 0).U32(0).F64(0, 0, 0, 0, 0, 0, 0, 0).U32(0).U32(0).U32(0).U32(0);
    }

    static void Result(W w, string name, uint leaf, uint comp, string assigned, string? custom, uint viewpointClass = 99, string? description = null)
    {
        w.U32(0x33).Str(name).U32(0).Guid().U32(0);
        if (description == null) w.I32(-1); else w.Str(description);
        w.U32(0)                                      // the field before the distance
            .F64(-0.025)
            .U32(leaf).U32(leaf + 10).U32(comp).U32(comp + 10)
            .F64(5, 6, 7).F64(5, 6, 7).F64(4, 5, 6).F64(6, 7, 8)
            .U64(1_765_000_000).U32(1)
            .Str("").U64(0).I32(-1).U64(0).I32(-1);
        if (viewpointClass == 99) w.U32(0); else Viewpoint(w, 40, viewpointClass);
        w.Str(assigned);
        if (custom == null) w.I32(-1); else w.Str(custom);
        w.U32(0);                                     // no children
    }

    [Theory]
    [InlineData("C1")]          // the two names leave the distance on either side of an 8-byte boundary
    [InlineData("Clash1")]
    public void ReadsTheDistanceWhereverItFalls(string name)
    {
        var data = ClashFile(w => Result(w, name, 101, 201, "", null), 1).Done();
        var r = Assert.Single(ClashReader.Read(data).AllResults);
        Assert.Equal(name, r.Name);
        Assert.Equal(-0.025, r.Distance);
        Assert.Equal(new ClashItemRef(100, 200), r.Item1);
        Assert.Equal(new ClashItemRef(110, 210), r.Item2);
        Assert.Equal([5.0, 6, 7], r.Point);
    }

    [Theory]
    [InlineData("A")]           // the description ends before or on an 8-byte boundary
    [InlineData("Abcde")]
    public void ReadsTheDescriptionBeforeTheDistance(string description)
    {
        var data = ClashFile(w => Result(w, "Clash1", 101, 201, "", null, description: description), 1).Done();
        var r = Assert.Single(ClashReader.Read(data).AllResults);
        Assert.Equal(description, r.Description);
        Assert.Equal(-0.025, r.Distance);
        Assert.Equal(new ClashItemRef(100, 200), r.Item1);
    }

    // ---- clash tests saved before Navisworks 2026: no custom status, priority or approval fields ----

    static void OlderTest(W w, string name, uint children)
    {
        w.U32(0x32).Str(name).U32(0).Guid().U32(0)
            .U32(0)
            .Str("ARC").U32(0).Str("STR").U32(0).U32(0).U32(0)
            .F64(0.01).F64(0).U32(0)
            .U32(0)
            .U32(1).U64(1_765_000_000).U32(1)
            .U32(children);                           // straight from the status to the child count
    }

    static void OlderResult(W w, string name, uint leaf, uint status, string? description, string assigned)
    {
        w.U32(0x33).Str(name).U32(1).Str("Engineer").Str("Assigned to team").U64(1_765_000_000).U32(0).U32(0).U32(0)
            .Guid().U32(0);
        if (description == null) w.I32(-1); else w.Str(description);
        w.F64(-0.36)                                  // no field before the distance
            .U32(leaf).U32(leaf == uint.MaxValue ? leaf : leaf + 10).U32(leaf).U32(leaf == uint.MaxValue ? leaf : leaf + 10)
            .F64(5, 6, 7).F64(5, 6, 7).F64(4, 5, 6).F64(6, 7, 8)
            .U64(1_765_000_000).U32(status)
            .U32(0)                                   // no viewpoint: no approval fields before it
            .U32(0).U32(0).U32(2).U32(0)              // the record's tail
            .Str(assigned)
            .U32(0);
    }

    [Fact]
    public void ReadsClashTestsSavedBeforeNavisworks2026()
    {
        var w = new W().U32(3).U32(0x35).Str("TestRoot").U32(0).Guid().U32(0).U32(3);
        OlderTest(w, "03.01 ARC VS STR", 1);
        w.U32(0x34).Str("CAT LADDER").U32(0).Guid().U32(0).U32(0)
            .U32(0).U32(0).U32(0).Str("")             // tail: no assignee
            .U32(2);
        OlderResult(w, "Clash89", uint.MaxValue, 4, null, "SAA");     // objects no longer in the model
        OlderResult(w, "Clash3", 137177, 1, "Pile cap to be checked", "");
        OlderTest(w, "03.02 ARC VS ECS", 0);
        OlderTest(w, "03.03 ARC VS ELE", 1);
        OlderResult(w, "Clash1", 5, 1, "Abcde", "PECE");
        var cd = ClashReader.Read(w.Done());
        Assert.Null(cd.Warning);
        Assert.Equal(["03.01 ARC VS STR", "03.02 ARC VS ECS", "03.03 ARC VS ELE"], cd.Tests.Select(t => t.Name));
        var g = Assert.IsType<ClashGroup>(cd.Tests[0].Children[0]);
        Assert.Equal(("CAT LADDER", 2, ClashPriority.NotSet, ""), (g.Name, g.Children.Count, g.Priority, g.CustomStatus));
        var rs = cd.AllResults.ToList();
        Assert.Equal(["Clash89", "Clash3", "Clash1"], rs.Select(r => r.Name));
        Assert.Equal(["SAA", "", "PECE"], rs.Select(r => r.AssignedTo));
        Assert.All(rs, r => Assert.Equal(("", ""), (r.CustomStatus, r.ApprovedBy)));
        Assert.Equal(["", "Pile cap to be checked", "Abcde"], rs.Select(r => r.Description));
        Assert.All(rs, r => Assert.Equal(-0.36, r.Distance));
        Assert.Equal((-2, 137176, 4), (rs[0].Item1.Node, rs[1].Item1.Node, rs[2].Item1.Node));
        Assert.Equal([ClashStatus.Resolved, ClashStatus.Active, ClashStatus.Active], rs.Select(r => r.Status));
        Assert.Equal("Assigned to team", rs[0].Comments[0].Body);
    }

    // a clash test whose last record is a clash with nothing after its viewpoint
    static void Test(W w, string name, params string[] clashes)
    {
        w.U32(0x32).Str(name).U32(0).Guid().U32(0)
            .U32(0)
            .Str("ARC").U32(0).Str("MEP").U32(0).U32(0).U32(0)
            .F64(0.01).F64(0).U32(0)
            .U32(0)
            .U32(1).U64(1_765_000_000).U32(1).U32(0).I32(-1)
            .U32((uint)clashes.Length);
        uint leaf = 1;
        foreach (var c in clashes) { Result(w, c, leaf, leaf + 1, "", null); leaf += 2; }
    }

    static W Folder(W w, string name, uint count) => w.U32(0x35).Str(name).U32(0).Guid().U32(0).U32(count);

    [Fact]
    public void ReadsTestFolders()
    {
        // TestRoot: a test, a folder "S03S" holding a test and a folder "MEP" with two tests, then a last test
        var w = new W().U32(3).U32(0x35).Str("TestRoot").U32(0).Guid().U32(0).U32(3);
        Test(w, "Loose", "C1");
        Folder(w, "S03S", 2);
        Test(w, "ARC vs STR", "C1", "C2");
        Folder(w, "MEP", 2);
        Test(w, "ELE vs PLM", "C1");
        Test(w, "ECS vs FPS", "C1", "C2", "C3");
        Test(w, "Last", "C1");
        var cd = ClashReader.Read(w.Done());
        Assert.Null(cd.Warning);
        Assert.Equal(["Loose", "ARC vs STR", "ELE vs PLM", "ECS vs FPS", "Last"], cd.Tests.Select(t => t.Name));
        Assert.Equal(["", "S03S", "S03S / MEP", "S03S / MEP", ""], cd.Tests.Select(t => t.FolderPath));
        Assert.Equal([1, 2, 1, 3, 1], cd.Tests.Select(t => t.Results.Count));
        Assert.True(cd.HasFolders);
        Assert.All(cd.AllResults, r => Assert.Equal(-0.025, r.Distance));
    }

    // a test's header, up to its child count (Navisworks 2026 layout)
    static void TestHeader(W w, string name, uint children)
    {
        w.U32(0x32).Str(name).U32(0).Guid().U32(0)
            .U32(0)
            .Str("ARC").U32(0).Str("MEP").U32(0).U32(0).U32(0)
            .F64(0.01).F64(0).U32(0)
            .U32(0)
            .U32(1).U64(1_765_000_000).U32(1).U32(0).I32(-1)
            .U32(children);
    }

    [Fact]
    public void ReadsAGroupWhoseStatusWasCleared()
    {
        // Navisworks stores a status name that was set and then cleared with length 0, not -1. Version 0.9.0
        // took such a group to hold no clashes and lost its place, so only the tests before it were listed.
        var w = new W().U32(3).U32(0x35).Str("TestRoot").U32(0).Guid().U32(0).U32(2);
        TestHeader(w, "ARC vs ELE", 2);
        w.U32(0x34).Str("13A FCU").U32(0).Guid().U32(0).U32(0)
            .Str("").Str("")                          // no assignee, the status cleared: both of length 0
            .U32(2).U32(2);                           // medium, two clashes
        Result(w, "Clash90", 1, 2, "MEP team", null);
        Result(w, "Clash129", 3, 4, "MEP team", null);
        Result(w, "Clash200", 5, 6, "", "");           // not in a group, its status cleared too
        TestHeader(w, "STR vs ELE", 1);
        Result(w, "Clash1", 7, 8, "Architect", null);
        var cd = ClashReader.Read(w.Done());
        Assert.Null(cd.Warning);
        Assert.Equal(["ARC vs ELE", "STR vs ELE"], cd.Tests.Select(t => t.Name));
        var g = Assert.IsType<ClashGroup>(cd.Tests[0].Children[0]);
        Assert.Equal(("13A FCU", ClashPriority.Medium, ""), (g.Name, g.Priority, g.CustomStatus));
        Assert.Equal(["Clash90", "Clash129"], g.Children.Select(c => c.Name));
        Assert.Equal("Clash200", Assert.IsType<ClashResult>(cd.Tests[0].Children[1]).Name);
        Assert.Equal(["MEP team", "MEP team", "", "Architect"], cd.AllResults.Select(r => r.AssignedTo));
        Assert.Equal([g, g, null, null], cd.AllResults.Select(r => r.Group));
    }

    [Fact]
    public void ReportsAClashThatCannotBeReadAndReadsTheRest()
    {
        var w = new W().U32(3).U32(0x35).Str("TestRoot").U32(0).Guid().U32(0).U32(2);
        TestHeader(w, "First", 3);
        Result(w, "Clash1", 1, 2, "mep", null);
        Result(w, "Clash2", 3, 4, "other", null, viewpointClass: 40);   // a viewpoint of a kind not known
        Result(w, "Clash3", 5, 6, "", null);
        TestHeader(w, "Second", 1);
        Result(w, "Clash1", 7, 8, "", null);
        var cd = ClashReader.Read(w.Done());
        Assert.Equal(["First", "Second"], cd.Tests.Select(t => t.Name));
        Assert.Equal(["Clash1", "Clash3"], cd.Tests[0].Results.Select(r => r.Name));
        // the clash before it keeps its own assignee, not the one of the clash that could not be read
        Assert.Equal("mep", cd.Tests[0].Results[0].AssignedTo);
        Assert.Single(cd.Tests[1].Results);
        Assert.Contains("1 clash or clash group could not be read (test \"First\")", cd.Warning);
    }

    [Fact]
    public void ReadsTheLastClashBeforeTheCustomFieldsAndStatuses()
    {
        var w = new W().U32(3).U32(0x35).Str("TestRoot").U32(0).Guid().U32(0).U32(1);
        TestHeader(w, "Only", 2);
        Result(w, "Clash1", 1, 2, "", null);
        Result(w, "Clash2", 3, 4, "mep", "Awaiting RFI");
        // after the tests: the roots of the custom fields and statuses, then other data
        w.U32(0x36).Str("FieldRoot").U32(0).Guid().U32(0).U32(0);
        w.U32(0x37).Str("StatusRoot").U32(0).Guid().U32(0).U32(0);
        w.U32(11).U32(0x34).Str("lcop_clash_status").U32(0x33).Str("Clash9").U32(7).Guid();
        var cd = ClashReader.Read(w.Done());
        Assert.Null(cd.Warning);
        var r = cd.AllResults.Last();
        Assert.Equal(("Clash2", "mep", "Awaiting RFI"), (r.Name, r.AssignedTo, r.CustomStatus));
        Assert.Equal(2, cd.AllResults.Count());
    }

    [Fact]
    public void KeepsTheTestsReadBeforeAnUnknownRecord()
    {
        var w = new W().U32(3).U32(0x35).Str("TestRoot").U32(0).Guid().U32(0).U32(3);
        Test(w, "First", "C1");
        Test(w, "Second", "C1", "C2");
        w.U32(0x3a).Str("Something new").U32(7).U32(7).U32(7);
        var cd = ClashReader.Read(w.Done());
        Assert.Equal(["First", "Second"], cd.Tests.Select(t => t.Name));
        Assert.Equal(2, cd.Tests[1].Results.Count);
        Assert.StartsWith("Only 2 clash tests could be read", cd.Warning);
    }

    [Theory]
    [InlineData(0u, ClashPriority.NotSet, "")]
    [InlineData(1u, ClashPriority.High, "High")]
    [InlineData(2u, ClashPriority.Medium, "Medium")]
    [InlineData(3u, ClashPriority.Low, "Low")]
    [InlineData(7u, ClashPriority.NotSet, "")]      // not a priority Navisworks has: shown as none
    public void ReadsTheGroupPriority(uint value, ClashPriority expected, string shown)
    {
        var data = ClashFile(w =>
        {
            w.U32(0x34).Str("Floors").U32(0).Guid().U32(0).U32(0)
                .Str("").I32(-1).U32(value).U32(2);    // the priority, then the two clashes in the group
            Result(w, "Clash1", 1, 2, "", null);
            Result(w, "Clash2", 3, 4, "", null);
        }, 1).Done();
        var cd = ClashReader.Read(data);
        var g = Assert.IsType<ClashGroup>(cd.Tests[0].Children[0]);
        Assert.Equal(expected, g.Priority);
        Assert.Equal(2, g.Children.Count);
        Assert.All(cd.AllResults, r => Assert.Equal(shown, NavisEagles.Nwd.Reports.ClashTable.Priority(r)));
    }

    [Fact]
    public void ReadsStatusesTypedInNavisworks()
    {
        var data = ClashFile(w =>
        {
            // a group set to "Pending Confirmation", holding a clash assigned to pece with no status of its own
            w.U32(0x34).Str("Lift lobby").U32(0).Guid().U32(0).U32(0)
                .Str("").Str("Pending Confirmation").U32(0).U32(1);
            Result(w, "Clash1", 1, 2, "pece", null);
            Result(w, "Clash2", 3, 4, "pece", "Awaiting RFI");
            Result(w, "Clash3", 5, 6, "", null, viewpointClass: 0);
        }, 3).Done();
        var cd = ClashReader.Read(data);
        var results = cd.AllResults.ToList();
        Assert.Equal(["Clash1", "Clash2", "Clash3"], results.Select(r => r.Name));
        var g = Assert.IsType<ClashGroup>(cd.Tests[0].Children[0]);
        Assert.Equal("Pending Confirmation", g.CustomStatus);
        Assert.Same(g, results[0].Group);
        Assert.Equal(("pece", ""), (results[0].AssignedTo, results[0].CustomStatus));
        Assert.Equal(("pece", "Awaiting RFI"), (results[1].AssignedTo, results[1].CustomStatus));
        Assert.Equal("Pending Confirmation", NavisEagles.Nwd.Reports.ClashTable.CustomStatus(results[0]));
        Assert.Equal("Awaiting RFI", NavisEagles.Nwd.Reports.ClashTable.CustomStatus(results[1]));
        // a viewpoint whose class is 0 (seen in newer files)
        Assert.NotNull(results[2].Viewpoint);
        Assert.Equal([1.0, 2, 3], results[2].Viewpoint!.Position);
        Assert.Equal("", results[2].AssignedTo);
    }

    // ---- selection tree ----

    [Fact]
    public void SkipsBothKindsOfInlineTransform()
    {
        var w = new W().U32(1).U32(3).U32(0).U32(1);
        // a model whose attributes are: empty, a published model's position and rotation (0x29), empty
        w.U32(2).U32(0x20).U32(0).Str("Gates.rvt - PUBLISH")
            .U32(3).U32(0x34).Str("File").Str("LcSvfPartition")
            .U32(0).U32(0).U32(3)
            .U32(0)
            .U32(4).U32(0x29).Bytes(12).F64(1, 2, 3, 0, 0, 0, 1)
            .U32(0)
            .U32(1);
        // one object with a 3 x 4 matrix (0x27) and one empty attribute
        w.U32(5).U32(0x16).Str("Gate [100001]")
            .U32(6).U32(0x34).Str("Geometry").Str("LcSvfGeometry")
            .U32(0).U32(0).U32(2)
            .U32(7).U32(0x27).Bytes(12).F64(1, 0, 0, 0, 1, 0, 0, 0, 1, 10, 20, 30).U32(0)
            .U32(0);
        var h = Hierarchy.Parse(w.Done());
        Assert.Equal(2, h.Count);
        Assert.Equal("Gate [100001]", h.Name(1));
        Assert.Equal("LcSvfGeometry", h.ClassInternalName(1));
        Assert.Equal((2, 1, 3), (h.SlotCount(0), h.SlotCount(1), h.TotalSlots));
        Assert.Equal(2, h.FirstSlot(1));
    }

    [Fact]
    public void ReadsModelsAppendedToAnNwd()
    {
        var w = new W().U32(1).U32(6).U32(0).U32(2);
        // 1: an NWD holding a model file, its transform written as a name (-1), two u32s and a 3 x 4 matrix
        w.U32(2).U32(0x20).U32(0).Str("Station.nwd")
            .U32(3).U32(0x34).Str("File").Str("LcOaPartition")
            .U32(0).U32(0).U32(1)
            .U32(4).U32(0x27).I32(-1).U32(0).U32(0x30000).F64(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0).U32(0)
            .U32(1);
        w.U32(5).U32(0x20).U32(0).Str("ARC.nwc")
            .U32(1).U32(3)
            .U32(0).U32(0).U32(1).U32(0)
            .U32(1);
        w.U32(6).U32(0x16).Str("Wall")
            .U32(7).U32(0x34).Str("Geometry").Str("LcOaGeometry")
            .U32(0).U32(0).U32(1).U32(0);
        // after each model file, a block the tree does not list: here the model file's source, then the
        // NWD's, which holds new objects of its own (lights)
        w.U32(2).Bytes(12).Str("lcodpldsvf0").U32(0x1c3).U32(0).U32(1).F64(0, 1).U32(0).I32(-1).U32(0)
            .Str("https://example.com/model").F64(-1, -2, -3, 1, 2, 3).U32(1).U32(0);
        w.U32(2).U32(2).U32(8).U32(0x1b).U32(1).U32(0).U32(0).F64(0, 0, 0, 1, 1, 1, 1, 1, 1, 0.3, 0.7, -0.5)
            .U32(9).U32(0x1b).U32(1).U32(0).U32(0).F64(0, 0, 0, 0.7, 0.7, 0.7, 0.7, 0.7, 0.7, -0.3, -0.7, 0.5)
            .Str("lcodpody").U32(0x1c3).U32(0).U32(1).I32(-1).U32(0).Str("Z:\\Projects\\Station.nwd").F64(0, 1).U32(1).U32(0);
        // 2: a model file appended next to it: a material (0x1f) among its attributes and a position (0x28)
        w.U32(10).U32(0x20).U32(0).Str("APG.nwc")
            .U32(1).U32(3)
            .U32(0).U32(0).U32(5)
            .U32(11).U32(0x1f).I32(-1).U32(0).U32(0).F64(1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0)
            .U32(0).U32(0).U32(0)
            .U32(12).U32(0x28).I32(-1).U32(0).U32(0x20000).F64(0, 0, 0)
            .U32(1);
        // an object whose properties are in the tree itself, with a material and a hyperlink category
        w.U32(13).U32(0x16).Str("A端口")
            .U32(14).U32(0x34).Str("Solid").Str("LcRevitSolid")
            .U32(0).U32(0).U32(6)
            .U32(15).U32(0x1f).Str("A端口").U32(0).U32(0).F64(0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0, 0, 0, 0, 0, 0, 0.5, 0)
            .U32(16).U32(0x56).Str("A端口")
                .U32(17).U32(0x34).Str("Revit Material").Str("LcRevitMaterialProperties")
                .U32(0).U32(2)
                .U32(18).U32(0x34).Str("Color").Str("revit_Color").U32(4).Str("130, 130, 130")
                .U32(19).U32(0x34).Str("Level").Str("lcldrevit_parameter_-1001352")
                .U32(8).U32(20).U32(0x34).Str("Level \"Level 1\", #12345").Str("LcRevitElement")
            .U32(21).U32(0xc8).Str("常规(10)").U32(0).U32(0)
                .U32(22).U32(0xb9).Str("{\"version\":2}").I32(-1).U32(1).Str("C:/thumb.png").U32(0).U32(0)
            .U32(23).U32(0x4f).I32(-1).U32(0).U32(0).U32(2)
                .Str("Docs").Str("https://example.com/docs").U32(24).U32(0x34).Str("Hyperlink").Str("LcOaURLCategoryHyperlink").U32(0)
                .Str("Guide").Str("n/a").U32(1).U32(24).U32(0)
            .U32(0)
            .U32(1).U32(11);
        var h = Hierarchy.Parse(w.Done());
        Assert.Null(h.Truncated);
        Assert.Equal(["Station.nwd", "ARC.nwc", "Wall", "APG.nwc", "A端口"], Enumerable.Range(0, h.Count).Select(h.Name));
        Assert.Equal([1, 3], h.ModelFiles());
        Assert.Equal((1, 3), (h.PartitionOf(2), h.PartitionOf(4)));
        Assert.Equal((0, 1, 1, 3, 1, 6), (h.SlotCount(0), h.SlotCount(1), h.SlotCount(2), h.SlotCount(3), h.SlotCount(4), h.TotalSlots));
        var cats = h.InlineCategories(4);
        Assert.Equal(["Revit Material", "Hyperlinks"], cats.Select(c => c.Name));
        Assert.Equal("130, 130, 130", cats[0]["Color"]!.Value);
        Assert.Equal("Level \"Level 1\", #12345", cats[0]["Level"]!.Value);
        Assert.Equal(("https://example.com/docs", "n/a"), (cats[1]["Docs"]!.Value, cats[1]["Guide"]!.Value));
        Assert.Empty(h.InlineCategories(3));
    }

    [Fact]
    public void KeepsTheObjectsReadBeforeAnUnknownAttribute()
    {
        var w = new W().U32(1).U32(2).U32(0).U32(2);
        w.U32(2).U32(0x20).U32(0).Str("A.nwc").U32(3).U32(0x34).Str("File").Str("LcOaPartition")
            .U32(0).U32(0).U32(1).U32(0).U32(1);
        w.U32(4).U32(0x16).Str("Pipe").U32(5).U32(0x34).Str("Geometry").Str("LcOaGeometry")
            .U32(0).U32(0).U32(1).U32(0);
        w.U32(6).U32(0x20).U32(0).Str("B.nwc").U32(1).U32(3)
            .U32(0).U32(0).U32(1).U32(7).U32(0x99).U32(1).U32(2).U32(3);
        var h = Hierarchy.Parse(w.Done());
        Assert.Equal(["A.nwc", "Pipe", "B.nwc"], Enumerable.Range(0, h.Count).Select(h.Name));
        Assert.StartsWith("Only 3 objects of the selection tree could be read (Unknown attribute class 0x99", h.Truncated);
    }

    // ---- properties ----

    static void Category(W w, uint id, uint nameId, string name, string prop, string value)
    {
        w.U32(id).U32(0x56).I32(-1)
            .U32(nameId).U32(0x34).Str(name).Str("LcOa" + name)
            .U32(0).U32(1)
            .U32(nameId + 1).U32(0x34).Str(prop).Str("LcOa" + prop)
            .U32(4).Str(value);
    }

    [Fact]
    public void EachPropertyChunkStartsOnAnEightByteBoundary()
    {
        var w = new W();
        Category(w, 100, 101, "Element", "Name", "Wall");       // chunk 1: two slots
        Category(w, 103, 104, "Item", "Name", "Doors");
        Assert.NotEqual(0, w.Pos % 8);                           // so the padding below is needed
        w.Align8();
        Category(w, 100, 101, "Element", "Name", "Pipe");       // chunk 2 reuses the ids
        var ps = PropertyStore.Index(new Section(w.Done()), 3, [2, 1]);
        Assert.Equal(["Wall", "Doors", "Pipe"], Enumerable.Range(0, 3).Select(i => (string)ps.Read(i, 1)[0].Properties[0].Value));
    }

    [Fact]
    public void ReadsNewerPropertyRecords()
    {
        var w = new W();
        // a category with a display name of its own
        w.U32(100).U32(0x56).Str("Location Data")
            .U32(101).U32(0x34).Str("Location").Str("LcRevitPropertyLocation")
            .U32(0).U32(1)
            .U32(102).U32(0x34).Str("Latitude").Str("revit_Latitude").U32(1).F64(5.25);
        // Revit's Element ID as a 64-bit number
        w.U32(103).U32(0x42).I32(-1)
            .U32(104).U32(0x34).Str("Element ID").Str("LcRevitId")
            .U32(0x01000000).U64(12345);
        // type 8: a reference to another element (a name), or a number as before
        w.U32(105).U32(0x56).I32(-1)
            .U32(106).U32(0x34).Str("Element").Str("LcRevitData_Element")
            .U32(0).U32(2)
            .U32(107).U32(0x34).Str("Level").Str("lcldrevit_parameter_-1001352")
            .U32(8).U32(108).U32(0x34).Str("Level \"L1\", #5").Str("LcRevitElement")
            .U32(109).U32(0x34).Str("Width").Str("w").U32(8).F64(2.5);
        w.U32(1).U32(103);                              // the Element ID again
        w.U32(110).U32(0x99).U32(0).U32(0);             // a record this version does not know
        var ps = PropertyStore.Index(new Section(w.Done()), 5, [5]);
        Assert.StartsWith("Only the properties of the first 4 of 5", ps.Truncated);
        var location = Assert.Single(ps.Read(0, 1));
        Assert.Equal(("Location", 5.25), (location.Name, location["Latitude"]!.Value));
        var id = Assert.Single(ps.Read(1, 1));
        Assert.Equal(("Element ID", "12345"), (id.Name, id["Value"]!.Display(true)));
        var element = Assert.Single(ps.Read(2, 1));
        Assert.Equal("Level \"L1\", #5", element["Level"]!.Value);
        Assert.Equal(2.5, element["Width"]!.Value);
        Assert.Equal("12345", Assert.Single(ps.Read(3, 1))["Value"]!.Display(false));
        Assert.Empty(ps.Read(4, 1));
    }

    // ---- a whole file ----

    [Fact]
    public void OpensTheClashListWhenTheModelCannotBeRead()
    {
        var dir = Directory.CreateTempSubdirectory("nwdtest").FullName;
        try
        {
            var clashes = ClashFile(w => Result(w, "Clash1", 101, 201, "pece", null), 1).Done();
            var tree = new W().U32(1).U32(1).U32(0).U32(1).U32(2).U32(0x77).U32(0).Done();
            string path = ContainerTests.WriteFile(dir,
                new ContainerTests.Part("LcOaDocument\\LcOpClashElement", 1, ContainerTests.Zlib(clashes), 0),
                new ContainerTests.Part("LcOaDocument\\LcOpNwdLogicalHierarchy", 1, ContainerTests.Zlib(tree), 0),
                new ContainerTests.Part("LcOaDocument\\LcOpSavedViewsElement", 1, ContainerTests.Zlib([1, 2, 3]), 0));
            using var d = NwdDocument.Open(path);
            var r = Assert.Single(d.Clashes.AllResults);
            Assert.Equal(("Clash1", "pece"), (r.Name, r.AssignedTo));
            Assert.Equal(0, d.Tree.Count);
            Assert.Equal("(object not in the model)", d.Item(r.Item1.Node).Name);
            Assert.Contains(d.Warnings, x => x.StartsWith("The selection tree could not be read (Unknown selection tree object class 0x77"));
            Assert.Null(d.Geometry);
        }
        finally { Directory.Delete(dir, true); }
    }

    // ---- geometry placement ----

    static void Fragment(W w, uint id, uint node, uint appFlags, string? materialJson, uint geometry)
    {
        w.U32(id).U32(0x0d).F64(0).U32(0).U32(1).U32(0).U32(node + 1)
            .U32(id + 1).U32(0x0e).F64(100, 200, 300)
            .U32(id + 2).U32(0x37).U32(appFlags)
            .U32(id + 3).U32(0x36).F32(0, 0, 0, 1f, 0.5f, 0, 0, 0, 0, 0, 0, 0, 0.5f).F32(0.25f);
        if (materialJson != null) w.U32(id + 4).U32(0xb9).I32(-1).Str(materialJson).U32(0);
        w.U32(0x1b02);
        w.U32(id + 5).U32(0x5d).F32(-1, -1, -1, 1, 1, 1);
        if (materialJson != null) Assert.NotEqual(0, w.Pos % 8);  // the alignment below matters
        w.Align8().Bytes(32).U32(geometry);
    }

    [Fact]
    public void ReadsMaterialsOfModelsPublishedFromAutodeskDocs()
    {
        var w = new W().U32(2);
        Fragment(w, 10, 0, 0x19, null, 1);
        Fragment(w, 20, 1, 0x29, "{\"name\":\"Steel\"}", 2);
        var f = Fragments.Parse(w.Done(), 2);
        Assert.Equal(2, f.Count);
        Assert.Equal((0, 1), (f.Node[0], f.Node[1]));
        Assert.Equal((0, 1), (f.Geometry[0], f.Geometry[1]));
        Assert.Equal(0xff8000, f.Color[1]);
        // the last value is the transparency; the one before it (0.5) is the shininess
        Assert.Equal(0.25f, f.Transparency[1]);
        Assert.Equal(99.0, f.Box[6]);
    }

    /// <summary>A material image file kept as a path only, or embedded in the file (an odd number of bytes).</summary>
    [Fact]
    public void PlacesFragmentsWithoutAPlacementAtTheirGeometrysPosition()
    {
        // some MEP models (pipe and duct lengths) store no placement for a fragment: its geometry was stored around a
        // position, kept in the geometry record. Version 0.13.0 drew them at the model's origin, kilometres away.
        // A fragment that has a placement keeps it, whatever position its geometry holds.
        var w = new W().U32(3);
        void Frag(uint id, uint node, bool placed, double[] at)
        {
            w.U32(id).U32(0x0d).F64(0).U32(0).U32(4).U32(0).U32(node + 1);
            if (placed) w.U32(id + 1).U32(0x0e).F64(100, 200, 300); else w.U32(0);
            w.U32(0);                                       // no appearance
            w.U32(id + 5).U32(0x5d).F32(-1, -2, -3, 1, 2, 3).Align8().F64(at).Bytes(8).U32(node + 1);
        }
        Frag(10, 0, placed: false, [-31886, -50340, 50]);
        Frag(20, 1, placed: true, [0.5, -1, 3]);
        Frag(30, 2, placed: false, [0, 0, 0]);
        var f = Fragments.Parse(w.Done(), 3);
        Assert.Equal([-31887.0, -50342, 47, -31885, -50338, 53], f.Box[0..6]);
        Assert.Equal([99.0, 198, 297, 101, 202, 303], f.Box[6..12]);
        Assert.Equal([-1.0, -2, -3, 1, 2, 3], f.Box[12..18]);
    }

    static W Image(W w, string path, int embeddedBytes)
    {
        w.Str(path);
        if (embeddedBytes == 0) return w.U32(0).U32(0);
        var png = new byte[embeddedBytes];
        new byte[] { 0x89, (byte)'P', (byte)'N', (byte)'G' }.CopyTo(png, 0);
        return w.U32(1).Str("navis").Str("png").U64((ulong)embeddedBytes).Raw(png).Align4();
    }

    [Fact]
    public void SkipsMaterialImagesKeptAsPathsOrEmbedded()
    {
        var w = new W();
        Image(w, @"maps\unifiedbitmap\unifiedbitmap.png", 0);
        Image(w, @"C:\Temp\Metal.Galvanized.png", 83);
        Image(w, @"1\mats\woods.jpg", 0);
        w.U32(0xabcd);
        var r = new Reader(new Section(w.Done()), 0);
        for (int k = 0; k < 3; k++) r.SkipMaterialImage();
        Assert.Equal(0xabcdu, r.U32());
    }

    [Fact]
    public void ReadsAppearancesWithEmbeddedImagesAndFlag0x40()
    {
        // models appended in 2026: appearance flags 0x61 (0x40 adds a u32 after the material definition),
        // and a material definition whose texture image is stored in the file
        var w = new W().U32(2);
        foreach (var (id, node, extra) in new[] { (10u, 0u, 1u), (20u, 1u, 0u) })
        {
            w.U32(id).U32(0x0d).F64(0).U32(0).U32(1).U32(0).U32(node + 1)
                .U32(id + 1).U32(0x0e).F64(100, 200, 300)
                .U32(id + 2).U32(0x37).U32(0x61)
                .U32(id + 3).U32(0x36).F32(0, 0, 0, 1f, 0.5f, 0, 0, 0, 0, 0, 0, 0, 0.5f).F32(0.25f)
                .U32(id + 4).U32(0xb9).Str("{\"name\":\"Galvanized\"}").I32(-1).U32(2);
            Image(w, @"C:\Temp\thumb.png", 0);
            Image(w, @"C:\Temp\Metal.Galvanized.png", 101 + (int)id);
            w.U32(extra);
            w.U32(id + 5).U32(0x5d).F32(-1, -1, -1, 1, 1, 1).Align8().Bytes(32).U32(node + 1);
        }
        var f = Fragments.Parse(w.Done(), 2);
        Assert.Equal(2, f.Count);
        Assert.Equal((0, 1), (f.Node[0], f.Node[1]));
        Assert.Equal((0, 1), (f.Geometry[0], f.Geometry[1]));
        Assert.Equal(0xff8000, f.Color[1]);
    }
}
