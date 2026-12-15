using System.Text.Json;
using NavisEagles.Nwd.Review;

namespace NavisEagles.Nwd.Api;

// The review: viewpoints with section cuts, markups and comments made in this program, kept per NWD
// in the settings folder and exported as Navisworks viewpoints XML for someone with Navisworks Manage
// to import into the NWD.
public sealed partial class ViewerApi
{
    ReviewStore? reviewStore;
    ReviewStore Reviews => reviewStore ??= new ReviewStore(SettingsDirectory);

    public sealed record ReviewExportRequest(List<ReviewView>? Views);

    ApiResponse Review(string method, string[] seg, byte[]? body)
    {
        var d = doc;
        if (d == null) return ApiResponse.Error(409, "No file is open.");
        string action = seg.Length > 2 ? seg[2] : "";
        switch (method, action)
        {
            case ("GET", ""):
            {
                var r = Reviews.Load(d.Path);
                return ApiResponse.Json(new
                {
                    user = Environment.UserName,
                    file = Path.GetFileName(d.Path),
                    stored = Reviews.FileFor(d.Path),
                    unitsPerMetre = d.UnitsPerMetre,
                    views = r.Views,
                });
            }
            case ("POST", "save"):
            {
                ReviewFile? r;
                try { r = JsonSerializer.Deserialize<ReviewFile>(body ?? [], JsonOptions); }
                catch (JsonException e) { return ApiResponse.Error(400, $"The review could not be read ({e.Message})."); }
                if (r == null) return ApiResponse.Error(400, "No review was sent.");
                try { Reviews.Save(d.Path, r); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException)
                {
                    return ApiResponse.Error(500, $"The review could not be saved: {e.Message}");
                }
                return ApiResponse.Json(new { saved = true, count = r.Views.Count });
            }
            case ("POST", "export"):
            {
                ReviewExportRequest? q;
                try { q = JsonSerializer.Deserialize<ReviewExportRequest>(body ?? [], JsonOptions); }
                catch (JsonException e) { return ApiResponse.Error(400, $"The viewpoints could not be read ({e.Message})."); }
                var views = q?.Views ?? Reviews.Load(d.Path).Views;
                if (views.Count == 0) return ApiResponse.Error(400, "There are no review viewpoints to export.");
                var b = d.ModelBounds;
                var xml = NavisXml.Write(views, d.UnitsPerMetre, Path.GetFileName(d.Path), b?.Min, b?.Max);
                return new ApiResponse(200, "application/xml; charset=utf-8", xml, Path.GetFileNameWithoutExtension(d.Path) + " review.xml");
            }
            case ("POST", "import"):
            {
                try
                {
                    var views = NavisXml.Read(body ?? [], d.UnitsPerMetre);
                    return ApiResponse.Json(new { views });
                }
                catch (InvalidDataException e) { return ApiResponse.Error(400, e.Message); }
            }
        }
        return ApiResponse.Error(404, "Not found");
    }
}
