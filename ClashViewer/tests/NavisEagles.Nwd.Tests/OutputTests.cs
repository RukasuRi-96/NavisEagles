using System.IO.Compression;
using System.Xml.Linq;
using NavisEagles.Nwd.Model;
using NavisEagles.Nwd.Reports;

namespace NavisEagles.Nwd.Tests;

public class OutputTests
{
    [Fact]
    public void IfcGuidUsesTheIfcAlphabet()
    {
        Assert.Equal(new string('0', 22), IfcGuid.Compress(new byte[16]));
        Assert.Equal("3" + new string('$', 21), IfcGuid.Compress(Enumerable.Repeat((byte)0xff, 16).ToArray()));
    }

    [Fact]
    public void IfcGuidFromRevitUniqueIdXorsTheElementId()
    {
        // element id 0x0001e240 (123456) XORed into the last 8 hex digits of the episode GUID
        string unique = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0-0001e240";
        var expected = IfcGuid.Compress(Convert.FromHexString("0f1e2d3c4b5a69788796a5b4" + (0xc3d2e1f0u ^ 0x0001e240u).ToString("x8")));
        Assert.Equal(expected, IfcGuid.FromRevitUniqueId(unique));
        Assert.Null(IfcGuid.FromRevitUniqueId("not-a-unique-id"));
    }

    [Fact]
    public void RevitUnitsAreShownInMetric()
    {
        Assert.Equal("304.8 mm", new Property("Length", "", PropertyKind.Length, 1.0).Display(revitUnits: true));
        Assert.Equal("1", new Property("Length", "", PropertyKind.Length, 1.0).Display(revitUnits: false));
        Assert.Equal("0.093 m²", new Property("Area", "", PropertyKind.Area, 1.0).Display(revitUnits: true));
        Assert.Equal("Yes", new Property("Flag", "", PropertyKind.Boolean, true).Display(revitUnits: true));
    }

    [Fact]
    public void XlsxIsAValidWorkbook()
    {
        var x = new XlsxWriter();
        x.AddSheet("Summary", [["Test", "Total"], ["Walls vs Pipes", "12"]], numericColumns: [1]);
        x.AddSheet("Clashes", [["Name", "Note"], ["Clash1", "a < b & \"c\""]]);
        using var zip = new ZipArchive(new MemoryStream(x.Save()));
        foreach (var name in new[] { "[Content_Types].xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml" })
        {
            var entry = zip.GetEntry(name);
            Assert.NotNull(entry);
            using var s = entry!.Open();
            XDocument.Load(s);   // throws if the XML is not well formed
        }
        using var wb = zip.GetEntry("xl/workbook.xml")!.Open();
        var sheets = XDocument.Load(wb).Descendants().Where(e => e.Name.LocalName == "sheet").Select(e => (string?)e.Attribute("name"));
        Assert.Equal(["Summary", "Clashes"], sheets);
    }
}
