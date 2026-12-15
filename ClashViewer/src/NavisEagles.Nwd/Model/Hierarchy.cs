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
    // the node whose data (properties, transforms) a node shares: itself, or for a repeat of an object
    // that is used more than once (a family's geometry shared by its instances), the first occurrence
    readonly List<int> source = new();
    // while reading: one past the last node of each node's subtree
    readonly List<int> endOf = new();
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
    /// <summary>The first occurrence of an object used more than once in the tree (i itself if it is one).</summary>
    public int Source(int i) => source[i];
    /// <summary>The model file (partition) node i belongs to: the nearest at or above it (model files can hold model files).</summary>
    public int PartitionOf(int i) => partitionOf[i];
    public bool IsPartition(int i) => classes[i] == ClassPartition;

    /// <summary>The model files that hold objects: partitions with no partition inside them.</summary>
    public List<int> ModelFiles()
    {
        var inner = new HashSet<int>();
        for (int i = 0; i < Count; i++)
            if (IsPartition(i)) for (int p = parents[i]; p >= 0; p = parents[p]) if (IsPartition(p)) inner.Add(p);
        return Enumerable.Range(0, Count).Where(i => IsPartition(i) && !inner.Contains(i)).ToList();
    }

    /// <summary>Property categories stored in the selection tree itself, not in the property section (seen on models appended to an NWD).</summary>
    public IReadOnlyList<PropertyCategory> InlineCategories(int i) => inline.TryGetValue(source[i], out var l) ? l : [];
    readonly Dictionary<int, List<PropertyCategory>> inline = new();

    /// <summary>The objects at the top of the tree.</summary>
    public IEnumerable<int> Roots()
    {
        for (int c = 0; c < Count; c = subtreeEnd[c]) yield return c;
    }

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
    byte[] bytes = [];
    // a model file (partition) ends with data on where it came from (a file, or a link to a model on
    // Autodesk Docs), not read here: what comes next starts with the next new object
    bool trailer;

    sealed record ClassNameObj(string User, string Internal);
    sealed record NodeObj(int Index);

    /// <summary>A tree with no objects, for a file whose tree could not be read.</summary>
    public static Hierarchy Empty()
    {
        var h = new Hierarchy();
        h.Finish();
        return h;
    }

    public static Hierarchy Parse(byte[] data)
    {
        var h = new Hierarchy();
        h.ParseAll(data);
        return h;
    }

    void ParseAll(byte[] data)
    {
        bytes = data;
        r = new Reader(new Section(data), 0);
        uint n = r.U32();
        var counts = new uint[n];
        for (int i = 0; i < n; i++) counts[i] = r.U32();
        AttributeCountsPerChunk = counts;
        r.U32();
        uint partitions = r.U32();
        try
        {
            for (int i = 0; i < partitions; i++)
            {
                SkipTrailer($"Model {i + 1} of {partitions}");
                Ptr(-1, 0);
            }
        }
        catch (Exception e) when (e is InvalidDataException or EndOfStreamException or ArgumentOutOfRangeException or KeyNotFoundException or IndexOutOfRangeException or OverflowException)
        {
            // keep the objects read so far: clashes on objects past them show no details
            if (names.Count == 0) throw;
            Truncated = $"Only {names.Count:N0} objects of the selection tree could be read ({e.Message})";
        }
        Finish();
        objs.Clear();
        bytes = [];
    }

    /// <summary>Set when only part of the tree could be read: what went wrong.</summary>
    public string? Truncated { get; private set; }

    /// <summary>
    /// After a model file's trailer, move on to the next node: the next new object of a node class. The
    /// trailer can hold new objects of its own (a file's lights, say), so its id can be a little higher.
    /// </summary>
    void SkipTrailer(string what)
    {
        if (!trailer) return;
        trailer = false;
        var data = bytes.AsSpan();
        for (long p = r.Pos; p + 16 <= data.Length; p += 4)
        {
            uint id = BinaryPrimitives.ReadUInt32LittleEndian(data[(int)p..]);
            if (id <= maxId || id > maxId + 256) continue;
            uint cls = BinaryPrimitives.ReadUInt32LittleEndian(data[(int)(p + 4)..]);
            if (cls is not (ClassPartition or ClassGroup or ClassGeometry)) continue;
            // a name follows (after a u32 for a model file): a plausible length
            long at = p + 8 + (cls == ClassPartition ? 4 : 0);
            if (at + 4 > data.Length) break;
            uint len = BinaryPrimitives.ReadUInt32LittleEndian(data[(int)at..]);
            if (len > 4096 || at + 4 + len > data.Length) continue;
            r.Pos = p;
            maxId = id - 1;
            return;
        }
        throw new InvalidDataException($"{what} not found in the selection tree.");
    }

    object? Ptr(int parent, int depth)
    {
        long start = r.Pos;
        uint a = r.U32();
        if (a == 0) return null;
        // a reference: to an object read before (or, in a trailer skipped, unknown: no class name)
        if (a == 1) return objs.GetValueOrDefault(r.U32());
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
            source.Add(idx); endOf.Add(-1);
            var node = new NodeObj(idx);
            objs[a] = node;
            var co = Ptr(-1, 0) as ClassNameObj;
            if (co != null) { classUser[idx] = co.User; classInternal[idx] = co.Internal; }
            flags[idx] = r.U32();
            r.U32();
            uint nAttr = r.U32();
            int nulls = 0;
            for (int k = 0; k < nAttr; k++) if (Attr(idx)) nulls++;
            nullAttrs[idx] = nulls;
            if (cls != ClassGeometry)
            {
                uint nc = r.U32();
                for (int k = 0; k < nc; k++)
                {
                    SkipTrailer($"Object {k + 1} of {nc} in {name}");
                    // a child read before: an object used more than once. Navisworks numbers the objects of
                    // the tree as if each use were a copy (clash items and geometry refer to these numbers).
                    if (r.PeekU32() == 1)
                    {
                        r.U32();
                        uint refId = r.U32();
                        if (objs.GetValueOrDefault(refId) is NodeObj shared) Repeat(shared.Index, idx, depth + 1);
                        continue;
                    }
                    Ptr(idx, depth + 1);
                }
            }
            endOf[idx] = names.Count;
            if (cls == ClassPartition) trailer = true;
            return node;
        }
        throw new InvalidDataException($"Unknown selection tree object class 0x{cls:x} (id {a}) at 0x{start:x}.");
    }

    /// <summary>Adds a copy of the subtree of node <paramref name="orig"/> (read before) under <paramref name="parent"/>.</summary>
    void Repeat(int orig, int parent, int depth)
    {
        int end = endOf[orig];
        if (end < 0) throw new InvalidDataException($"Object {orig} is used inside itself.");
        if (names.Count + (end - orig) > 20_000_000) throw new InvalidDataException("The selection tree repeats objects too often.");
        int at = names.Count, shift = depth - depths[orig];
        for (int k = orig; k < end; k++)
        {
            names.Add(names[k]); classUser.Add(classUser[k]); classInternal.Add(classInternal[k]); flags.Add(flags[k]);
            parents.Add(k == orig ? parent : at + (parents[k] - orig));
            depths.Add(depths[k] + shift); classes.Add(classes[k]); nullAttrs.Add(nullAttrs[k]);
            source.Add(source[k]); endOf.Add(at + (endOf[k] - orig));
        }
    }

    /// <summary>Reads one attribute slot. Returns true for an empty slot (its data is in the property section).</summary>
    bool Attr(int node)
    {
        long start = r.Pos;
        uint a = r.U32();
        if (a == 0) return true;
        if (a == 1)
        {
            var o = objs.GetValueOrDefault(r.U32());
            if (o is PropertyCategory shared) AddInline(node, shared);
            else if (o is NodeTransform x) (transforms.TryGetValue(node, out var l) ? l : transforms[node] = new()).Add(x);
            return false;
        }
        uint cls = r.U32();
        if (a > maxId) maxId = a;
        if (cls is PropertyStore.ClassCategory or PropertyStore.ClassId or PropertyStore.ClassLinks)
        {
            var cat = Category(cls);
            objs[a] = cat;
            AddInline(node, cat);
            return false;
        }
        // inline objects: a name (or -1), two u32s, then (aligned) for transforms 0x27 a 3 x 4 matrix and
        // a u32, 0x28 a position, 0x29 a position and a rotation quaternion (models published from Autodesk
        // Docs); for a material 0x1f (models appended to an NWD) ambient, diffuse, specular and emissive
        // colours, shininess and transparency
        if (cls is 0x1f or 0x27 or 0x28 or 0x29)
        {
            r.SkipStr();
            r.U32(); r.U32();
            r.Align8();
            switch (cls)
            {
                case 0x27: { var m = r.F64s(12); r.U32(); AddTransform(node, a, new NodeTransform(cls, m)); break; }
                case 0x28: AddTransform(node, a, new NodeTransform(cls, r.F64s(3))); break;
                case 0x29: AddTransform(node, a, new NodeTransform(cls, r.F64s(7))); break;
                default: r.Skip(112); objs[a] = cls; break;
            }
            return false;
        }
        // a material (models appended to an NWD): a name, two u32s and its definition
        if (cls == 0xc8)
        {
            r.SkipStr();
            r.U32(); r.U32();
            MaterialDefinition();
            objs[a] = cls;
            return false;
        }
        throw new InvalidDataException($"Unknown attribute class 0x{cls:x} (id {a}) at 0x{start:x}.");
    }

    /// <summary>
    /// A pointer to a material definition (class 0xb9, as in the geometry placement): JSON text, then
    /// either a u32 (older files) or -1 and a list of the image files it uses (some embedded in the file).
    /// </summary>
    void MaterialDefinition()
    {
        long start = r.Pos;
        uint a = r.U32();
        if (a == 0) return;
        if (a == 1) { r.U32(); return; }
        uint cls = r.U32();
        if (a > maxId) maxId = a;
        if (cls != 0xb9) throw new InvalidDataException($"Unknown material class 0x{cls:x} (id {a}) at 0x{start:x}.");
        if (r.PeekU32() == uint.MaxValue) { r.U32(); r.SkipStr(); r.U32(); }
        else
        {
            r.SkipStr();
            r.U32();
            uint files = r.U32();
            if (files > 10_000) throw new InvalidDataException($"{files} material images at 0x{r.Pos - 4:x}.");
            for (int k = 0; k < files; k++) r.SkipMaterialImage();
        }
        objs[a] = cls;
    }

    void AddTransform(int node, uint id, NodeTransform x)
    {
        objs[id] = x;
        (transforms.TryGetValue(node, out var l) ? l : transforms[node] = new()).Add(x);
    }

    readonly Dictionary<int, List<NodeTransform>> transforms = new();

    /// <summary>Transforms kept on a node of the tree (class 0x27 matrix, 0x28 position, 0x29 position and rotation).</summary>
    public IReadOnlyList<NodeTransform> TransformsOf(int i) => transforms.TryGetValue(source[i], out var l) ? l : [];
    public IEnumerable<int> NodesWithTransforms => transforms.Keys;

    void AddInline(int node, PropertyCategory c)
    {
        if (!inline.TryGetValue(node, out var l)) inline[node] = l = new();
        l.Add(c);
    }

    /// <summary>A property category in the tree: the same layout as in the property section.</summary>
    PropertyCategory Category(uint cls)
    {
        r.SkipStr();
        var (cn, ci) = ClassNameAt();
        if (cls == PropertyStore.ClassId)
        {
            r.U32();
            return new(cn, ci, [new Property("Value", "value", PropertyKind.Integer, (long)r.U64())]);
        }
        r.U32();
        uint n = PropertyStore.Count(r);
        var props = new List<Property>((int)n);
        for (int k = 0; k < n; k++)
        {
            if (cls == PropertyStore.ClassLinks)
            {
                string name = r.Str(), url = r.Str();
                ClassNameAt(); r.U32();
                props.Add(new Property(name, name, PropertyKind.Text, url));
                continue;
            }
            var (pn, pi) = ClassNameAt();
            var (v, kind) = PropertyStore.ReadValue(r, ClassNameAt);
            props.Add(new Property(pn, pi, kind, v));
        }
        return cls == PropertyStore.ClassLinks ? PropertyStore.Links(props) : new(cn, ci, props);
    }

    (string, string) ClassNameAt() => Ptr(-1, 0) is ClassNameObj c ? (c.User, c.Internal) : ("?", "?");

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

        // a repeated object shares the property slots of its first occurrence
        firstSlot = new int[n];
        int slot = 0;
        for (int i = 0; i < n; i++)
        {
            if (source[i] != i) { firstSlot[i] = firstSlot[source[i]]; continue; }
            firstSlot[i] = slot;
            slot += nullAttrs[i];
        }
        TotalSlots = slot;

        // the nearest model file at or above each node (a parent comes before its children)
        partitionOf = new int[n];
        for (int i = 0; i < n; i++)
            partitionOf[i] = classes[i] == ClassPartition ? i : parents[i] >= 0 ? partitionOf[parents[i]] : -1;
    }
}

/// <summary>A transform stored on a node of the selection tree: its class and values.</summary>
public sealed record NodeTransform(uint Class, double[] Values);
