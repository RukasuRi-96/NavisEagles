using System.Buffers.Binary;
using System.Text;
using NavisEagles.Nwd.Container;

namespace NavisEagles.Nwd.Clash;

/// <summary>
/// Reader for the Clash Detective data (LcOpClashElement).
/// Tree: a root (class 0x35, "TestRoot") holding tests (0x32) and, from Navisworks 2027, test folders, read as
/// laid out like the root (class, name, comments, id, a 32-bit field, then the count of what they hold);
/// a test holds groups (0x34) and results (0x33).
/// Some trailing fields of groups and results are not fully understood, so the end of each record
/// is found from the start of the next one (class, then a printable name) and checked against
/// the tail of the record: [assigned to][status name, or -1 for none]([group priority]) [child count].
/// Files saved before Navisworks 2026 have no custom status, priority or approval fields: a test goes
/// straight from its status to its child count, a result from its status to its viewpoint, and a record
/// ends [assigned to][child count].
/// </summary>
public sealed class ClashReader
{
    readonly byte[] b;
    readonly Reader r;
    readonly int[] starts;
    readonly Dictionary<uint, Viewpoint> viewpoints = new();
    int nextId = 1;
    // the test being read was saved before Navisworks 2026 (see above)
    bool older;

    ClashReader(byte[] data)
    {
        b = data;
        r = new Reader(new Section(data), 0);
        starts = ScanStarts(data);
    }

    public static ClashData Read(byte[] data) => new ClashReader(data).ReadAll();

    static int[] ScanStarts(byte[] b)
    {
        var list = new List<int>();
        for (int p = 0; p + 8 <= b.Length; p += 4)
        {
            byte c = b[p];
            // tests, results and groups (0x32-0x34), and the root and test folders (0x35 and up): a record that
            // follows the last clash of a test may be a folder, so folders must be found here too
            if (c < 0x32 || c > 0x3f || b[p + 1] != 0 || b[p + 2] != 0 || b[p + 3] != 0) continue;
            uint n = BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(p + 4));
            if (n == 0 || n >= 256 || p + 8 + n > b.Length) continue;
            var s = b.AsSpan(p + 8, (int)n);
            bool ok = true;
            foreach (var ch in s) if (ch < 32) { ok = false; break; }
            if (!ok) continue;
            if (!IsUtf8(s)) continue;
            list.Add(p);
        }
        return list.ToArray();
    }

    static bool IsUtf8(ReadOnlySpan<byte> s)
    {
        try { new UTF8Encoding(false, true).GetString(s); return true; }
        catch (DecoderFallbackException) { return false; }
    }

    ClashData ReadAll()
    {
        var data = new ClashData();
        r.U32();   // 2 or 3 so far
        if (r.U32() != 0x35) throw new InvalidDataException("No clash tests in this file.");
        r.Str(); Comments(); r.Guid(); r.U32();
        uint n = r.U32();
        try
        {
            for (int i = 0; i < n; i++) Entry(data, []);
        }
        catch (Exception e) when (e is InvalidDataException or EndOfStreamException or ArgumentOutOfRangeException or IndexOutOfRangeException or OverflowException or DecoderFallbackException)
        {
            // keep the tests read so far; a test cut short is dropped
            data.Warning = (data.Tests.Count == 0
                ? "The clash tests in this file are in a form this version cannot read yet."
                : $"Only {data.Tests.Count} clash tests could be read; the rest are in a form this version cannot read yet.")
                + $" (details: {e.Message})";
        }
        return data;
    }

    /// <summary>A test, or a folder of tests (Navisworks 2027) with what it holds.</summary>
    void Entry(ClashData data, IReadOnlyList<string> folders)
    {
        long at = r.Pos;
        uint cls = U32At((int)at);
        if (cls == 0x32)
        {
            var test = Test();
            test.Folders = folders;
            data.Tests.Add(test);
            return;
        }
        r.U32();
        string name = r.Str();
        Comments(); r.Guid(); r.U32();
        uint n = r.U32();
        // a folder holds tests or folders: check the first, so that a record of another kind stops here
        uint next = n > 0 && r.Pos + 4 <= b.Length ? U32At((int)r.Pos) : 0x32;
        if (cls < 0x35 || n > 100_000 || name.Length == 0 || (next != 0x32 && next != cls))
            throw new InvalidDataException($"Unknown record (class 0x{cls:x}) among the clash tests at 0x{at:x}.");
        var inner = new List<string>(folders) { name };
        for (int i = 0; i < n; i++) Entry(data, inner);
    }

    ClashTest Test()
    {
        long at = r.Pos;
        if (r.U32() != 0x32) throw new InvalidDataException($"Expected a clash test at 0x{at:x}.");
        string name = r.Str();
        var cms = Comments();
        var guid = r.Guid();
        r.U32();
        var vp = ViewpointPtr();
        string selA = r.Str(); r.U32();
        string selB = r.Str(); r.U32();
        r.U32(); r.U32();
        double tol = r.F64();
        r.F64();
        r.U32();
        uint nr = r.U32();
        var rules = new List<ClashRule>();
        for (int i = 0; i < nr; i++) rules.Add(Rule());
        uint type = r.U32();
        ulong last = r.U64();
        uint status = r.U32();
        // Navisworks 2026 added two fields here; before that the child count follows, then the first child.
        // A test that does not show it (its first child's name is not plain text) is taken to be laid out
        // like the test before it.
        int next = NextStart(r.Pos);
        if (next == r.Pos + 4) older = true;
        else if (next == r.Pos + 12) older = false;
        if (!older) { r.U32(); r.I32(); }
        uint nch = r.U32();
        var test = new ClashTest
        {
            Name = name, Guid = guid, Comments = cms, Viewpoint = vp, SelectionA = selA, SelectionB = selB,
            Tolerance = tol, TestType = type, LastRun = Time(last), TestStatus = status, Rules = rules,
        };
        for (int i = 0; i < nch; i++) test.Children.Add(Node(test, null));
        return test;
    }

    ClashRule Rule()
    {
        r.Str();
        uint enabled = r.U32();
        string desc = r.Str();
        uint n = r.U32();
        for (int i = 0; i < n; i++)
        {
            r.Str();
            uint tag = r.U32();
            if (tag != 8) throw new InvalidDataException($"Unknown clash rule parameter type {tag} at 0x{r.Pos - 4:x}.");
            uint a = r.U32();
            if (a == 0) continue;
            if (a == 1) { r.U32(); continue; }
            uint cls = r.U32();
            if (cls != 0x34) throw new InvalidDataException($"Unknown clash rule parameter class 0x{cls:x} at 0x{r.Pos - 4:x}.");
            r.Str(); r.Str();
        }
        return new ClashRule { Description = desc, Enabled = enabled != 0 };
    }

    ClashNode Node(ClashTest test, ClashGroup? group)
    {
        long p0 = r.Pos;
        uint cls = r.U32();
        string name = r.Str();
        var cms = Comments();
        var guid = r.Guid();
        r.U32();
        if (cls == 0x34)
        {
            var vp = ViewpointPtr();
            int end = RecordEnd(p0, isGroup: true);
            uint nchild = U32At(end - 4);
            // the priority (0 not set, 1 high, 2 medium, 3 low) is just before the child count
            uint priority = older ? 0 : U32At(end - 8);
            var g = new ClashGroup
            {
                Name = name, Guid = guid, Comments = cms, Viewpoint = vp,
                CustomStatus = older ? "" : StatusEndingAt(end - 8, r.Pos, out _) ?? "",
                Priority = priority <= 3 ? (ClashPriority)priority : ClashPriority.NotSet,
            };
            r.Pos = end;
            for (int i = 0; i < nchild; i++) g.Children.Add(Node(test, g));
            return g;
        }
        if (cls != 0x33) throw new InvalidDataException($"Unknown clash record class 0x{cls:x} at 0x{p0:x}.");
        // the clash's description (-1 for none), a 32-bit field (Navisworks 2026), then the distance on an
        // 8-byte boundary
        string description = r.Str();
        if (!older) r.U32();
        double dist = r.F64();
        uint leaf1 = r.U32(), leaf2 = r.U32(), comp1 = r.U32(), comp2 = r.U32();
        var center = r.F64s(3); var p2 = r.F64s(3); var bmin = r.F64s(3); var bmax = r.F64s(3);
        ulong created = r.U64();
        uint status = r.U32();
        string apprBy = "";
        ulong apprT = 0, resT = 0;
        if (!older)
        {
            apprBy = r.Str();
            apprT = r.U64();
            r.I32();
            resT = r.U64();
            r.I32();
        }
        var rvp = ViewpointPtr();
        long after = r.Pos;
        int rend = RecordEnd(p0, isGroup: false);
        string custom = StatusEndingAt(rend - 4, after, out int statusStart) ?? "";
        string assigned = AssignedBefore(statusStart, after);
        // older files: the field before the child count is the assignee, and there is no custom status
        if (older) { assigned = custom; custom = ""; }
        var res = new ClashResult
        {
            Id = nextId++, Test = test, Group = group, Name = name, Guid = guid, Comments = cms, Viewpoint = rvp,
            Distance = dist,
            Item1 = new ClashItemRef((int)leaf1 - 1, (int)comp1 - 1),
            Item2 = new ClashItemRef((int)leaf2 - 1, (int)comp2 - 1),
            Point = center, Point2 = p2, BoxMin = bmin, BoxMax = bmax,
            Found = Time(created), Status = status <= 4 ? (ClashStatus)status : ClashStatus.Active,
            ApprovedBy = apprBy, Approved = Time(apprT), Resolved = Time(resT), AssignedTo = assigned,
            CustomStatus = custom, Description = description,
        };
        // a result with no viewpoint of its own uses its group's
        res.Viewpoint ??= group?.Viewpoint;
        test.Results.Add(res);
        r.Pos = rend;
        uint rc = U32At(rend - 4);
        for (int i = 0; i < rc; i++) Node(test, group);
        return res;
    }

    /// <summary>End of the record that starts at p0: the next record start whose preceding bytes match the record's tail.</summary>
    int RecordEnd(long p0, bool isGroup)
    {
        int i = Array.BinarySearch(starts, (int)p0 + 1);
        if (i < 0) i = ~i;
        int first = i < starts.Length ? starts[i] : b.Length;
        for (int k = i; k <= starts.Length && k < i + 64; k++)
        {
            int end = k < starts.Length ? starts[k] : b.Length;
            if (end - 12 < r.Pos) continue;     // the shortest tail: no assignee, no status name, child count
            uint nchild = U32At(end - 4);
            if (nchild >= 1_000_000) continue;
            if (older ? U32At(end - 8) == 0 || StatusEndingAt(end - 4, r.Pos, out _) != null
                      : StatusEndingAt(isGroup ? end - 8 : end - 4, r.Pos, out _) != null)
                return end;
        }
        return first;
    }

    /// <summary>The first record start at or after <paramref name="p"/>, or the end of the data.</summary>
    int NextStart(long p)
    {
        int i = Array.BinarySearch(starts, (int)p);
        if (i < 0) i = ~i;
        return i < starts.Length ? starts[i] : b.Length;
    }

    /// <summary>
    /// The status name field that ends at <paramref name="end"/>: -1 when there is none (returns ""), or a
    /// length-prefixed name. Null if neither is there, i.e. <paramref name="end"/> is not the end of a record.
    /// </summary>
    string? StatusEndingAt(int end, long notBefore, out int start)
    {
        start = end - 4;
        if (end - 4 < notBefore) return null;
        if (I32At(end - 4) == -1) return "";
        for (int len = 1; len < 256; len++)
        {
            int q = end - ((len + 3) & ~3) - 4;
            if (q < notBefore) break;
            if (U32At(q) != len) continue;
            var s = b.AsSpan(q + 4, len);
            if (s.IndexOfAnyInRange((byte)0, (byte)31) >= 0 || !IsUtf8(s)) continue;
            start = q;
            return Encoding.UTF8.GetString(s);
        }
        return null;
    }

    string AssignedBefore(int end, long notBefore)
    {
        // the "assigned to" name is the string just before the status name
        for (int len = 1; len < 256; len++)
        {
            int q = end - ((len + 3) & ~3) - 4;
            if (q < notBefore) break;
            if (U32At(q) != len) continue;
            var s = b.AsSpan(q + 4, len);
            bool ok = true;
            foreach (var ch in s) if (ch < 32) { ok = false; break; }
            if (ok && IsUtf8(s)) return Encoding.UTF8.GetString(s);
        }
        return "";
    }

    List<ClashComment> Comments()
    {
        uint n = r.U32();
        var list = new List<ClashComment>();
        for (int i = 0; i < n; i++)
        {
            string author = r.Str(), body = r.Str();
            ulong t = r.U64();
            uint st = r.U32(), id = r.U32();
            r.U32();
            list.Add(new ClashComment(author, body, Time(t), st, id));
        }
        return list;
    }

    Viewpoint? ViewpointPtr()
    {
        uint tag = r.U32();
        if (tag == 0) return null;
        if (tag == 1) return viewpoints.TryGetValue(r.U32(), out var v) ? v : null;
        uint cls = r.U32();
        if (cls > 16) throw new InvalidDataException($"Unknown viewpoint class 0x{cls:x} at 0x{r.Pos - 4:x}.");   // 0 and 1 seen
        var pos = r.F64s(3);
        var quat = r.F64s(4);
        double aspect = r.F64();
        var hf = r.F64s(3);   // field of view or height, near, far
        r.F64s(2);
        var avatar = r.F64s(4);   // radius, height, eye height, step
        r.Str();
        r.F64s(4);
        r.U32();
        r.F64s(8);
        for (int i = 0; i < 4; i++) r.U32();
        var vp = new Viewpoint(pos, quat, aspect, hf[0], hf[1], hf[2]) { AvatarHeight = avatar[1] };
        viewpoints[tag] = vp;
        return vp;
    }

    static DateTime? Time(ulong seconds) =>
        seconds == 0 || seconds > 32503680000UL ? null : DateTime.UnixEpoch.AddSeconds(seconds);

    uint U32At(int p) => BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(p));
    int I32At(int p) => BinaryPrimitives.ReadInt32LittleEndian(b.AsSpan(p));
}
