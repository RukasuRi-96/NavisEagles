using System.Text.Json;
using NavisEagles.Nwd.Clash;
using NavisEagles.Nwd.Compare;
using NavisEagles.Nwd.Reports;

namespace NavisEagles.Nwd.Api;

/// <summary>
/// Compare: a second, newer file ("after") is opened next to the one with the clash report ("before"),
/// and every clash of the report is checked again against the newer models.
/// </summary>
public sealed partial class ViewerApi
{
    readonly object compareGate = new();
    NwdDocument? after;
    ClashComparer? comparer;
    CancellationTokenSource? compareCancel;
    string cState = "none", cStage = "", cError = "", cFile = "";
    double cFraction;
    int cGeneration;

    /// <summary>Opens the newer file in the background; the comparison starts once both files are open.</summary>
    public void OpenAfter(string path)
    {
        int gen;
        StopComparison();
        lock (compareGate)
        {
            gen = ++cGeneration;
            after?.Dispose();
            after = null;
            cState = "loading"; cStage = "Opening"; cFraction = 0; cError = ""; cFile = path;
        }
        Task.Run(() =>
        {
            try
            {
                var d = NwdDocument.Open(path, new SyncProgress(p =>
                {
                    lock (compareGate) if (gen == cGeneration) { cStage = p.Stage; cFraction = p.Fraction; }
                }));
                lock (compareGate)
                {
                    if (gen != cGeneration) { d.Dispose(); return; }
                    after = d;
                }
                StartComparison();
            }
            catch (Exception e)
            {
                lock (compareGate)
                {
                    if (gen != cGeneration) return;
                    cState = "error";
                    cError = e is InvalidDataException or IOException or UnauthorizedAccessException
                        ? e.Message
                        : $"Could not read this file ({e.GetType().Name}: {e.Message}).";
                }
            }
        });
    }

    /// <summary>Closes the newer file.</summary>
    public void CloseAfter()
    {
        StopComparison();
        lock (compareGate)
        {
            cGeneration++;
            after?.Dispose();
            after = null;
            cState = "none"; cStage = ""; cError = ""; cFile = ""; cFraction = 0;
        }
    }

    void StopComparison()
    {
        lock (compareGate)
        {
            compareCancel?.Cancel();
            compareCancel = null;
            comparer = null;
            if (after != null && cState is "checking" or "ready") { cState = "waiting"; cStage = "Waiting for the clash report"; }
        }
    }

    /// <summary>Starts checking the clashes when both files are open.</summary>
    void StartComparison()
    {
        NwdDocument? b;
        lock (gate) b = state == "ready" ? doc : null;
        CancellationTokenSource cts;
        ClashComparer cmp;
        lock (compareGate)
        {
            if (after == null) return;
            if (b == null) { cState = "waiting"; cStage = "Waiting for the clash report"; return; }
            compareCancel?.Cancel();
            cts = compareCancel = new CancellationTokenSource();
            cmp = comparer = new ClashComparer(b, after);
            cState = "checking"; cStage = "Finding the clash items"; cFraction = 0;
        }
        Task.Run(() =>
        {
            try
            {
                cmp.Run(cts.Token, new SyncProgress2(f =>
                {
                    lock (compareGate) if (comparer == cmp) { cStage = "Checking the clashes"; cFraction = f; }
                }));
                lock (compareGate) if (comparer == cmp) { cState = "ready"; cStage = "Ready"; cFraction = 1; }
                MemoryTrim.Soon();
            }
            catch (OperationCanceledException) { }
            catch (Exception e)
            {
                // a file closed while it was being read, or a form this version cannot read
                lock (compareGate)
                    if (comparer == cmp) { cState = "error"; cError = $"The clashes could not be checked ({e.Message.TrimEnd('.')})."; }
            }
        });
    }

    sealed class SyncProgress2(Action<double> a) : IProgress<double>
    {
        public void Report(double value) => a(value);
    }

    ApiResponse Compare(string method, string[] seg, byte[]? body)
    {
        string action = seg.Length > 2 ? seg[2] : "status";
        if (method == "POST" && action == "open")
        {
            var req = JsonSerializer.Deserialize<OpenRequest>(body ?? [], JsonOptions);
            if (req?.Path is not { Length: > 0 } p || !File.Exists(p)) return ApiResponse.Error(400, "File not found.");
            OpenAfter(p);
            return CompareStatusResponse();
        }
        if (method == "POST" && action == "close") { CloseAfter(); return CompareStatusResponse(); }
        if (action == "status") return CompareStatusResponse();

        ClashComparer? cmp; NwdDocument? a;
        lock (compareGate) { cmp = comparer; a = after; }
        if (a == null) return ApiResponse.Error(409, "No newer file is open.");
        switch (action)
        {
            case "doc":
                return ApiResponse.Json(new
                {
                    file = a.Path, name = Path.GetFileName(a.Path), size = a.Container.FileLength,
                    models = a.Tree.ModelFiles().Select(i => a.Tree.Name(i)).ToList(),
                    warnings = a.Warnings, unitsPerMetre = a.UnitsPerMetre,
                });
            case "nodes" when seg.Length == 5 && seg[4] == "properties" && int.TryParse(seg[3], out int node):
                return ApiResponse.Json(Properties(a, node));
        }
        if (cmp == null) return ApiResponse.Error(409, "The comparison has not started yet.");
        switch (action)
        {
            case "results" when seg.Length == 3:
                return ApiResponse.Json(cmp.Results.Values.Select(ResultSummary));
            case "results" when seg.Length == 4 && int.TryParse(seg[3], out int id):
            {
                var res = cmp.Before.Clashes.AllResults.FirstOrDefault(r => r.Id == id);
                if (res == null) return ApiResponse.Error(404, "No such clash.");
                var c = cmp.Results.GetValueOrDefault(id);
                var (n1, why1) = cmp.Find(res.Item1.Node);
                var (n2, why2) = cmp.Find(res.Item2.Node);
                object Item(int n, string why) => n < 0
                    ? new { found = false, why } as object
                    : new { found = true, summary = ItemSummary(a.Item(n)), path = a.Item(n).Path, properties = Properties(a, n) };
                return ApiResponse.Json(new
                {
                    result = c == null ? null : ResultSummary(c),
                    item1 = Item(n1, why1),
                    item2 = Item(n2, why2),
                });
            }
            case "scene" when method == "POST":
            {
                var q = JsonSerializer.Deserialize<SceneRequest>(body ?? [], JsonOptions) ?? new SceneRequest();
                if (q.Position is not { Length: 3 } || q.Direction is not { Length: 3 } || q.Up is not { Length: 3 })
                    return ApiResponse.Error(400, "Camera missing.");
                if (a.Geometry == null)
                    return ApiResponse.Error(409, a.Warnings.FirstOrDefault(w => w.StartsWith("The geometry", StringComparison.Ordinal) || w.Contains("3D model", StringComparison.Ordinal))
                        ?? "The newer file has no geometry to show.");
                var ids = (q.Clashes ?? []).Append(q.Clash ?? -1).Where(i => i >= 0).ToHashSet();
                var shown = cmp.Before.Clashes.AllResults.Where(r => ids.Contains(r.Id)).ToList();
                int[]? i1 = null, i2 = null;
                if (shown.Count > 0)
                {
                    i1 = shown.Select(r => cmp.Find(r.Item1.Node).Node).Where(n => n >= 0).Distinct().ToArray();
                    i2 = shown.Select(r => cmp.Find(r.Item2.Node).Node).Where(n => n >= 0).Distinct().ToArray();
                }
                return BuildView(a, q, i1, i2, cmp.Scale, cmp.Offset, cmp.Superseded);
            }
        }
        return ApiResponse.Error(404, "Not found");
    }

    /// <summary>The outcome of each clash for the Excel and CSV exports, once the newer file is checked; null before.</summary>
    ClashTable.NowOf? NowForExport()
    {
        ClashComparer? cmp;
        string file;
        lock (compareGate) { cmp = cState == "ready" ? comparer : null; file = Path.GetFileName(cFile); }
        if (cmp == null) return null;
        return r => cmp.Results.TryGetValue(r.Id, out var c)
            ? (NowName(c.Status), $"{c.Note} ({file})")
            : ("Not checked", "");
    }

    /// <summary>An outcome as the list shows it.</summary>
    public static string NowName(CompareStatus s) => s switch
    {
        CompareStatus.Resolved => "Resolved",
        CompareStatus.Clashing => "Still clashing",
        CompareStatus.UnderTolerance => "Under tolerance",
        CompareStatus.Deleted => "Deleted",
        CompareStatus.Pending => "Checking",
        _ => "Not checked",
    };

    static object ResultSummary(CompareResult c) => new
    {
        id = c.ClashId,
        status = c.Status.ToString(),
        note = c.Note,
        gap = double.IsNaN(c.Gap) ? (double?)null : double.IsInfinity(c.Gap) ? -1 : Math.Round(c.Gap, 4),
        overlap = double.IsNaN(c.Overlap) ? (double?)null : Math.Round(c.Overlap, 4),
        change1 = c.Change1,
        change2 = c.Change2,
        approximate = c.Approximate,
    };

    ApiResponse CompareStatusResponse()
    {
        lock (compareGate)
        {
            var cmp = comparer;
            var counts = cmp == null ? new Dictionary<string, int>()
                : cmp.Results.Values.GroupBy(r => r.Status.ToString()).ToDictionary(g => g.Key, g => g.Count());
            return ApiResponse.Json(new
            {
                state = cState, stage = cStage, fraction = cFraction, error = cError,
                file = cFile, name = Path.GetFileName(cFile),
                done = cmp?.Done ?? 0, total = cmp?.Total ?? 0, counts,
                warning = cmp?.Warning,
                aligned = cmp?.AlignedItems ?? 0, alignmentItems = cmp?.AlignmentItems ?? 0,
                superseded = cmp?.Matcher.Superseded.Count ?? 0,
                warnings = after?.Warnings ?? [],
                unitsPerMetre = after?.UnitsPerMetre ?? 1,
            });
        }
    }
}
