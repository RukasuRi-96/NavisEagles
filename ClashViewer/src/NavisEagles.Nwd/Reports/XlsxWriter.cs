using System.IO.Compression;
using System.Security;
using System.Text;

namespace NavisEagles.Nwd.Reports;

/// <summary>Minimal Excel (.xlsx) writer: text and number cells, a bold frozen header row and an autofilter.</summary>
public sealed class XlsxWriter
{
    readonly List<(string Name, List<string[]> Rows, HashSet<int> Numeric)> sheets = new();

    public void AddSheet(string name, List<string[]> rows, IEnumerable<int>? numericColumns = null) =>
        sheets.Add((name, rows, new HashSet<int>(numericColumns ?? [])));

    public byte[] Save()
    {
        using var ms = new MemoryStream();
        using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, true))
        {
            Put(zip, "[Content_Types].xml",
                "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>" +
                "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">" +
                "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>" +
                "<Default Extension=\"xml\" ContentType=\"application/xml\"/>" +
                "<Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>" +
                "<Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/>" +
                string.Concat(sheets.Select((_, i) => $"<Override PartName=\"/xl/worksheets/sheet{i + 1}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>")) +
                "</Types>");
            Put(zip, "_rels/.rels",
                "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>" +
                "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">" +
                "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/>" +
                "</Relationships>");
            Put(zip, "xl/workbook.xml",
                "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>" +
                "<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets>" +
                string.Concat(sheets.Select((s, i) => $"<sheet name=\"{Esc(SheetName(s.Name))}\" sheetId=\"{i + 1}\" r:id=\"rId{i + 1}\"/>")) +
                "</sheets>" +
                "<definedNames>" + string.Concat(sheets.Select((s, i) =>
                    $"<definedName name=\"_xlnm._FilterDatabase\" localSheetId=\"{i}\" hidden=\"1\">'{Esc(SheetName(s.Name))}'!$A$1:${Col(Width(s.Rows) - 1)}${Math.Max(1, s.Rows.Count)}</definedName>")) +
                "</definedNames></workbook>");
            Put(zip, "xl/_rels/workbook.xml.rels",
                "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>" +
                "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">" +
                string.Concat(sheets.Select((_, i) => $"<Relationship Id=\"rId{i + 1}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet{i + 1}.xml\"/>")) +
                $"<Relationship Id=\"rId{sheets.Count + 1}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>" +
                "</Relationships>");
            Put(zip, "xl/styles.xml",
                "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>" +
                "<styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">" +
                "<fonts count=\"2\"><font><sz val=\"11\"/><name val=\"Calibri\"/></font><font><b/><sz val=\"11\"/><name val=\"Calibri\"/></font></fonts>" +
                "<fills count=\"3\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill>" +
                "<fill><patternFill patternType=\"solid\"><fgColor rgb=\"FFE8EDF3\"/><bgColor indexed=\"64\"/></patternFill></fill></fills>" +
                "<borders count=\"1\"><border><left/><right/><top/><bottom/><diagonal/></border></borders>" +
                "<cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs>" +
                "<cellXfs count=\"3\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/>" +
                "<xf numFmtId=\"0\" fontId=\"1\" fillId=\"2\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\"/>" +
                "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyAlignment=\"1\"><alignment wrapText=\"1\" vertical=\"top\"/></xf></cellXfs>" +
                "</styleSheet>");
            for (int i = 0; i < sheets.Count; i++) Put(zip, $"xl/worksheets/sheet{i + 1}.xml", Sheet(sheets[i].Rows, sheets[i].Numeric));
        }
        return ms.ToArray();
    }

    static int Width(List<string[]> rows) => Math.Max(1, rows.Count == 0 ? 1 : rows.Max(r => r.Length));

    static string Sheet(List<string[]> rows, HashSet<int> numeric)
    {
        var sb = new StringBuilder();
        int width = Width(rows);
        sb.Append("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>");
        sb.Append("<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">");
        sb.Append("<sheetViews><sheetView workbookViewId=\"0\"><pane ySplit=\"1\" topLeftCell=\"A2\" activePane=\"bottomLeft\" state=\"frozen\"/></sheetView></sheetViews>");
        sb.Append("<cols>");
        for (int c = 0; c < width; c++)
        {
            int len = rows.Take(200).Select(r => c < r.Length ? Math.Min(60, r[c].Split('\n')[0].Length) : 0).DefaultIfEmpty(8).Max();
            sb.Append($"<col min=\"{c + 1}\" max=\"{c + 1}\" width=\"{Math.Max(8, len + 2)}\" customWidth=\"1\"/>");
        }
        sb.Append("</cols><sheetData>");
        for (int r = 0; r < rows.Count; r++)
        {
            sb.Append($"<row r=\"{r + 1}\">");
            var row = rows[r];
            for (int c = 0; c < row.Length; c++)
            {
                string v = row[c] ?? "";
                string reference = Col(c) + (r + 1);
                if (r > 0 && numeric.Contains(c) && double.TryParse(v, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out _))
                    sb.Append($"<c r=\"{reference}\"><v>{v}</v></c>");
                else if (v.Length > 0)
                    sb.Append($"<c r=\"{reference}\" t=\"inlineStr\"{(r == 0 ? " s=\"1\"" : v.Contains('\n') ? " s=\"2\"" : "")}><is><t xml:space=\"preserve\">{Esc(v)}</t></is></c>");
            }
            sb.Append("</row>");
        }
        sb.Append("</sheetData>");
        if (rows.Count > 0) sb.Append($"<autoFilter ref=\"A1:{Col(width - 1)}{rows.Count}\"/>");
        sb.Append("</worksheet>");
        return sb.ToString();
    }

    static string Col(int c)
    {
        string s = "";
        for (c++; c > 0; c = (c - 1) / 26) s = (char)('A' + (c - 1) % 26) + s;
        return s;
    }

    static string SheetName(string n)
    {
        foreach (var ch in "[]:*?/\\") n = n.Replace(ch, ' ');
        return n.Length > 31 ? n[..31] : n;
    }

    static string Esc(string s)
    {
        var sb = new StringBuilder(s.Length);
        foreach (var ch in s)
            if (ch == '\t' || ch == '\n' || ch == '\r' || ch >= 0x20) sb.Append(ch);
        return SecurityElement.Escape(sb.ToString()) ?? "";
    }

    static void Put(ZipArchive zip, string name, string content)
    {
        var e = zip.CreateEntry(name, CompressionLevel.Optimal);
        using var w = new StreamWriter(e.Open(), new UTF8Encoding(false));
        w.Write(content);
    }
}
