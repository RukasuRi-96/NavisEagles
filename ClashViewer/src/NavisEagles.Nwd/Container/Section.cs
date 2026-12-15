using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;

namespace NavisEagles.Nwd.Container;

/// <summary>
/// Random access to the decompressed bytes of one section of an NWD file.
/// A section is either one block held in memory, or a run of zlib chunks that
/// are decompressed on demand and kept in a small cache.
/// </summary>
public sealed class Section
{
    readonly Func<int, byte[]>? loadChunk;
    readonly long[] starts;        // decompressed start of each chunk; starts[n] = total length
    int knownStarts;               // starts[0..knownStarts] are valid
    readonly int chunkCount;
    readonly byte[]?[] cache;
    readonly long[] lastUse;
    long useClock, cachedBytes;
    readonly long cacheLimit;
    readonly object gate = new();

    /// <summary>A section held entirely in memory.</summary>
    public Section(byte[] data)
    {
        chunkCount = 1;
        starts = [0, data.LongLength];
        knownStarts = 1;
        cache = [data];
        lastUse = [0];
        cacheLimit = long.MaxValue;
    }

    /// <summary>
    /// A chunked section. <paramref name="chunkSize"/> is the decompressed size of every chunk
    /// but the last, or 0 when sizes are only known after decompressing.
    /// </summary>
    public Section(int chunks, Func<int, byte[]> load, int chunkSize, long totalLength, long cacheBytes)
    {
        chunkCount = chunks;
        loadChunk = load;
        starts = new long[chunks + 1];
        cache = new byte[]?[chunks];
        lastUse = new long[chunks];
        cacheLimit = cacheBytes;
        if (chunkSize > 0)
        {
            for (int i = 0; i < chunks; i++) starts[i] = (long)i * chunkSize;
            starts[chunks] = totalLength;
            knownStarts = chunks;
        }
    }

    public int ChunkCount => chunkCount;

    public long Length
    {
        get { EnsureStarts(chunkCount - 1); return starts[chunkCount]; }
    }

    public long ChunkStart(int i) { EnsureStarts(i); return starts[i]; }

    void EnsureStarts(int i)
    {
        if (i < knownStarts) return;
        lock (gate)
        {
            while (knownStarts <= i)
            {
                var c = GetChunkLocked(knownStarts);
                starts[knownStarts + 1] = starts[knownStarts] + c.Length;
                knownStarts++;
            }
        }
    }

    /// <summary>Index of the chunk holding <paramref name="pos"/>.</summary>
    public int ChunkOf(long pos)
    {
        if (pos < 0) throw new ArgumentOutOfRangeException(nameof(pos));
        if (knownStarts == chunkCount)
        {
            int lo = 0, hi = chunkCount - 1;
            while (lo < hi)
            {
                int mid = (lo + hi + 1) >> 1;
                if (starts[mid] <= pos) lo = mid; else hi = mid - 1;
            }
            if (pos >= starts[chunkCount]) throw new EndOfStreamException();
            return lo;
        }
        // sizes not known yet: walk forward
        for (int i = 0; i < chunkCount; i++)
        {
            EnsureStarts(i);
            if (pos < starts[i + 1]) return i;
        }
        throw new EndOfStreamException();
    }

    // chunks being decompressed, so other threads wait for that one instead of decompressing it again
    readonly Dictionary<int, Lazy<byte[]>> loading = new();

    /// <summary>
    /// The decompressed chunk i. Several threads can decompress different chunks at the same time;
    /// a thread asking for a chunk that another is decompressing waits for it.
    /// </summary>
    public byte[] GetChunk(int i)
    {
        Lazy<byte[]> job;
        bool mine = false;
        lock (gate)
        {
            lastUse[i] = ++useClock;
            if (cache[i] is { } hit) return hit;
            if (!loading.TryGetValue(i, out job!))
            {
                job = new Lazy<byte[]>(() => loadChunk!(i), LazyThreadSafetyMode.ExecutionAndPublication);
                loading[i] = job;
                mine = true;
            }
        }
        try
        {
            var c = job.Value;
            if (mine) lock (gate) Keep(i, c);
            return c;
        }
        finally
        {
            if (mine) lock (gate) loading.Remove(i);
        }
    }

    byte[] GetChunkLocked(int i)
    {
        lastUse[i] = ++useClock;
        var c = cache[i];
        if (c != null) return c;
        c = loadChunk!(i);
        Keep(i, c);
        return c;
    }

    /// <summary>Keep chunk i in the cache, dropping the least recently used ones past the limit. Called under the lock.</summary>
    void Keep(int i, byte[] c)
    {
        if (cache[i] != null) return;
        cache[i] = c;
        cachedBytes += c.Length;
        while (cachedBytes > cacheLimit)
        {
            int victim = -1; long best = long.MaxValue;
            for (int k = 0; k < chunkCount; k++)
                if (cache[k] != null && k != i && lastUse[k] < best) { best = lastUse[k]; victim = k; }
            if (victim < 0) break;
            cachedBytes -= cache[victim]!.Length;
            cache[victim] = null;
        }
    }

    /// <summary>Copy bytes starting at <paramref name="pos"/>, across chunk borders if needed.</summary>
    public void Read(long pos, Span<byte> dst)
    {
        while (dst.Length > 0)
        {
            int ci = ChunkOf(pos);
            var c = GetChunk(ci);
            int rel = (int)(pos - starts[ci]);
            int n = Math.Min(dst.Length, c.Length - rel);
            c.AsSpan(rel, n).CopyTo(dst);
            dst = dst[n..];
            pos += n;
        }
    }

    public byte[] ReadBlock(long pos, int length)
    {
        var b = new byte[length];
        Read(pos, b);
        return b;
    }

    public Reader Reader(long pos = 0) => new(this, pos);

    internal static byte[] Inflate(ReadOnlySpan<byte> compressed, int expected = 0)
    {
        using var src = new MemoryStream(compressed.ToArray(), writable: false);
        using var z = new ZLibStream(src, CompressionMode.Decompress);
        if (expected > 0)
        {
            var buf = new byte[expected];
            int got = 0;
            while (got < expected)
            {
                int n = z.Read(buf, got, expected - got);
                if (n == 0) break;
                got += n;
            }
            if (got == expected && z.ReadByte() < 0) return buf;
            // size differs from what we expected: fall back to growing buffer
            using var src2 = new MemoryStream(compressed.ToArray(), writable: false);
            using var z2 = new ZLibStream(src2, CompressionMode.Decompress);
            using var ms2 = new MemoryStream();
            z2.CopyTo(ms2);
            return ms2.ToArray();
        }
        using var ms = new MemoryStream();
        z.CopyTo(ms);
        return ms.ToArray();
    }
}

/// <summary>Little-endian reader with the alignment rules of the NWD object streams.</summary>
public sealed class Reader
{
    readonly Section section;
    byte[] buf = [];
    long bufStart;
    long pos;

    public Reader(Section s, long p) { section = s; pos = p; }

    public long Pos { get => pos; set => pos = value; }
    public Section Section => section;

    ReadOnlySpan<byte> Take(int n)
    {
        long rel = pos - bufStart;
        if (rel >= 0 && rel + n <= buf.Length)
        {
            pos += n;
            return buf.AsSpan((int)rel, n);
        }
        return TakeSlow(n);
    }

    ReadOnlySpan<byte> TakeSlow(int n)
    {
        int ci = section.ChunkOf(pos);
        buf = section.GetChunk(ci);
        bufStart = section.ChunkStart(ci);
        long rel = pos - bufStart;
        if (rel + n <= buf.Length)
        {
            pos += n;
            return buf.AsSpan((int)rel, n);
        }
        var tmp = new byte[n];
        section.Read(pos, tmp);
        pos += n;
        return tmp;
    }

    public uint U32() => BinaryPrimitives.ReadUInt32LittleEndian(Take(4));
    public int I32() => BinaryPrimitives.ReadInt32LittleEndian(Take(4));
    public float F32() => BinaryPrimitives.ReadSingleLittleEndian(Take(4));
    public uint PeekU32() { var p = pos; var v = U32(); pos = p; return v; }
    /// <summary>The u32 <paramref name="ahead"/> u32s after the current one, without moving.</summary>
    public uint PeekU32(int ahead) { var p = pos; pos += 4L * ahead; var v = U32(); pos = p; return v; }
    public void Align8() => pos = (pos + 7) & ~7L;
    public void Align4() => pos = (pos + 3) & ~3L;
    public double F64() { Align8(); return BinaryPrimitives.ReadDoubleLittleEndian(Take(8)); }
    public ulong U64() { Align8(); return BinaryPrimitives.ReadUInt64LittleEndian(Take(8)); }
    public void Skip(long n) => pos += n;

    public Guid Guid() => new(Take(16));

    /// <summary>Length-prefixed UTF-8 string, padded to 4 bytes.</summary>
    public string Str() => StrOfLength(U32());

    /// <summary>A string whose length was read already. A length of -1 is a string left out: empty.</summary>
    public string StrOfLength(uint length)
    {
        if (length == 0 || length == uint.MaxValue) return "";
        if (length > 1 << 24) throw new InvalidDataException($"string length {length} at {pos - 4:x}");
        int n = (int)length;
        string s = Encoding.UTF8.GetString(Take(n));
        pos += ((n + 3) & ~3) - n;
        return s;
    }

    public void SkipStr()
    {
        uint n = U32();
        if (n == uint.MaxValue) return;
        if (n > 1 << 24) throw new InvalidDataException($"string length {n} at {pos - 4:x}");
        pos += (n + 3) & ~3;
    }

    /// <summary>
    /// Skips one image file of a material definition (class 0xb9): its path, then a u32. 0: only the path is
    /// kept, and another u32 follows. 1: the image itself is embedded: a source name ("navis"), its file type
    /// ("png"), its size as an aligned u64, the bytes, then padding to 4 (no second u32).
    /// </summary>
    public void SkipMaterialImage()
    {
        SkipStr();
        long at = pos;
        uint embedded = U32();
        if (embedded == 0) { U32(); return; }
        if (embedded != 1) throw new InvalidDataException($"Unknown material image kind {embedded} at 0x{at:x}.");
        SkipStr();
        SkipStr();
        ulong n = U64();
        if (n > (ulong)Math.Max(0, section.Length - pos)) throw new InvalidDataException($"Material image of {n} bytes at 0x{at:x} runs past the end.");
        pos += (long)n;
        Align4();
    }

    public double[] F64s(int n)
    {
        var v = new double[n];
        for (int i = 0; i < n; i++) v[i] = F64();
        return v;
    }

    public float[] F32s(int n)
    {
        var v = new float[n];
        var s = Take(4 * n);
        for (int i = 0; i < n; i++) v[i] = BinaryPrimitives.ReadSingleLittleEndian(s[(4 * i)..]);
        return v;
    }
}
