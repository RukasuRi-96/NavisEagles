using System.Buffers.Binary;
using System.Text;
using NavisEagles.Nwd.Container;

namespace NavisEagles.Nwd.Clash;

/// <summary>
/// Reader for the Clash Detective data (LcOpClashElement).
/// Tree: a root (class 0x35, "TestRoot") holding tests (0x32) and, from Navisworks 2027, test folders, read as
/// laid out like the root (class, name, comments, id, a 32-bit field, then the count of what they hold);
/// a test holds groups (0x34) and results (0x33). After the tree come the custom fields and statuses
/// (records named "FieldRoot" and "StatusRoot", class 0x36 and up) and other data.
/// <para>
/// Each record starts with its class and a printable name, so every record start is found first by scanning.
/// The start of a group or result is read field by field up to its viewpoint. What follows the viewpoint
/// varies in length (lists such as hidden items) and is not fully understood, so the end of a record is the
/// next record start whose own fields read correctly, and its last fields are read backwards from there:
/// [assigned to][status name]([group priority]) [child count]. A name left empty is stored with length -1
/// or 0. Files saved before Navisworks 2026 have no custom status, priority or approval fields: a test goes
/// straight from its status to its child count, a result from its status to its viewpoint, and a record
/// ends [assigned to][child count].
/// </para>
/// <para>
/// The groups and results of a test are read between its first child and the next test, folder or
/// "…Root" record, so a record that cannot be read never takes the following tests with it. Every record
/// start that looks like a clash but is not read is counted, and <see cref="ClashData.Warning"/> says so.
/// </para>
/// </summary>
public sealed class ClashReader
{
    readonly byte[] b;
    readonly Section sec;
    readonly Reader r;
    readonly int[] starts;
    readonly Dictionary<uint, Viewpoint> viewpoints = new();
    readonly Dictionary<int, Head?> heads = new();
    int nextId = 1;
    // the test being read was saved before Navisworks 2026 (see above)
    bool older;

    // what could not be read, for the warning
    readonly List<string> unreadIn = new();          // a test name for each clash record not read
    readonly List<string> tailUnreadIn = new();      // a test name for each record whose last fields were not read
    readonly List<string> incomplete = new();        // tests whose count of clashes and groups does not match
    int unreadClashes;
    int entriesSkipped;
    int extraTests;
    int missed;

    ClashReader(byte[] data)
    {
        b = data;
        sec = new Section(data);
        r = new Reader(sec, 0);
        starts = ScanStarts(data);
    }

    public static ClashData Read(byte[] data) => new ClashReader(data).ReadAll();

    static int[] ScanStarts(byte[] b)
    {
        var list = new List<int>();
        for (int p = 0; p + 8 <= b.Length; p += 4)
        {
            byte c = b[p];
            // tests, results and groups (0x32-0x34), and the root, test folders and other roots (0x35 and up)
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
        r.Str(); Comments(r); r.Guid(); r.U32();
        uint n = r.U32();
        int treeStart = (int)r.Pos;

        // walk the tree: tests, and folders holding tests or folders, as many as each level says it holds
        var levels = new Stack<(IReadOnlyList<string> Path, long Left)>();
        levels.Push(([], n));
        while (levels.Count > 0)
        {
            var (path, left) = levels.Pop();
            if (left <= 0) continue;
            levels.Push((path, left - 1));
            int at = (int)r.Pos;
            // the counts say there is one more here
            if (at + 8 > b.Length || IsTerminator(at)) { entriesSkipped++; break; }
            if (U32At(at) == 0x32 && ReadTest(data, at, path)) continue;
            if (U32At(at) != 0x32 && IsEntry(at) && FolderAt(at) is { } f)
            {
                r.Pos = f.ChildStart;
                levels.Push(([.. path, f.Name], f.Count));
                continue;
            }
            // neither a test nor a folder that can be read: go on from the next one
            entriesSkipped++;
            int next = NextEntry(at + 4);
            if (next >= b.Length || IsTerminator(next)) break;
            r.Pos = next;
        }
        // tests beyond what the counts say the tree holds (or after one that could not be read)
        for (int at = (int)r.Pos; at + 8 <= b.Length;)
        {
            int next = NextEntry(at);
            if (next >= b.Length || IsTerminator(next)) break;
            if (U32At(next) == 0x32 && ReadTest(data, next, [])) { extraTests++; at = (int)r.Pos; }
            else at = next + 4;
        }

        // the check: every record in the test tree that reads like a clash has been read (or counted as not read)
        int treeEnd = treeStart;
        while (treeEnd < b.Length && !IsTerminator(treeEnd = NextEntry(treeEnd))) treeEnd += 4;
        int found = 0;
        int i0 = Array.BinarySearch(starts, treeStart);
        if (i0 < 0) i0 = ~i0;
        for (int i = i0; i < starts.Length && starts[i] < treeEnd; i++)
            if (b[starts[i]] == 0x33 && LooksLikeRecord(starts[i])) found++;
        missed = Math.Max(0, found - data.AllResults.Count() - unreadClashes);

        data.Warning = Warning(data);
        return data;
    }

    string? Warning(ClashData data)
    {
        var parts = new List<string>();
        if (entriesSkipped > 0)
            parts.Add(data.Tests.Count == 0
                ? "The clash tests in this file are in a form this version cannot read yet."
                : $"Only {data.Tests.Count} clash tests could be read; the rest are in a form this version cannot read yet.");
        if (unreadIn.Count > 0)
            parts.Add($"{unreadIn.Count} clash{(unreadIn.Count == 1 ? "" : "es")} or clash group{(unreadIn.Count == 1 ? "" : "s")} could not be read ({Tests(unreadIn)}).");
        if (incomplete.Count > 0)
            parts.Add($"The clash list may be incomplete in {Tests(incomplete)}.");
        if (tailUnreadIn.Count > 0)
            parts.Add($"The assignee or status of {tailUnreadIn.Count} clash{(tailUnreadIn.Count == 1 ? " or group" : "es or groups")} could not be read ({Tests(tailUnreadIn)}).");
        if (missed > 0)
            parts.Add($"{missed} more record{(missed == 1 ? "" : "s")} that look like clashes could not be placed in a test.");
        if (extraTests > 0)
            parts.Add($"{extraTests} clash test{(extraTests == 1 ? " was" : "s were")} found outside the list of tests and added at the end.");
        return parts.Count == 0 ? null : string.Join(" ", parts);

        static string Tests(List<string> names)
        {
            var distinct = names.Distinct().ToList();
            string list = string.Join(", ", distinct.Take(5).Select(t => $"\"{t}\""));
            return (distinct.Count == 1 ? "test " : "tests ") + list + (distinct.Count > 5 ? $" and {distinct.Count - 5} more" : "");
        }
    }

    // ---- tests and folders ----

    /// <summary>Reads the test at <paramref name="at"/> with its groups and results; false if it is not a test.</summary>
    bool ReadTest(ClashData data, int at, IReadOnlyList<string> folders)
    {
        var test = TestAt(at, store: true, out long afterStatus);
        if (test == null) return false;
        // Navisworks 2026 added two fields here; before that the child count follows, then the first child.
        // A test that does not show it (its first child's name is not plain text) is taken to be laid out
        // like the test before it.
        int first = NextStart(afterStatus);
        if (first == afterStatus + 4) older = true;
        else if (first == afterStatus + 12) older = false;
        int p = (int)afterStatus + (older ? 0 : 8);
        if (p + 4 > b.Length) return false;
        uint nch = U32At(p);
        int childStart = p + 4;
        int end = NextEntry(childStart);
        test.Folders = folders;
        ReadChildren(test, childStart, end, nch);
        data.Tests.Add(test);
        r.Pos = end;
        return true;
    }

    /// <summary>The test header at <paramref name="at"/>, up to its status; null if it does not read as one.</summary>
    ClashTest? TestAt(int at, bool store, out long afterStatus)
    {
        afterStatus = 0;
        if (at + 8 > b.Length || U32At(at) != 0x32) return null;
        var rd = new Reader(sec, at + 4);
        try
        {
            string name = rd.Str();
            if (name.Length == 0) return null;
            var cms = Comments(rd);
            var guid = rd.Guid();
            rd.U32();
            var vp = ViewpointPtr(rd, store);
            string selA = rd.Str(); rd.U32();
            string selB = rd.Str(); rd.U32();
            rd.U32(); rd.U32();
            double tol = rd.F64();
            rd.F64();
            rd.U32();
            uint nr = rd.U32();
            if (nr > 10_000) return null;
            var rules = new List<ClashRule>();
            for (int i = 0; i < nr; i++) rules.Add(Rule(rd));
            uint type = rd.U32();
            ulong last = rd.U64();
            uint status = rd.U32();
            if (rd.Pos + 4 > b.Length) return null;
            afterStatus = rd.Pos;
            return new ClashTest
            {
                Name = name, Guid = guid, Comments = cms, Viewpoint = vp, SelectionA = selA, SelectionB = selB,
                Tolerance = tol, TestType = type, LastRun = Time(last), TestStatus = status, Rules = rules,
            };
        }
        catch (Exception e) when (IsReadError(e)) { return null; }
    }

    /// <summary>A folder (or the root of the custom fields or statuses): its name, count and first child.</summary>
    (string Name, uint Count, int ChildStart)? FolderAt(int at)
    {
        if (at + 8 > b.Length) return null;
        uint cls = U32At(at);
        if (cls < 0x35 || cls > 0x3f) return null;
        var rd = new Reader(sec, at + 4);
        try
        {
            string name = rd.Str();
            if (name.Length == 0) return null;
            Comments(rd); rd.Guid(); rd.U32();
            uint n = rd.U32();
            if (n > 100_000) return null;
            return (name, n, (int)rd.Pos);
        }
        catch (Exception e) when (IsReadError(e)) { return null; }
    }

    /// <summary>The records after the test tree: "FieldRoot" and "StatusRoot" (Navisworks 2026).</summary>
    bool IsTerminator(int at) => at + 8 <= b.Length && U32At(at) >= 0x36 && FolderAt(at) is { } f && f.Name.EndsWith("Root", StringComparison.Ordinal);

    /// <summary>A test, a folder holding a test or a folder, or the end of the test tree.</summary>
    bool IsEntry(int at)
    {
        if (at + 8 > b.Length) return false;
        if (U32At(at) == 0x32) return TestAt(at, store: false, out _) != null;
        if (FolderAt(at) is not { } f) return false;
        if (IsTerminator(at)) return true;
        if (f.Count == 0 || f.ChildStart + 8 > b.Length) return false;
        return U32At(f.ChildStart) == 0x32 ? TestAt(f.ChildStart, store: false, out _) != null : FolderAt(f.ChildStart) is { Count: > 0 };
    }

    /// <summary>The first test, folder or end of the test tree at or after <paramref name="p"/>, or the end of the data.</summary>
    int NextEntry(int p)
    {
        int i = Array.BinarySearch(starts, p);
        if (i < 0) i = ~i;
        for (; i < starts.Length; i++)
        {
            int s = starts[i];
            uint c = b[s];
            if (c == 0x33 || c == 0x34) continue;
            if (IsEntry(s)) return s;
        }
        return b.Length;
    }

    ClashRule Rule(Reader rd)
    {
        rd.Str();
        uint enabled = rd.U32();
        string desc = rd.Str();
        uint n = rd.U32();
        if (n > 10_000) throw new InvalidDataException($"Too many clash rule parameters at 0x{rd.Pos - 4:x}.");
        for (int i = 0; i < n; i++)
        {
            rd.Str();
            uint tag = rd.U32();
            if (tag != 8) throw new InvalidDataException($"Unknown clash rule parameter type {tag} at 0x{rd.Pos - 4:x}.");
            uint a = rd.U32();
            if (a == 0) continue;
            if (a == 1) { rd.U32(); continue; }
            uint cls = rd.U32();
            if (cls != 0x34) throw new InvalidDataException($"Unknown clash rule parameter class 0x{cls:x} at 0x{rd.Pos - 4:x}.");
            rd.Str(); rd.Str();
        }
        return new ClashRule { Description = desc, Enabled = enabled != 0 };
    }

    // ---- groups and results ----

    /// <summary>The fields of a group or result up to its viewpoint.</summary>
    sealed class Head
    {
        public bool IsGroup;
        public string Name = "";
        public List<ClashComment> Comments = new();
        public Guid Guid;
        public Viewpoint? Viewpoint;
        public int FixedEnd;
        // results only
        public string Description = "";
        public double Distance;
        public uint Leaf1, Leaf2, Comp1, Comp2;
        public double[] Center = [], Point2 = [], BoxMin = [], BoxMax = [];
        public ulong Created, ApprovedT, ResolvedT;
        public uint Status;
        public string ApprovedBy = "";
    }

    /// <summary>The group or result starting at <paramref name="p0"/>, read up to its viewpoint; null if it does not read as one.</summary>
    Head? HeadAt(int p0)
    {
        if (heads.TryGetValue(p0, out var known)) return known;
        Head? h = null;
        var rd = new Reader(sec, p0);
        try
        {
            uint cls = rd.U32();
            var x = new Head { IsGroup = cls == 0x34 };
            if (cls is 0x33 or 0x34)
            {
                x.Name = rd.Str();
                x.Comments = Comments(rd);
                x.Guid = rd.Guid();
                rd.U32();
                if (x.IsGroup)
                {
                    x.Viewpoint = ViewpointPtr(rd, store: true);
                    h = x;
                }
                else
                {
                    // the clash's description (-1 for none), a 32-bit field (Navisworks 2026), then the distance on an
                    // 8-byte boundary
                    x.Description = rd.Str();
                    if (!older) rd.U32();
                    x.Distance = rd.F64();
                    x.Leaf1 = rd.U32(); x.Leaf2 = rd.U32(); x.Comp1 = rd.U32(); x.Comp2 = rd.U32();
                    x.Center = rd.F64s(3); x.Point2 = rd.F64s(3); x.BoxMin = rd.F64s(3); x.BoxMax = rd.F64s(3);
                    x.Created = rd.U64();
                    x.Status = rd.U32();
                    if (!older)
                    {
                        x.ApprovedBy = rd.Str();
                        x.ApprovedT = rd.U64();
                        rd.I32();
                        x.ResolvedT = rd.U64();
                        rd.I32();
                    }
                    if (x.Status < 64)
                    {
                        x.Viewpoint = ViewpointPtr(rd, store: true);
                        h = x;
                    }
                }
                if (h != null)
                {
                    h.FixedEnd = (int)rd.Pos;
                    if (h.FixedEnd > b.Length) h = null;
                }
            }
        }
        catch (Exception e) when (IsReadError(e)) { h = null; }
        heads[p0] = h;
        return h;
    }

    /// <summary>
    /// Reads the groups and results of a test, between its first child and <paramref name="end"/>, the next
    /// test, folder or end of the test tree. A group holds the records that follow it, as many as its count;
    /// a result's own children (none seen so far) go with it.
    /// </summary>
    void ReadChildren(ClashTest test, int childStart, int end, uint expected)
    {
        var cands = new List<int>();
        int i = Array.BinarySearch(starts, childStart);
        if (i < 0) i = ~i;
        for (; i < starts.Length && starts[i] < end; i++)
            if (b[starts[i]] is 0x33 or 0x34) cands.Add(starts[i]);

        ClashGroup? group = null;
        uint left = 0;                  // records the open group still holds
        uint extra = 0;                 // children of the last result, which stay with its group
        ClashGroup? extraGroup = null;
        int pos = childStart;           // where the next record should start
        int k = 0;
        bool gap = false;
        while (k < cands.Count)
        {
            int p0 = cands[k];
            if (p0 < pos) { k++; continue; }
            var h = HeadAt(p0);
            if (h == null)
            {
                // a record start that does not read: a group or clash we would miss, or bytes that only look like one
                if (LooksLikeRecord(p0))
                {
                    unreadIn.Add(test.Name);
                    if (b[p0] == 0x33) unreadClashes++;
                    // it takes its place in its group; the records of a group that cannot be read are listed on their own
                    if (b[p0] == 0x34) { group = null; left = 0; extra = 0; }
                    else if (extra > 0) extra--;
                    else if (group != null && left > 0) left--;
                    pos = -1;
                }
                k++;
                continue;
            }
            if (pos >= 0 && p0 != pos) gap = true;
            // the record ends where the next record starts: one that reads, or one that does not but has a
            // record's name, comments and id
            int j = k + 1;
            while (j < cands.Count && (cands[j] < h.FixedEnd || (HeadAt(cands[j]) == null && !LooksLikeRecord(cands[j])))) j++;
            int recEnd = j < cands.Count ? cands[j] : end;
            var tail = Tail(h.IsGroup, recEnd, h.FixedEnd);
            if (tail == null) tailUnreadIn.Add(test.Name);
            var (assigned, status, priority, count) = tail ?? ("", "", 0u, 0u);

            if (h.IsGroup)
            {
                var g = new ClashGroup
                {
                    Name = h.Name, Guid = h.Guid, Comments = h.Comments, Viewpoint = h.Viewpoint,
                    CustomStatus = older ? "" : status,
                    // the priority (0 not set, 1 high, 2 medium, 3 low) is just before the child count
                    Priority = !older && priority <= 3 ? (ClashPriority)priority : ClashPriority.NotSet,
                };
                test.Children.Add(g);
                group = count > 0 ? g : null;
                left = count;
                extra = 0;
            }
            else
            {
                // a result's own children (none seen so far) stay with its group and are listed under neither
                bool childOfResult = extra > 0;
                ClashGroup? owner;
                if (childOfResult) { owner = extraGroup; extra--; }
                else if (group != null && left > 0) { owner = group; left--; }
                else { owner = null; group = null; }
                // older files: the field before the child count is the assignee, and there is no custom status
                var res = new ClashResult
                {
                    Id = nextId++, Test = test, Group = owner, Name = h.Name, Guid = h.Guid, Comments = h.Comments,
                    Viewpoint = h.Viewpoint, Distance = h.Distance,
                    Item1 = new ClashItemRef((int)h.Leaf1 - 1, (int)h.Comp1 - 1),
                    Item2 = new ClashItemRef((int)h.Leaf2 - 1, (int)h.Comp2 - 1),
                    Point = h.Center, Point2 = h.Point2, BoxMin = h.BoxMin, BoxMax = h.BoxMax,
                    Found = Time(h.Created), Status = h.Status <= 4 ? (ClashStatus)h.Status : ClashStatus.Active,
                    ApprovedBy = h.ApprovedBy, Approved = Time(h.ApprovedT), Resolved = Time(h.ResolvedT),
                    AssignedTo = assigned, CustomStatus = older ? "" : status, Description = h.Description,
                };
                // a result with no viewpoint of its own uses its group's
                res.Viewpoint ??= owner?.Viewpoint;
                test.Results.Add(res);
                if (!childOfResult)
                {
                    if (owner != null) owner.Children.Add(res);
                    else test.Children.Add(res);
                }
                if (count > 0) { extra += count; extraGroup = owner; }
            }
            pos = recEnd;
            k = j;
        }
        if (gap || test.Children.Count != expected) incomplete.Add(test.Name);
    }

    /// <summary>
    /// The last fields of a group or result ending at <paramref name="end"/>, read backwards:
    /// [assigned to][status name]([group priority]) [child count]; before Navisworks 2026 [assigned to][child count].
    /// Null if they do not read.
    /// </summary>
    (string Assigned, string Status, uint Priority, uint Count)? Tail(bool isGroup, int end, int notBefore)
    {
        int e = end - 4;
        if (e < notBefore) return null;
        uint count = U32At(e);
        if (count >= 1_000_000) return null;
        uint priority = 0;
        if (isGroup && !older)
        {
            e -= 4;
            if (e < notBefore) return null;
            priority = U32At(e);
        }
        string status = "";
        if (!older)
        {
            if (StrEndingAt(e, notBefore, out int st) is not { } s) return null;
            status = s;
            e = st;
        }
        if (StrEndingAt(e, notBefore, out _) is not { } assigned) return null;
        return (assigned, status, priority, count);
    }

    /// <summary>
    /// The text field that ends at <paramref name="end"/>: an empty one (length -1 or 0), or a length-prefixed
    /// name. Null if neither is there.
    /// </summary>
    string? StrEndingAt(int end, int notBefore, out int start)
    {
        start = end - 4;
        if (end - 4 < notBefore) return null;
        uint v = U32At(end - 4);
        if (v == 0 || v == uint.MaxValue) return "";
        for (int len = 1; len < 1024; len++)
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

    /// <summary>A record start that reads as far as its id: a group or clash that could not be read, not stray bytes.</summary>
    bool LooksLikeRecord(int p0)
    {
        var rd = new Reader(sec, p0 + 4);
        try
        {
            if (rd.Str().Length == 0) return false;
            Comments(rd);
            rd.Guid();
            return rd.Pos + 4 <= b.Length;
        }
        catch (Exception e) when (IsReadError(e)) { return false; }
    }

    static List<ClashComment> Comments(Reader rd)
    {
        uint n = rd.U32();
        if (n > 100_000) throw new InvalidDataException($"Too many comments at 0x{rd.Pos - 4:x}.");
        var list = new List<ClashComment>();
        for (int i = 0; i < n; i++)
        {
            string author = rd.Str(), body = rd.Str();
            ulong t = rd.U64();
            uint st = rd.U32(), id = rd.U32();
            rd.U32();
            list.Add(new ClashComment(author, body, Time(t), st, id));
        }
        return list;
    }

    Viewpoint? ViewpointPtr(Reader rd, bool store)
    {
        uint tag = rd.U32();
        if (tag == 0) return null;
        if (tag == 1) return viewpoints.TryGetValue(rd.U32(), out var v) ? v : null;
        uint cls = rd.U32();
        if (cls > 16) throw new InvalidDataException($"Unknown viewpoint class 0x{cls:x} at 0x{rd.Pos - 4:x}.");   // 0 and 1 seen
        var pos = rd.F64s(3);
        var quat = rd.F64s(4);
        double aspect = rd.F64();
        var hf = rd.F64s(3);   // field of view or height, near, far
        rd.F64s(2);
        var avatar = rd.F64s(4);   // radius, height, eye height, step
        rd.Str();
        rd.F64s(4);
        rd.U32();
        rd.F64s(8);
        for (int i = 0; i < 4; i++) rd.U32();
        var vp = new Viewpoint(pos, quat, aspect, hf[0], hf[1], hf[2]) { AvatarHeight = avatar[1] };
        if (store) viewpoints[tag] = vp;
        return vp;
    }

    /// <summary>The first record start at or after <paramref name="p"/>, or the end of the data.</summary>
    int NextStart(long p)
    {
        int i = Array.BinarySearch(starts, (int)p);
        if (i < 0) i = ~i;
        return i < starts.Length ? starts[i] : b.Length;
    }

    static bool IsReadError(Exception e) =>
        e is InvalidDataException or EndOfStreamException or ArgumentException or IndexOutOfRangeException
            or OverflowException or DecoderFallbackException;

    static DateTime? Time(ulong seconds) =>
        seconds == 0 || seconds > 32503680000UL ? null : DateTime.UnixEpoch.AddSeconds(seconds);

    uint U32At(int p) => BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(p));
}
