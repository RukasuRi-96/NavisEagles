using System.Text;
using NavisEagles.Nwd.Clash;
using NavisEagles.Nwd.Views;

namespace NavisEagles.Nwd.Tests;

public class SavedViewsTests
{
    sealed class W
    {
        readonly MemoryStream s = new();
        public W U32(uint v) { s.Write(BitConverter.GetBytes(v)); return this; }
        public W Align8() { while (s.Length % 8 != 0) s.WriteByte(0); return this; }
        public W F64(params double[] v) { Align8(); foreach (var d in v) s.Write(BitConverter.GetBytes(d)); return this; }
        public W Str(string t)
        {
            var b = Encoding.UTF8.GetBytes(t);
            U32((uint)b.Length); s.Write(b);
            while (s.Length % 4 != 0) s.WriteByte(0);
            return this;
        }
        public W Head(uint kind, string name) { U32(kind).Str(name).U32(0); s.Write(Guid.NewGuid().ToByteArray()); return U32(0); }
        public W Bytes(int n) { s.Write(new byte[n]); return this; }
        public W Style(double r, double g, double b) => U32(3).F64(r, g, b).U32(0xffff);
        public byte[] Done() => s.ToArray();
    }

    static void View(W w, string name, bool section, int extra, uint[]? states = null)
    {
        w.Head(0, name).U32(7).U32(1)
            .F64(10, 20, 30, 0, 0, 0, 1, 1.5, 25, 0.1, 500, 0, 0, 0, 0, 0, 0)
            .Str("construction_worker").Bytes(extra);   // the part before the planes varies in length
        w.U32(6);
        for (int i = 0; i < 6; i++)
        {
            w.U32(states?[i] ?? (section && i == 0 ? 1u : 0u)).U32((uint)(i + 2));
            w.F64(0, 0, 5 + i, 0, 0, -1, 1, 0, 0);
        }
        w.Bytes(0x90);
        w.U32(3);
        w.U32(4).Str("move this pipe").F64(-2, 3).Style(1, 0, 0);
        w.U32(2).U32(3).F64(0, 0, 1, 0, 1, 1).Style(0, 0, 1);
        w.U32(5).F64(0, 0, 4, 4).Style(1, 0, 0);
        w.U32(1).Str("Ana").Str("Checked on site").Align8().Bytes(8).U32(2).U32(9).U32(0);
    }

    [Fact]
    public void ReadsFoldersCamerasSectionsMarkupsAndComments()
    {
        var w = new W().U32(2);
        View(w, "Overview", section: false, extra: 36);
        w.Head(4, "Issues").U32(1);
        View(w, "Pipe at grid C", section: true, extra: 4);
        var sv = SavedViews.Read(w.Done());

        Assert.Null(sv.Warning);
        Assert.Equal(2, sv.Items.Count);
        Assert.Equal(2, sv.All.Count);
        var v = sv.All[1];
        Assert.Equal("Pipe at grid C", v.Name);
        Assert.Equal(["Issues"], v.Folders);
        Assert.Equal(1, v.Id);
        Assert.Equal([10.0, 20, 30], v.Camera.Position);
        Assert.Equal(1.5, v.Camera.AspectRatio);
        Assert.Equal(Projection.Orthographic, v.Camera.Projection);
        Assert.Equal(25, v.Camera.ViewHeight);
        Assert.Single(v.Planes);
        Assert.Equal([0.0, 0, -1], v.Planes[0].Normal);
        Assert.Empty(sv.All[0].Planes);
        Assert.Equal([RedlineKind.Text, RedlineKind.Cloud, RedlineKind.Arrow], v.Redlines.Select(r => r.Kind));
        Assert.Equal(0xff0000, v.Redlines[0].Color);
        Assert.Equal(6, v.Redlines[1].Points.Length);
        Assert.Equal(["move this pipe"], v.Notes);
        var c = Assert.Single(v.Comments);
        Assert.Equal(("Ana", "Checked on site", 2u), (c.Author, c.Body, c.Status));
    }

    [Fact]
    public void KeepsWhatWasReadWhenTheRestIsUnknown()
    {
        var w = new W().U32(2);
        View(w, "Good", section: false, extra: 8);
        w.U32(9).Str("Strange").Bytes(64);
        var sv = SavedViews.Read(w.Done());
        Assert.Single(sv.All);
        Assert.StartsWith("Only 1 of about 2 saved viewpoints", sv.Warning);
        Assert.Empty(SavedViews.Read([]).All);
    }

    [Fact]
    public void KeepsViewpointsReadInsideAFolderWhenReadingStops()
    {
        // 0.13.0 lost the whole folder being read when reading stopped, so its viewpoints were counted but not listed
        var w = new W().U32(1);
        w.Head(4, "Workshop").U32(3);
        View(w, "One", section: false, extra: 8);
        View(w, "Two", section: true, extra: 4);
        w.U32(9).Str("Strange").Bytes(64);
        var sv = SavedViews.Read(w.Done());
        Assert.NotNull(sv.Warning);
        var folder = Assert.IsType<SavedFolder>(Assert.Single(sv.Items));
        Assert.Equal(["One", "Two"], folder.Children.Select(c => c.Name));
    }

    [Fact]
    public void WarnsWhenViewpointsAreLeftUnread()
    {
        // the list says one viewpoint, but three follow: the reader stops after the first,
        // and the independent count of section-plane blocks shows the other two
        var w = new W().U32(1);
        View(w, "First", section: false, extra: 8);
        View(w, "Second", section: true, extra: 12);
        View(w, "Third", section: false, extra: 4);
        var sv = SavedViews.Read(w.Done());
        Assert.Single(sv.All);
        Assert.StartsWith("Only 1 of about 3 saved viewpoints", sv.Warning);
    }

    [Fact]
    public void CountsEveryViewpointInFolders()
    {
        var w = new W().U32(3);
        View(w, "A", section: false, extra: 8);
        w.Head(4, "Level 1").U32(2);
        View(w, "B", section: true, extra: 20);
        w.Head(4, "Ducts").U32(1);
        View(w, "C", section: false, extra: 0);
        View(w, "D", section: false, extra: 16);
        var sv = SavedViews.Read(w.Done());
        Assert.Null(sv.Warning);
        Assert.Equal(["A", "B", "C", "D"], sv.All.Select(v => v.Name));
        Assert.Equal(["Level 1", "Ducts"], sv.All[2].Folders);
    }

    [Fact]
    public void ReadsDisabledSectionPlanes()
    {
        // a plane that was used and then switched off has state 2 (disabled): it keeps its position
        // but does not cut. Version 0.13.0 stopped at the first viewpoint holding one.
        var w = new W().U32(3);
        View(w, "Before", section: true, extra: 8);
        View(w, "Top switched off", section: false, extra: 12, states: [2, 1, 0, 0, 0, 0]);
        View(w, "After", section: false, extra: 4, states: [2, 0, 0, 0, 0, 0]);
        var sv = SavedViews.Read(w.Done());
        Assert.Null(sv.Warning);
        Assert.Equal(["Before", "Top switched off", "After"], sv.All.Select(v => v.Name));
        var p = Assert.Single(sv.All[1].Planes);
        Assert.Equal(6.0, p.Point[2]);   // the second plane, the enabled one
        Assert.Empty(sv.All[2].Planes);
    }
}
