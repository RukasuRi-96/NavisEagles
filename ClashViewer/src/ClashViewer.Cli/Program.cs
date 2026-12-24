using System.Diagnostics;
using System.Net;
using NavisEagles.Nwd;
using NavisEagles.Nwd.Api;
using NavisEagles.Nwd.Model;
using NavisEagles.Nwd.Reports;

// clashview: command-line companion of the NavisEagles.
//   clashview info   <file.nwd>
//   clashview export <file.nwd> [--xlsx out.xlsx] [--csv out.csv] [--bcf out.bcfzip] [--html out.html]
//   clashview props  <file.nwd> <node> ...
//   clashview serve  <file.nwd> [--port 5178] [--ui folder]   (preview the viewer in a local browser)

if (args.Length < 2)
{
    Console.WriteLine("""
        clashview: read Navisworks clash results without Navisworks.

          clashview info   <file.nwd>
          clashview export <file.nwd> [--xlsx out.xlsx] [--csv out.csv] [--bcf out.bcfzip] [--html out.html]
          clashview props  <file.nwd> <node number> ...
          clashview serve  <file.nwd> [--port 5178] [--ui folder]

        With export and no output options, all four reports are written next to the file.
        """);
    return 1;
}

string cmd = args[0], file = args[1];
string? Opt(string name)
{
    int i = Array.IndexOf(args, name);
    return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
}

try
{
    switch (cmd)
    {
        case "info": return Info(file);
        case "export": return Export(file);
        case "props": return Props(file, args.Skip(2));
        case "serve": return Serve(file);
        default: Console.Error.WriteLine($"Unknown command '{cmd}'."); return 1;
    }
}
catch (Exception e) when (e is InvalidDataException or IOException or UnauthorizedAccessException)
{
    Console.Error.WriteLine("error: " + e.Message);
    return 2;
}

static NwdDocument Load(string file, bool geometry)
{
    var sw = Stopwatch.StartNew();
    var doc = NwdDocument.Open(file, null, geometry);
    Console.Error.WriteLine($"Read {Path.GetFileName(file)} in {sw.Elapsed.TotalSeconds:0.0} s.");
    foreach (var w in doc.Warnings) Console.Error.WriteLine("warning: " + w);
    return doc;
}

static int Info(string file)
{
    using var doc = Load(file, true);
    Console.WriteLine($"Objects {doc.Tree.Count:N0}, models {doc.Tree.ModelFiles().Count}, fragments {doc.Fragments?.Count:N0}, geometry blobs {doc.Geometry?.Count:N0}");
    Console.WriteLine("Timings: " + string.Join(", ", doc.Timings.Select(kv => $"{kv.Key} {kv.Value:0.00}s")));
    var views = doc.Views.All;
    Console.WriteLine($"Viewpoints {views.Count:N0}: {views.Count(v => v.Planes.Count > 0):N0} with section planes, {views.Count(v => v.Redlines.Count > 0):N0} with markups, {views.Count(v => v.Comments.Count > 0):N0} with comments");
    Console.WriteLine();
    Console.WriteLine($"{"Test",-40} {"Total",6} {"New",5} {"Active",6} {"Reviewed",8} {"Approved",8} {"Resolved",8}");
    foreach (var row in ClashTable.SummaryRows(doc))
        Console.WriteLine($"{Trim(row[0], 40),-40} {row[5],6} {row[6],5} {row[7],6} {row[8],8} {row[9],8} {row[10],8}");
    var first = doc.Clashes.AllResults.FirstOrDefault();
    if (first != null && doc.Geometry != null)
    {
        var sw = Stopwatch.StartNew();
        SceneBuilder.Build(doc, first, new SceneOptions(), out var st);
        Console.WriteLine();
        Console.WriteLine($"3D check on {first.Name}: {st.ItemFragments} item parts, {st.ContextFragments} nearby parts, {st.Triangles:N0} triangles, {st.BoxFallbacks} shown as boxes, {sw.ElapsedMilliseconds} ms");
    }
    return 0;
}

static string Trim(string s, int n) => s.Length <= n ? s : s[..(n - 1)] + "…";

int Export(string file)
{
    using var doc = Load(file, false);
    string stem = Path.Combine(Path.GetDirectoryName(Path.GetFullPath(file))!, Path.GetFileNameWithoutExtension(file) + " clashes");
    var outputs = new List<(string Path, Func<byte[]> Make)>();
    if (Opt("--xlsx") is { } x) outputs.Add((x, () => ClashTable.Xlsx(doc)));
    if (Opt("--csv") is { } c) outputs.Add((c, () => ClashTable.Csv(doc)));
    if (Opt("--bcf") is { } b) outputs.Add((b, () => BcfWriter.Write(doc)));
    if (Opt("--html") is { } h) outputs.Add((h, () => HtmlReport.Write(doc)));
    if (outputs.Count == 0)
        outputs.AddRange([(stem + ".xlsx", () => ClashTable.Xlsx(doc)), (stem + ".csv", () => ClashTable.Csv(doc)),
            (stem + ".bcfzip", () => BcfWriter.Write(doc)), (stem + ".html", () => HtmlReport.Write(doc))]);
    foreach (var (path, make) in outputs)
    {
        File.WriteAllBytes(path, make());
        Console.WriteLine("Wrote " + path);
    }
    return 0;
}

static int Props(string file, IEnumerable<string> nodes)
{
    using var doc = Load(file, false);
    foreach (var a in nodes)
    {
        int n = int.Parse(a) - 1;
        var info = doc.Item(n);
        Console.WriteLine($"== {n + 1}: {info.Path}");
        Console.WriteLine($"   type '{doc.Tree.ClassName(n)}', element {info.ElementId}, IFC {info.IfcGuid}");
        foreach (var cat in doc.PropertiesOf(n))
            Console.WriteLine($"  [{cat.Name}] " + string.Join("; ", cat.Properties.Select(p => $"{p.Name}={p.Display(info.IsRevit)}")));
    }
    return 0;
}

int Serve(string file)
{
    int port = int.TryParse(Opt("--port"), out var p) ? p : 5178;
    string ui = Opt("--ui") ?? FindUi();
    // --update-source <url> (for testing the Update dialog against a local copy of the releases API)
    var updater = Opt("--update-source") is { } src
        ? new NavisEagles.Nwd.Update.Updater(new Version(Opt("--version") ?? "0.1.0"), Path.Combine(Path.GetTempPath(), "clashview-updates"), Path.GetTempPath(), src)
        : null;
    using var api = new ViewerApi { SettingsDirectory = Opt("--settings"), Updates = updater };
    api.Open(Path.GetFullPath(file));
    var listener = new HttpListener();
    listener.Prefixes.Add($"http://127.0.0.1:{port}/");
    listener.Start();
    Console.WriteLine($"NavisEagles preview at http://127.0.0.1:{port}/  (Ctrl+C to stop)");
    while (true)
    {
        var ctx = listener.GetContext();
        _ = Task.Run(() => HandleRequest(ctx, api, ui));
    }
}

static void HandleRequest(HttpListenerContext ctx, ViewerApi api, string ui)
{
    try
    {
        var req = ctx.Request;
        string path = req.Url!.AbsolutePath;
        ApiResponse res;
        if (path.StartsWith("/api/"))
        {
            byte[]? body = null;
            if (req.HasEntityBody) { using var ms = new MemoryStream(); req.InputStream.CopyTo(ms); body = ms.ToArray(); }
            res = api.Handle(req.HttpMethod, path, req.QueryString, body);
        }
        else
        {
            string rel = path == "/" ? "index.html" : Uri.UnescapeDataString(path.TrimStart('/'));
            string full = Path.GetFullPath(Path.Combine(ui, rel));
            if (!full.StartsWith(Path.GetFullPath(ui)) || !File.Exists(full)) res = ApiResponse.Error(404, "Not found");
            else res = new ApiResponse(200, MimeType(full), File.ReadAllBytes(full));
        }
        ctx.Response.StatusCode = res.Status;
        ctx.Response.ContentType = res.ContentType;
        ctx.Response.Headers["Cache-Control"] = "no-store";
        if (res.FileName != null) ctx.Response.Headers["Content-Disposition"] = $"attachment; filename=\"{res.FileName}\"";
        ctx.Response.OutputStream.Write(res.Body);
        ctx.Response.Close();
    }
    catch (Exception e)
    {
        Console.Error.WriteLine(e.Message);
        try { ctx.Response.Abort(); } catch { }
    }
}

static string MimeType(string f) => Path.GetExtension(f).ToLowerInvariant() switch
{
    ".html" => "text/html; charset=utf-8",
    ".js" or ".mjs" => "text/javascript; charset=utf-8",
    ".css" => "text/css; charset=utf-8",
    ".svg" => "image/svg+xml",
    ".png" => "image/png",
    ".ico" => "image/x-icon",
    ".json" => "application/json",
    _ => "application/octet-stream",
};

static string FindUi()
{
    for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
    {
        foreach (var cand in new[] { Path.Combine(dir.FullName, "ui"), Path.Combine(dir.FullName, "ClashViewer", "ui") })
            if (File.Exists(Path.Combine(cand, "index.html"))) return cand;
    }
    throw new DirectoryNotFoundException("Could not find the ui folder; pass --ui <folder>.");
}
