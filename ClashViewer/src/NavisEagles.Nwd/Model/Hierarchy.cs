using System.Buffers.Binary;
using NavisEagles.Nwd.Container;

namespace NavisEagles.Nwd.Model;

/// <summary>
/// The selection tree (LcOpNwdLogicalHierarchy) flattened in pre-order.
/// Clash results and geometry fragments refer to nodes by their 1-based position in this order.
/// </summary>
public sealed class Hierarchy
{
    public const uint ClassPartition = 0x20, ClassGroup = 0x35, ClassGeometry = 0x16;

    readonly List<string> names = new();
    readonly List<string> classUser = new();
    readonly List<string> classInternal = new();
    readonly List<uint> flags = new();
    readonly List<int> parents = new();
    readonly List<int> depths = new();
    readonly List<byte> classes = new();
    readonly List<int> nullAttrs = new();
    int[] subtreeEnd = [];
    int[] firstSlot = [];
    int[] partitionOf = [];

    public int Count => names.Count;
    public uint[] AttributeCountsPerChunk { get; private set; } = [];
    public int TotalSlots { get; private set; }

    public string Name(int i) => names[i];
    public string ClassName(int i) => classUser[i];
    public string ClassInternalName(int i) => classInternal[i];
    public uint Flags(int i) => flags[i];
    public int Parent(int i) => parents[i];
    public int Depth(int i) => depths[i];
    public uint NodeClass(int i) => classes[i];
    public bool IsGeometry(int i) => classes[i] == ClassGeometry;
    /// <summary>Index one past the last node of i's subtree.</summary>
    public int SubtreeEnd(int i) => subtreeEnd[i];
    public int FirstSlot(int i) => firstSlot[i];
    public int SlotCount(int i) => nullAttrs[i];
    /// <summary>The model file (partition) node above i.</summary>
    public int PartitionOf(int i) => partitionOf[i];

    public IEnumerable<int> Children(int i)
    {
        int end = subtreeEnd[i];
        for (int c = i + 1; c < end; c = subtreeEnd[c]) yield return c;
    }

    public IEnumerable<int> Ancestors(int i)
    {
        for (int p = parents[i]; p >= 0; p = parents[p]) yield return p;
    }

    public List<int> PathTo(int i)
    {
        var path = new List<int>();
        for (int p = i; p >= 0; p = parents[p]) path.Add(p);
        path.Reverse();
        return path;
    }

    // ---- parsing -------------------------------------------------------------------------

    readonly Dictionary<uint, object> objs = new();
    uint maxId;
    Reader r = null!;

    sealed record ClassNameObj(string User, string Internal);
    sealed record NodeObj(int Index);

    public static Hierarchy Parse(byte[] data)
    {
        var h = new Hierarchy();
        h.ParseAll(data);
        return h;
    }

    void ParseAll(byte[] data)
    {
        r = new Reader(new Section(data), 0);
        uint n = r.U32();
        var counts = new uint[n];
        for (int i = 0; i < n; i++) counts[i] = r.U32();
        AttributeCountsPerChunk = counts;
        r.U32();
        uint partitions = r.U32();
        Span<byte> pat = stackalloc byte[8];
        for (int i = 0; i < partitions; i++)
        {
            if (i > 0)
            {
                // skip the previous partition's trailer: the next partition is the next new object
                BinaryPrimitives.WriteUInt32LittleEndian(pat, maxId + 1);
                BinaryPrimitives.WriteUInt32LittleEndian(pat[4..], ClassPartition);
                int at = data.AsSpan((int)r.Pos).IndexOf(pat);
                if (at < 0) throw new InvalidDataException($"Model {i + 1} of {partitions} not found in the selection tree.");
                r.Pos += at;
            }
            Ptr(-1, 0);
        }
        Finish();
        objs.Clear();
    }

    object? Ptr(int parent, int depth)
    {
        long start = r.Pos;
        uint a = r.U32();
        if (a == 0) return null;
        if (a == 1) return objs[r.U32()];
        uint cls = r.U32();
        if (a > maxId) maxId = a;
        if (cls == 0x34)
        {
            var o = new ClassNameObj(r.Str(), r.Str());
            objs[a] = o;
            return o;
        }
        if (cls is ClassPartition or ClassGroup or ClassGeometry)
        {
            int idx = names.Count;
            if (cls == ClassPartition) r.U32();
            string name = r.Str();
            names.Add(name); classUser.Add(""); classInternal.Add(""); flags.Add(0);
            parents.Add(parent); depths.Add(depth); classes.Add((byte)cls); nullAttrs.Add(0);
            var node = new NodeObj(idx);
            objs[a] = node;
            var co = Ptr(-1, 0) as ClassNameObj;
            if (co != null) { classUser[idx] = co.User; classInternal[idx] = co.Internal; }
            flags[idx] = r.U32();
            r.U32();
            uint nAttr = r.U32();
            int nulls = 0;
            for (int k = 0; k < nAttr; k++) if (Attr()) nulls++;
            nullAttrs[idx] = nulls;
            if (cls != ClassGeometry)
            {
                uint nc = r.U32();
                for (int k = 0; k < nc; k++) Ptr(idx, depth + 1);
            }
            return node;
        }
        throw new InvalidDataException($"Unknown selection tree object class 0x{cls:x} (id {a}) at 0x{start:x}.");
    }

    /// <summary>Reads one attribute slot. Returns true for an empty slot (its data is in the property section).</summary>
    bool Attr()
    {
        long start = r.Pos;
        uint a = r.U32();
        if (a == 0) return true;
        if (a == 1) { r.U32(); return false; }
        uint cls = r.U32();
        if (a > maxId) maxId = a;
        // inline transforms: 12 bytes, then (aligned) 0x27 a 3 x 4 matrix and a u32, or 0x29 a position
        // and a rotation quaternion (seen on models published from Autodesk Docs)
        if (cls is 0x27 or 0x29)
        {
            r.Skip(12);
            r.Align8();
            if (cls == 0x27) { r.Skip(96); r.U32(); }
            else r.Skip(56);
            objs[a] = cls;
            return false;
        }
        throw new InvalidDataException($"Unknown attribute class 0x{cls:x} (id {a}) at 0x{start:x}.");
    }

    void Finish()
    {
        int n = names.Count;
        subtreeEnd = new int[n];
        var stack = new Stack<int>();
        for (int i = 0; i < n; i++)
        {
            while (stack.Count > 0 && depths[stack.Peek()] >= depths[i]) subtreeEnd[stack.Pop()] = i;
            stack.Push(i);
        }
        while (stack.Count > 0) subtreeEnd[stack.Pop()] = n;

        firstSlot = new int[n];
        int slot = 0;
        for (int i = 0; i < n; i++) { firstSlot[i] = slot; slot += nullAttrs[i]; }
        TotalSlots = slot;

        partitionOf = new int[n];
        int current = -1;
        for (int i = 0; i < n; i++)
        {
            if (depths[i] == 0) current = i;
            partitionOf[i] = current;
        }
    }
}
