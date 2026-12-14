using System.Net;
using System.Text;
using NavisEagles.Nwd.Clash;

namespace NavisEagles.Nwd.Reports;

/// <summary>A self-contained HTML clash report (one file, opens in any browser, prints well).</summary>
public static class HtmlReport
{
    static string H(string s) => WebUtility.HtmlEncode(s);

    public static byte[] Write(NwdDocument doc, IEnumerable<ClashResult>? only = null, Func<ClashResult, byte[]?>? snapshot = null)
    {
        var results = (only ?? doc.Clashes.AllResults).ToList();
        var byTest = results.GroupBy(r => r.Test).ToList();
        var sb = new StringBuilder();
        string title = Path.GetFileName(doc.Path);
        sb.Append("<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">");
        sb.Append($"<title>Clash report: {H(title)}</title><style>{Css}</style></head><body>");
        sb.Append($"<header><h1>Clash report</h1><p class=\"sub\">{H(title)} · {results.Count} clashes in {byTest.Count} tests · generated {DateTime.Now:yyyy-MM-dd HH:mm}</p></header>");

        sb.Append("<h2>Summary</h2><table class=\"sum\"><thead><tr>");
        foreach (var c in ClashTable.SummaryColumns) sb.Append($"<th>{H(c)}</th>");
        sb.Append("</tr></thead><tbody>");
        // tests are linked by position: tests in different folders can have the same name
        var tests = doc.Clashes.Tests;
        foreach (var (row, t) in ClashTable.SummaryRows(doc).Zip(tests))
        {
            if (!byTest.Any(g => g.Key == t)) continue;
            sb.Append("<tr>");
            for (int i = 0; i < row.Length; i++)
                sb.Append(i == 0 ? $"<td><a href=\"#t{tests.IndexOf(t)}\">{H(row[i])}</a></td>" : $"<td>{H(row[i])}</td>");
            sb.Append("</tr>");
        }
        sb.Append("</tbody></table>");

        foreach (var g in byTest)
        {
            var t = g.Key;
            string folder = t.FolderPath.Length > 0 ? $"<span class=\"folder\">{H(t.FolderPath)} /</span> " : "";
            sb.Append($"<section id=\"t{tests.IndexOf(t)}\"><h2>{folder}{H(t.Name)}</h2>");
            sb.Append($"<p class=\"sub\">{H(t.SelectionA)} vs {H(t.SelectionB)} · tolerance {ClashTable.Mm(t.Tolerance)} mm · last run {ClashTable.Date(t.LastRun)}</p>");
            foreach (var r in g)
            {
                var i1 = doc.Item(r.Item1.Node);
                var i2 = doc.Item(r.Item2.Node);
                sb.Append("<article class=\"clash\">");
                var png = snapshot?.Invoke(r);
                if (png != null) sb.Append($"<img alt=\"\" src=\"data:image/png;base64,{Convert.ToBase64String(png)}\">");
                sb.Append("<div class=\"body\">");
                sb.Append($"<h3>{H(r.Name)} <span class=\"st {r.Status.ToString().ToLowerInvariant()}\">{r.Status}</span>");
                var custom = ClashTable.CustomStatus(r);
                if (custom.Length > 0) sb.Append($" <span class=\"st\">{H(custom)}</span>");
                var priority = ClashTable.Priority(r);
                if (priority.Length > 0) sb.Append($" <span class=\"st\">{H(priority)} priority</span>");
                if (r.Group != null) sb.Append($" <span class=\"grp\">{H(r.Group.Name)}</span>");
                sb.Append("</h3>");
                sb.Append("<dl>");
                Dd(sb, "Distance", ClashTable.Mm(r.Distance) + " mm");
                Dd(sb, "Level", ClashTable.Level(doc, r));
                Dd(sb, "Found", ClashTable.Date(r.Found));
                Dd(sb, "Assigned to", r.AssignedTo);
                Dd(sb, "Approved by", r.ApprovedBy.Length > 0 ? $"{r.ApprovedBy} {ClashTable.Date(r.Approved)}" : "");
                Dd(sb, "Clash point", $"{ClashTable.M(r.Point[0], doc)}, {ClashTable.M(r.Point[1], doc)}, {ClashTable.M(r.Point[2], doc)} m");
                sb.Append("</dl><div class=\"items\">");
                Item(sb, "Item 1", "i1", i1);
                Item(sb, "Item 2", "i2", i2);
                sb.Append("</div>");
                if (r.Comments.Count > 0)
                {
                    sb.Append("<ul class=\"comments\">");
                    foreach (var c in r.Comments)
                        sb.Append($"<li><b>{H(c.Author)}</b> <span class=\"sub\">{ClashTable.Date(c.Time)}</span><br>{H(c.Body)}</li>");
                    sb.Append("</ul>");
                }
                sb.Append("</div></article>");
            }
            sb.Append("</section>");
        }
        sb.Append("</body></html>");
        return new UTF8Encoding(false).GetBytes(sb.ToString());
    }


    static void Dd(StringBuilder sb, string k, string v)
    {
        if (v.Length > 0) sb.Append($"<dt>{H(k)}</dt><dd>{H(v)}</dd>");
    }

    static void Item(StringBuilder sb, string label, string cls, ItemInfo i)
    {
        sb.Append($"<div class=\"item {cls}\"><h4>{label}</h4><dl>");
        Dd(sb, "Name", i.Name);
        Dd(sb, "Category", i.Category);
        Dd(sb, "Family / type", i.Family.Length > 0 ? $"{i.Family}: {i.TypeName}" : i.TypeName);
        Dd(sb, "Element ID", i.ElementId);
        Dd(sb, "IFC GUID", i.IfcGuid);
        Dd(sb, "Layer", i.Layer);
        Dd(sb, "Model", i.Model);
        sb.Append("</dl></div>");
    }

    const string Css = """
        :root{font-family:Segoe UI,system-ui,sans-serif;color:#1d2733;font-size:14px}
        body{max-width:1200px;margin:24px auto;padding:0 20px}
        h1{margin:0;font-size:24px}h2{margin:28px 0 4px;font-size:18px;border-bottom:2px solid #d6dde6;padding-bottom:4px}
        h3{margin:0 0 6px;font-size:15px}h4{margin:0 0 4px;font-size:13px}
        .sub{color:#5b6b7c;margin:2px 0 12px}
        table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #e3e8ee;padding:5px 8px;text-align:left;font-size:13px}
        th{background:#eef2f6}
        .clash{display:flex;gap:14px;border:1px solid #dde3ea;border-radius:8px;padding:12px;margin:10px 0;break-inside:avoid}
        .clash img{width:320px;height:auto;border-radius:6px;border:1px solid #dde3ea;align-self:flex-start}
        .body{flex:1;min-width:0}
        dl{display:grid;grid-template-columns:max-content 1fr;gap:2px 12px;margin:0 0 8px}dt{color:#5b6b7c}dd{margin:0;overflow-wrap:anywhere}
        .items{display:grid;grid-template-columns:1fr 1fr;gap:10px}
        .item{border-left:4px solid;padding:4px 10px;background:#fafbfc}.i1{border-color:#e53935}.i2{border-color:#43a047}
        .st{font-size:12px;padding:1px 8px;border-radius:10px;color:#fff;vertical-align:middle}
        .new{background:#d32f2f}.active{background:#ef6c00}.reviewed{background:#1976d2}.approved{background:#2e7d32}.resolved{background:#7b8a99}
        .grp{font-size:12px;color:#5b6b7c;font-weight:normal}
        .folder{color:#5b6b7c;font-weight:normal}
        .comments{margin:6px 0 0;padding-left:18px}
        @media print{body{margin:0}.clash{page-break-inside:avoid}}
        """;
}
