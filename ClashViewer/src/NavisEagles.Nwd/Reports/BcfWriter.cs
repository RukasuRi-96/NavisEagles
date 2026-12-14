using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Xml;
using NavisEagles.Nwd.Clash;

namespace NavisEagles.Nwd.Reports;

/// <summary>
/// Writes clash results as a BCF 2.1 file: one topic per clash, with the saved camera and the two
/// objects selected by IFC GUID (red and green), so the issues can be opened in Revit or other BCF tools.
/// </summary>
public static class BcfWriter
{
    static readonly CultureInfo Inv = CultureInfo.InvariantCulture;

    public static byte[] Write(NwdDocument doc, IEnumerable<ClashResult>? results = null, Func<ClashResult, byte[]?>? snapshot = null)
    {
        using var ms = new MemoryStream();
        using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, true))
        {
            Put(zip, "bcf.version", w =>
            {
                w.WriteStartElement("Version");
                w.WriteAttributeString("VersionId", "2.1");
                w.WriteElementString("DetailedVersion", "2.1");
                w.WriteEndElement();
            });
            Put(zip, "project.bcfp", w =>
            {
                w.WriteStartElement("ProjectExtension");
                w.WriteStartElement("Project");
                w.WriteAttributeString("ProjectId", Guid.NewGuid().ToString());
                w.WriteElementString("Name", Path.GetFileNameWithoutExtension(doc.Path));
                w.WriteEndElement();
                w.WriteElementString("ExtensionSchema", "");
                w.WriteEndElement();
            });
            foreach (var r in results ?? doc.Clashes.AllResults)
            {
                string topic = r.Guid == Guid.Empty ? Guid.NewGuid().ToString() : r.Guid.ToString();
                string vpGuid = Guid.NewGuid().ToString();
                var png = snapshot?.Invoke(r);
                var i1 = doc.Item(r.Item1.Node);
                var i2 = doc.Item(r.Item2.Node);
                Put(zip, $"{topic}/markup.bcf", w => Markup(w, doc, r, topic, vpGuid, i1, i2, png != null));
                Put(zip, $"{topic}/viewpoint.bcfv", w => Viewpoint(w, r, vpGuid, i1, i2, doc.UnitsPerMetre));
                if (png != null)
                {
                    var e = zip.CreateEntry($"{topic}/snapshot.png", CompressionLevel.NoCompression);
                    using var s = e.Open();
                    s.Write(png);
                }
            }
        }
        return ms.ToArray();
    }

    static void Markup(XmlWriter w, NwdDocument doc, ClashResult r, string topic, string vpGuid, ItemInfo i1, ItemInfo i2, bool hasSnapshot)
    {
        string created = (r.Found ?? DateTime.UtcNow).ToString("yyyy-MM-ddTHH:mm:ssZ", Inv);
        w.WriteStartElement("Markup");
        w.WriteStartElement("Topic");
        w.WriteAttributeString("Guid", topic);
        w.WriteAttributeString("TopicType", "Clash");
        w.WriteAttributeString("TopicStatus", r.Status.ToString());
        w.WriteElementString("Title", $"{r.Test.Name}: {r.Name}");
        var priority = ClashTable.Priority(r);
        if (priority.Length > 0) w.WriteElementString("Priority", priority);   // BCF 2.1 puts it after the title
        w.WriteElementString("Labels", r.Test.Name);
        if (r.Test.FolderPath.Length > 0) w.WriteElementString("Labels", r.Test.FolderPath);
        var level = ClashTable.Level(doc, r);
        if (level.Length > 0) w.WriteElementString("Labels", level);
        w.WriteElementString("CreationDate", created);
        w.WriteElementString("CreationAuthor", "Navisworks Clash Detective");
        if (r.AssignedTo.Length > 0) w.WriteElementString("AssignedTo", r.AssignedTo);
        w.WriteElementString("Description", Describe(r, i1, i2, doc.UnitsPerMetre));
        w.WriteEndElement();
        foreach (var c in r.Comments)
        {
            w.WriteStartElement("Comment");
            w.WriteAttributeString("Guid", Guid.NewGuid().ToString());
            w.WriteElementString("Date", (c.Time ?? r.Found ?? DateTime.UtcNow).ToString("yyyy-MM-ddTHH:mm:ssZ", Inv));
            w.WriteElementString("Author", c.Author.Length > 0 ? c.Author : "unknown");
            w.WriteElementString("Comment", c.Body);
            w.WriteStartElement("Viewpoint");
            w.WriteAttributeString("Guid", vpGuid);
            w.WriteEndElement();
            w.WriteEndElement();
        }
        w.WriteStartElement("Viewpoints");
        w.WriteAttributeString("Guid", vpGuid);
        w.WriteElementString("Viewpoint", "viewpoint.bcfv");
        if (hasSnapshot) w.WriteElementString("Snapshot", "snapshot.png");
        w.WriteEndElement();
        w.WriteEndElement();
    }

    public static string Describe(ClashResult r, ItemInfo i1, ItemInfo i2, double units = 1)
    {
        var sb = new StringBuilder();
        sb.Append($"Status: {r.Status}. Distance: {ClashTable.Mm(r.Distance)} mm. Found: {ClashTable.Date(r.Found)}.\n");
        sb.Append($"Item 1: {i1.Label} ({i1.Category}) in {i1.Model}\n");
        sb.Append($"Item 2: {i2.Label} ({i2.Category}) in {i2.Model}\n");
        sb.Append($"Clash point (m): {(r.Point[0] / units).ToString("0.000", Inv)}, {(r.Point[1] / units).ToString("0.000", Inv)}, {(r.Point[2] / units).ToString("0.000", Inv)}");
        return sb.ToString();
    }

    static void Viewpoint(XmlWriter w, ClashResult r, string vpGuid, ItemInfo i1, ItemInfo i2, double units)
    {
        w.WriteStartElement("VisualizationInfo");
        w.WriteAttributeString("Guid", vpGuid);
        w.WriteStartElement("Components");
        var items = new[] { (i1, "FFE53935"), (i2, "FF43A047") }.Where(x => x.Item1.IfcGuid.Length == 22).ToList();
        if (items.Count > 0)
        {
            w.WriteStartElement("Selection");
            foreach (var (it, _) in items) Component(w, it);
            w.WriteEndElement();
        }
        w.WriteStartElement("Visibility");
        w.WriteAttributeString("DefaultVisibility", "true");
        w.WriteEndElement();
        if (items.Count > 0)
        {
            w.WriteStartElement("Coloring");
            foreach (var (it, color) in items)
            {
                w.WriteStartElement("Color");
                w.WriteAttributeString("Color", color);
                Component(w, it);
                w.WriteEndElement();
            }
            w.WriteEndElement();
        }
        w.WriteEndElement();

        double[] pos, dir, up;
        double fov = 60;
        if (r.Viewpoint is { } vp)
        {
            // BCF is in metres; the file can be in feet
            pos = vp.Position.Select(v => v / units).ToArray(); dir = vp.Direction; up = vp.Up;
            if (vp.Projection == Projection.Orthographic)
            {
                // BCF: ViewToWorldScale is the vertical extent of the view in metres
                w.WriteStartElement("OrthogonalCamera");
                Vec(w, "CameraViewPoint", pos);
                Vec(w, "CameraDirection", dir);
                Vec(w, "CameraUpVector", up);
                w.WriteElementString("ViewToWorldScale", (vp.ViewHeight / units).ToString("0.###", Inv));
                w.WriteEndElement();
                w.WriteEndElement();
                return;
            }
            fov = Math.Clamp(vp.FieldOfView * 180 / Math.PI, 1, 160);
        }
        else
        {
            // look at the clash point from above and to the side, 8 m away
            dir = Norm([-1, -1, -0.8]);
            pos = [r.Point[0] / units - 8 * dir[0], r.Point[1] / units - 8 * dir[1], r.Point[2] / units - 8 * dir[2]];
            up = [0, 0, 1];
        }
        w.WriteStartElement("PerspectiveCamera");
        Vec(w, "CameraViewPoint", pos);
        Vec(w, "CameraDirection", dir);
        Vec(w, "CameraUpVector", up);
        w.WriteElementString("FieldOfView", fov.ToString("0.###", Inv));
        w.WriteEndElement();
        w.WriteEndElement();
    }

    static void Component(XmlWriter w, ItemInfo it)
    {
        w.WriteStartElement("Component");
        w.WriteAttributeString("IfcGuid", it.IfcGuid);
        if (it.IsRevit) w.WriteElementString("OriginatingSystem", "Autodesk Revit");
        if (it.ElementId.Length > 0) w.WriteElementString("AuthoringToolId", it.ElementId);
        w.WriteEndElement();
    }

    static double[] Norm(double[] v)
    {
        double l = Math.Sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
        return [v[0] / l, v[1] / l, v[2] / l];
    }

    static void Vec(XmlWriter w, string name, double[] v)
    {
        w.WriteStartElement(name);
        w.WriteElementString("X", v[0].ToString("R", Inv));
        w.WriteElementString("Y", v[1].ToString("R", Inv));
        w.WriteElementString("Z", v[2].ToString("R", Inv));
        w.WriteEndElement();
    }

    static void Put(ZipArchive zip, string name, Action<XmlWriter> body)
    {
        var e = zip.CreateEntry(name, CompressionLevel.Optimal);
        using var s = e.Open();
        using var w = XmlWriter.Create(s, new XmlWriterSettings { Encoding = new UTF8Encoding(false), Indent = true });
        w.WriteStartDocument();
        body(w);
        w.WriteEndDocument();
    }
}
