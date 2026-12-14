using System.Globalization;
using NavisEagles.Nwd.Clash;

namespace NavisEagles.Nwd.Reports;

/// <summary>The clash results as rows of text, shared by the Excel, CSV and HTML reports.</summary>
public static class ClashTable
{
    static readonly CultureInfo Inv = CultureInfo.InvariantCulture;

    public static readonly string[] Columns =
    [
        "Test", "Test folder", "Group", "Clash", "Status", "Custom status", "Priority", "Distance (mm)", "Level", "Found", "Assigned to", "Approved by", "Approved",
        "Clash point X (m)", "Clash point Y (m)", "Clash point Z (m)",
        "Item 1 model", "Item 1 name", "Item 1 category", "Item 1 family", "Item 1 type", "Item 1 Element ID", "Item 1 IFC GUID", "Item 1 layer",
        "Item 2 model", "Item 2 name", "Item 2 category", "Item 2 family", "Item 2 type", "Item 2 Element ID", "Item 2 IFC GUID", "Item 2 layer",
        "Comments",
    ];

    public static string Date(DateTime? d) => d?.ToString("yyyy-MM-dd HH:mm", Inv) ?? "";

    public static string Mm(double metres) => (metres * 1000).ToString("0.0", Inv);

    public static string Level(NwdDocument doc, ClashResult r)
    {
        var a = doc.Item(r.Item1.Node).Level;
        var b = doc.Item(r.Item2.Node).Level;
        return a.Length > 0 ? a : b;
    }

    /// <summary>A status name typed in Navisworks for the clash, or else for its group; "" if none.</summary>
    public static string CustomStatus(ClashResult r) =>
        r.CustomStatus.Length > 0 ? r.CustomStatus : r.Group?.CustomStatus ?? "";

    /// <summary>The clash's priority: High, Medium or Low, or "" if none was set. Navisworks keeps
    /// priorities on groups (no priority of a single clash has been found in a file yet).</summary>
    public static string Priority(ClashResult r) => PriorityName(r.Group?.Priority ?? ClashPriority.NotSet);

    public static string PriorityName(ClashPriority p) => p == ClashPriority.NotSet ? "" : p.ToString();

    /// <summary>A coordinate of the file in metres, to the millimetre.</summary>
    public static string M(double v, NwdDocument doc) => (v / doc.UnitsPerMetre).ToString("0.000", Inv);

    public static string Comments(ClashResult r) =>
        string.Join("\n", r.Comments.Select(c => $"{Date(c.Time)} {c.Author}: {c.Body}".Trim()));

    public static IEnumerable<string[]> Rows(NwdDocument doc, IEnumerable<ClashResult>? results = null)
    {
        foreach (var r in results ?? doc.Clashes.AllResults)
        {
            var i1 = doc.Item(r.Item1.Node);
            var i2 = doc.Item(r.Item2.Node);
            yield return
            [
                r.Test.Name, r.Test.FolderPath, r.Group?.Name ?? "", r.Name, r.Status.ToString(), CustomStatus(r), Priority(r), Mm(r.Distance), Level(doc, r), Date(r.Found),
                r.AssignedTo, r.ApprovedBy, Date(r.Approved),
                M(r.Point[0], doc), M(r.Point[1], doc), M(r.Point[2], doc),
                i1.Model, i1.Name, i1.Category, i1.Family, i1.TypeName, i1.ElementId, i1.IfcGuid, i1.Layer,
                i2.Model, i2.Name, i2.Category, i2.Family, i2.TypeName, i2.ElementId, i2.IfcGuid, i2.Layer,
                Comments(r),
            ];
        }
    }

    public static string[] SummaryColumns => ["Test", "Selection A", "Selection B", "Tolerance (mm)", "Last run", "Total", "New", "Active", "Reviewed", "Approved", "Resolved", "Test folder"];

    public static IEnumerable<string[]> SummaryRows(NwdDocument doc)
    {
        foreach (var t in doc.Clashes.Tests)
        {
            int C(ClashStatus s) => t.Results.Count(r => r.Status == s);
            yield return
            [
                t.Name, t.SelectionA, t.SelectionB, Mm(t.Tolerance), Date(t.LastRun), t.Results.Count.ToString(Inv),
                C(ClashStatus.New).ToString(Inv), C(ClashStatus.Active).ToString(Inv), C(ClashStatus.Reviewed).ToString(Inv),
                C(ClashStatus.Approved).ToString(Inv), C(ClashStatus.Resolved).ToString(Inv), t.FolderPath,
            ];
        }
    }

    /// <summary>
    /// What became of a clash in a newer file (Compare), added as the last columns: the outcome and a sentence on it.
    /// </summary>
    public delegate (string Now, string Note) NowOf(ClashResult r);

    public static readonly string[] NowColumns = ["Now (in the newer file)", "Now: details"];

    static IEnumerable<string[]> WithNow(NwdDocument doc, IEnumerable<ClashResult>? results, NowOf? now)
    {
        var list = (results ?? doc.Clashes.AllResults).ToList();
        if (now == null) return Rows(doc, list);
        return Rows(doc, list).Zip(list, (row, r) => { var (n, note) = now(r); return (string[])[.. row, n, note]; });
    }

    public static byte[] Csv(NwdDocument doc, IEnumerable<ClashResult>? results = null, NowOf? now = null)
    {
        var sb = new System.Text.StringBuilder();
        void Line(IEnumerable<string> cells) => sb.Append(string.Join(",", cells.Select(Quote))).Append("\r\n");
        Line(now == null ? Columns : [.. Columns, .. NowColumns]);
        foreach (var row in WithNow(doc, results, now)) Line(row);
        var bom = new System.Text.UTF8Encoding(true);
        return [.. bom.GetPreamble(), .. bom.GetBytes(sb.ToString())];
    }

    static string Quote(string s) =>
        s.IndexOfAny([',', '"', '\n', '\r']) >= 0 ? "\"" + s.Replace("\"", "\"\"") + "\"" : s;

    public static byte[] Xlsx(NwdDocument doc, IEnumerable<ClashResult>? results = null, NowOf? now = null)
    {
        var x = new XlsxWriter();
        var summary = new List<string[]> { SummaryColumns };
        summary.AddRange(SummaryRows(doc));
        x.AddSheet("Summary", summary, numericColumns: [3, 5, 6, 7, 8, 9, 10]);
        var rows = new List<string[]> { now == null ? Columns : [.. Columns, .. NowColumns] };
        rows.AddRange(WithNow(doc, results, now));
        x.AddSheet("Clashes", rows, numericColumns: [7, 13, 14, 15]);
        return x.Save();
    }
}
