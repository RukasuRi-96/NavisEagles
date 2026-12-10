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

    static void Result(W w, string name, uint leaf, uint comp, string assigned, string? custom, uint viewpointClass = 99)
    {
        w.U32(0x33).Str(name).U32(0).Guid().U32(0).I32(-1)
            .U32(0)                                   // the field before the distance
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

    // ---- geometry placement ----

    static void Fragment(W w, uint id, uint node, uint appFlags, string? materialJson, uint geometry)
    {
        w.U32(id).U32(0x0d).F64(0).U32(0).U32(1).U32(0).U32(node + 1)
            .U32(id + 1).U32(0x0e).F64(100, 200, 300)
            .U32(id + 2).U32(0x37).U32(appFlags)
            .U32(id + 3).U32(0x36).F32(0, 0, 0, 1f, 0.5f, 0, 0, 0, 0, 0, 0, 0, 0.25f).U32(0);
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
        Assert.Equal(0.25f, f.Transparency[1]);
        Assert.Equal(99.0, f.Box[6]);
    }
}
