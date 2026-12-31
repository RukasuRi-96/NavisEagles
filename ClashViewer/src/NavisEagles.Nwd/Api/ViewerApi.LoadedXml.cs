using System.Text;
using NavisEagles.Nwd.Review;

namespace NavisEagles.Nwd.Api;

// Viewpoints XML files loaded to read in the Viewpoints screen with the NWD's own viewpoints: comments and markups
// from colleagues or other parties (Navisworks' Export Viewpoints), or exported by this program. Kept per NWD in the
// settings folder (see LoadedXmlStore) and read again each time, in the units of the NWD open.
public sealed partial class ViewerApi
{
    LoadedXmlStore? loadedXml;
    LoadedXmlStore LoadedXml => loadedXml ??= new LoadedXmlStore(SettingsDirectory);

    /// <summary>A loaded file as the Viewpoints screen shows it: its viewpoints, or why they could not be read.</summary>
    static object XmlFile(LoadedXmlFile f, double unitsPerMetre)
    {
        try
        {
            var views = NavisXml.Read(f.Xml, unitsPerMetre);
            return new { no = f.No, name = f.Name, added = f.Added, views, error = (string?)null };
        }
        catch (InvalidDataException e)
        {
            return new { no = f.No, name = f.Name, added = f.Added, views = new List<ReviewView>(), error = (string?)e.Message };
        }
    }

    ApiResponse ViewXml(string method, string[] seg, System.Collections.Specialized.NameValueCollection query, byte[]? body)
    {
        var d = doc;
        if (d == null) return ApiResponse.Error(409, "No file is open.");
        switch (method, seg.Length > 2 ? seg[2] : "")
        {
            case ("GET", ""):
                return ApiResponse.Json(new { files = LoadedXml.Load(d.Path).Files.Select(f => XmlFile(f, d.UnitsPerMetre)) });
            case ("POST", ""):
            {
                if (body == null || body.Length == 0) return ApiResponse.Error(400, "The file is empty.");
                if (body.Length > LoadedXmlStore.MaxBytes) return ApiResponse.Error(400, "The file is too large to be viewpoints XML.");
                string name = Path.GetFileName(query["name"] ?? "") is { Length: > 0 } n ? n : "viewpoints.xml";
                string xml = NavisXml.Text(body);
                List<ReviewView> views;
                try { views = NavisXml.Read(xml, d.UnitsPerMetre); }
                catch (InvalidDataException e) { return ApiResponse.Error(400, e.Message); }
                if (views.Count == 0) return ApiResponse.Error(400, "That file has no viewpoints with a camera.");
                LoadedXmlFile file;
                bool replaced;
                try { file = LoadedXml.Add(d.Path, name, xml, out replaced); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException)
                {
                    return ApiResponse.Error(500, $"The file could not be kept: {e.Message}");
                }
                return ApiResponse.Json(new { file = XmlFile(file, d.UnitsPerMetre), replaced });
            }
            case ("POST", var no) when seg.Length == 4 && seg[3] == "remove" && int.TryParse(no, out int n):
                try { return ApiResponse.Json(new { removed = LoadedXml.Remove(d.Path, n) }); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException)
                {
                    return ApiResponse.Error(500, $"The file could not be taken out of the list: {e.Message}");
                }
        }
        return ApiResponse.Error(404, "Not found");
    }
}
