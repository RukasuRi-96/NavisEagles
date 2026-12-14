using NavisEagles.Nwd.Container;

namespace NavisEagles.Nwd.Model;

public enum PropertyKind { Text, Number, Integer, Boolean, Length, Area, Volume, Angle, Other }

public sealed record Property(string Name, string InternalName, PropertyKind Kind, object Value)
{
    public string Display(bool revitUnits)
    {
        switch (Value)
        {
            case string s: return s;
            case bool b: return b ? "Yes" : "No";
            case int i: return i.ToString(System.Globalization.CultureInfo.InvariantCulture);
            case long l: return l.ToString(System.Globalization.CultureInfo.InvariantCulture);
            case double d:
                var ci = System.Globalization.CultureInfo.InvariantCulture;
                if (revitUnits)
                {
                    // Revit stores lengths in feet, areas in square feet and volumes in cubic feet
                    switch (Kind)
                    {
                        case PropertyKind.Length: return (d * 304.8).ToString("0.#", ci) + " mm";
                        case PropertyKind.Area: return (d * 0.09290304).ToString("0.###", ci) + " m²";
                        case PropertyKind.Volume: return (d * 0.028316846592).ToString("0.###", ci) + " m³";
                    }
                }
                return d.ToString("0.######", ci);
        }
        return Value?.ToString() ?? "";
    }
}

public sealed record PropertyCategory(string Name, string InternalName, IReadOnlyList<Property> Properties)
{
    public Property? this[string name] => Properties.FirstOrDefault(p => p.Name == name);
}

/// <summary>
/// The property section (LcOaPartitionProps): one property category per empty attribute slot
/// of the selection tree, in tree order. Objects can refer back to objects defined earlier,
/// so a first pass records where every slot and object starts; categories are decoded on demand.
/// </summary>
public sealed class PropertyStore
{
    readonly Section section;
    readonly long[] slotOffsets;
    // object ids are reused further on in the section, so a reference means the latest definition before it
    readonly DefTable<long> objectOffsets = new();
    readonly DefTable<(string, string)> classNames = new();
    readonly Dictionary<long, PropertyCategory> decoded = new();
    readonly object gate = new();

    PropertyStore(Section s, int slots)
    {
        section = s;
        slotOffsets = new long[slots];
    }

    public int SlotCount => slotOffsets.Length;
    // slots indexed: all of them, unless the section holds something this version cannot read
    int available;
    /// <summary>Set when only part of the properties could be indexed: what went wrong.</summary>
    public string? Truncated { get; private set; }

    /// <param name="chunkCounts">Slots per storage chunk, as the selection tree lists them: each chunk
    /// starts on an 8-byte boundary, padded with zeros.</param>
    public static PropertyStore Index(Section s, int slots, IReadOnlyList<uint>? chunkCounts = null, IProgress<double>? progress = null)
    {
        var ps = new PropertyStore(s, slots);
        var r = s.Reader();
        int step = Math.Max(1, slots / 100);
        int chunk = 0;
        long chunkEnd = chunkCounts is { Count: > 0 } ? chunkCounts[0] : long.MaxValue;
        int i = 0;
        try
        {
            for (; i < slots; i++)
            {
                if (i == chunkEnd)
                {
                    r.Align8();
                    chunk++;
                    chunkEnd += chunkCounts![chunk];
                }
                ps.slotOffsets[i] = r.Pos;
                ps.ScanAttr(r);
                if (progress != null && i % step == 0) progress.Report((double)i / slots);
            }
        }
        catch (Exception e) when (e is InvalidDataException or EndOfStreamException or ArgumentOutOfRangeException or IndexOutOfRangeException or OverflowException)
        {
            // keep the properties indexed so far: objects past them show none
            ps.Truncated = $"Only the properties of the first {i:N0} of {slots:N0} property sets could be read ({e.Message.TrimEnd('.')}); objects past them show none.";
        }
        ps.available = i;
        return ps;
    }

    // a category of named values, or (newer files) a category holding one 64-bit id: Revit's "Element ID"
    // or (newer files) a list of hyperlinks: name, address, a class name and a u32 each
    internal const uint ClassCategory = 0x56, ClassId = 0x42, ClassLinks = 0x4f;

    void ScanAttr(Reader r)
    {
        long start = r.Pos;
        uint a = r.U32();
        if (a == 0) return;
        if (a == 1) { r.U32(); return; }
        uint c = r.U32();
        if (c is not (ClassCategory or ClassId or ClassLinks)) throw new InvalidDataException($"Unknown property object class 0x{c:x} at 0x{start:x}.");
        objectOffsets.Add(a, start, start);
        r.SkipStr(); // a display name (newer files), or -1 for none
        ScanClassName(r);
        if (c == ClassId) { r.U32(); r.U64(); return; }
        r.U32();
        uint n = Count(r);
        for (int k = 0; k < n; k++)
        {
            if (c == ClassLinks) { r.SkipStr(); r.SkipStr(); ScanClassName(r); r.U32(); continue; }
            ScanClassName(r);
            SkipValue(r);
        }
    }

    /// <summary>A count of entries, read as a sanity check: a misread one would run on for gigabytes.</summary>
    internal static uint Count(Reader r)
    {
        uint n = r.U32();
        if (n > 100_000) throw new InvalidDataException($"{n} properties in one category at 0x{r.Pos - 4:x}.");
        return n;
    }

    internal static PropertyCategory Links(List<Property> links) => new("Hyperlinks", "LcOaURLCategory", links);

    void ScanClassName(Reader r)
    {
        uint a = r.U32();
        if (a == 0) return;
        if (a == 1) { r.U32(); return; }
        long at = r.Pos - 4;
        uint c = r.U32();
        if (c != 0x34) throw new InvalidDataException($"Expected a property name at 0x{r.Pos - 8:x}.");
        classNames.Add(a, at, (r.Str(), r.Str()));
    }

    /// <summary>
    /// Type 8 can hold a name instead of a number (newer files: a reference to another element, such as
    /// Level "Level 1", #12345): a reference to a name read before, or a new name object.
    /// A number is 8-byte aligned and padded with zeros, so it never starts like either.
    /// </summary>
    internal static bool NameValueNext(Reader r) => r.PeekU32() == 1 || r.PeekU32(1) == 0x34;

    /// <summary>A typed property value; <paramref name="name"/> reads a name value.</summary>
    internal static (object Value, PropertyKind Kind) ReadValue(Reader r, Func<(string User, string Internal)> name)
    {
        uint t = r.U32();
        if (t == 8 && NameValueNext(r)) return (name().User, PropertyKind.Text);
        switch (t)
        {
            case 4: return (r.Str(), PropertyKind.Text);
            case 2: return (r.I32(), PropertyKind.Integer);
            case 3: return (r.U32() != 0, PropertyKind.Boolean);
            case 1: case 6: case 7: case 8: case 9: case 10: case 11: case 12: case 13:
                return (r.F64(), t switch { 1 => PropertyKind.Number, 6 => PropertyKind.Length, 10 => PropertyKind.Area, 11 => PropertyKind.Volume, 9 => PropertyKind.Angle, _ => PropertyKind.Other });
            default: throw new InvalidDataException($"Unknown property value type {t} at 0x{r.Pos - 4:x}.");
        }
    }

    void SkipValue(Reader r)
    {
        uint t = r.U32();
        if (t == 8 && NameValueNext(r)) { ScanClassName(r); return; }
        switch (t)
        {
            case 4: r.SkipStr(); break;
            case 1: case 6: case 7: case 8: case 9: case 10: case 11: case 12: case 13: r.F64(); break;
            case 2: case 3: r.U32(); break;
            default: throw new InvalidDataException($"Unknown property value type {t} at 0x{r.Pos - 4:x}.");
        }
    }

    /// <summary>Property categories of the given slots (null slots are skipped).</summary>
    public List<PropertyCategory> Read(int firstSlot, int count)
    {
        var list = new List<PropertyCategory>();
        lock (gate)
        {
            var r = section.Reader();
            for (int i = firstSlot; i < firstSlot + count && i < available; i++)
            {
                r.Pos = slotOffsets[i];
                PropertyCategory? cat;
                try { cat = ReadAttr(r); }
                catch (Exception e) when (e is InvalidDataException or EndOfStreamException or ArgumentOutOfRangeException or IndexOutOfRangeException or OverflowException)
                {
                    continue;   // a category this version cannot read: the others are still shown
                }
                if (cat != null) list.Add(cat);
            }
        }
        return list;
    }

    PropertyCategory? ReadAttr(Reader r)
    {
        long at = r.Pos;
        uint a = r.U32();
        if (a == 0) return null;
        if (a == 1)
        {
            if (!objectOffsets.TryGet(r.U32(), at, out var off)) return null;
            return ReadObjectAt(section.Reader(off));
        }
        r.Pos = at;
        return ReadObjectAt(r);
    }

    PropertyCategory ReadObjectAt(Reader r)
    {
        long start = r.Pos;
        if (decoded.TryGetValue(start, out var c)) return c;
        r.U32();
        uint cls = r.U32();
        r.SkipStr();
        var (cn, ci) = ReadClassName(r);
        if (cls == ClassId)
        {
            r.U32();
            long id = (long)r.U64();
            c = new PropertyCategory(cn, ci, [new Property("Value", "value", PropertyKind.Integer, id)]);
            if (decoded.Count < 200_000) decoded[start] = c;
            return c;
        }
        r.U32();
        uint n = Count(r);
        var props = new List<Property>((int)n);
        for (int k = 0; k < n; k++)
        {
            if (cls == ClassLinks)
            {
                string name = r.Str(), url = r.Str();
                ReadClassName(r); r.U32();
                props.Add(new Property(name, name, PropertyKind.Text, url));
                continue;
            }
            var (pn, pi) = ReadClassName(r);
            var (v, kind) = ReadValue(r, () => ReadClassName(r));
            props.Add(new Property(pn, pi, kind, v));
        }
        c = cls == ClassLinks ? Links(props) : new PropertyCategory(cn, ci, props);
        if (decoded.Count < 200_000) decoded[start] = c;
        return c;
    }

    (string, string) ReadClassName(Reader r)
    {
        long at = r.Pos;
        uint a = r.U32();
        if (a == 0) return ("", "");
        if (a == 1) return classNames.TryGet(r.U32(), at, out var v) ? v : ("?", "?");
        r.U32();
        var s = (r.Str(), r.Str());
        return s;
    }
}

/// <summary>Object table where an id can be defined again later; lookups find the latest definition before a position.</summary>
sealed class DefTable<T>
{
    readonly Dictionary<uint, (long Pos, T Value)> first = new();
    readonly Dictionary<uint, List<(long Pos, T Value)>> more = new();

    public void Add(uint id, long pos, T value)
    {
        if (first.TryAdd(id, (pos, value))) return;
        if (!more.TryGetValue(id, out var list)) more[id] = list = new();
        list.Add((pos, value));
    }

    public bool TryGet(uint id, long before, out T value)
    {
        if (more.TryGetValue(id, out var list))
            for (int i = list.Count - 1; i >= 0; i--)
                if (list[i].Pos < before) { value = list[i].Value; return true; }
        if (first.TryGetValue(id, out var f) && f.Pos < before) { value = f.Value; return true; }
        value = default!;
        return false;
    }

    public int Redefined => more.Count;
}
