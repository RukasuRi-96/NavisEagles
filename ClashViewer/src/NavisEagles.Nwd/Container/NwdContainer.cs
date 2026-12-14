using System.Buffers.Binary;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace NavisEagles.Nwd.Container;

/// <summary>One entry of the table of contents at the end of an NWD/NWC file.</summary>
public sealed record SectionEntry(string Name, uint Kind, long Offset, long Size, ulong Extra)
{
    /// <summary>The part of the name after the last backslash, e.g. "LcOpClashElement".</summary>
    public string ShortName => Name[(Name.LastIndexOf('\\') + 1)..];
}

/// <summary>
/// Reader for the "LcUStream" container used by Navisworks NWD and NWC files.
/// Layout: a header line, the sections, then a table of contents (a second header
/// line and one zlib stream), then 8 bytes, the table's offset and the header line again.
/// </summary>
public sealed class NwdContainer : IDisposable
{
    readonly SafeFileHandle handle;
    public string Path { get; }
    public long FileLength { get; }
    public string Header { get; }
    public string TocHeader { get; }
    public IReadOnlyList<SectionEntry> Entries { get; }

    NwdContainer(string path)
    {
        Path = path;
        handle = File.OpenHandle(path, FileMode.Open, FileAccess.Read, FileShare.Read, FileOptions.RandomAccess);
        try
        {
            FileLength = RandomAccess.GetLength(handle);
            (Header, TocHeader, Entries) = ReadTableOfContents();
        }
        catch
        {
            // close the file at once, or Windows keeps it locked after a failed open
            handle.Dispose();
            throw;
        }
    }

    (string Header, string TocHeader, List<SectionEntry> Entries) ReadTableOfContents()
    {
        if (FileLength < 64) throw new InvalidDataException("This is not a Navisworks NWD or NWC file (it is too small).");

        var head = ReadBytes(0, (int)Math.Min(256, FileLength));
        int nl = Array.IndexOf(head, (byte)'\n');
        if (nl < 0 || !Encoding.ASCII.GetString(head, 0, Math.Min(nl, 10)).StartsWith("#LcUStream"))
            throw new InvalidDataException("This is not a Navisworks NWD or NWC file (no LcUStream header).");
        string header = Encoding.ASCII.GetString(head, 0, nl + 1);

        var tail = ReadBytes(FileLength - header.Length - 16, 16);
        long tocOff = (long)BinaryPrimitives.ReadUInt64LittleEndian(tail.AsSpan(8));
        if (tocOff <= 0 || tocOff >= FileLength) throw new InvalidDataException("The file's table of contents is missing or damaged.");
        int tocLen = (int)(FileLength - header.Length - 16 - tocOff);
        if (tocLen <= 0) throw new InvalidDataException("The file's table of contents is missing or damaged.");
        var tocBytes = ReadBytes(tocOff, tocLen);
        int nl2 = Array.IndexOf(tocBytes, (byte)'\n');
        string tocHeader = Encoding.ASCII.GetString(tocBytes, 0, nl2 + 1);
        int z = nl2 + 1;
        while (z + 1 < tocBytes.Length && !(tocBytes[z] == 0x78 && ((0x78 << 8) | tocBytes[z + 1]) % 31 == 0)) z++;
        var toc = Section.Inflate(tocBytes.AsSpan(z));

        var r = new Reader(new Section(toc), 0);
        r.I32();
        uint count = r.U32();
        if (count > 1_000_000) throw new InvalidDataException("The file's table of contents is damaged.");
        var list = new List<SectionEntry>((int)count);
        for (int i = 0; i < count; i++)
        {
            string name = r.Str();
            uint kind = r.U32();
            r.Align8();
            long off = (long)r.U64(), size = (long)r.U64();
            ulong extra = r.U64();
            list.Add(new SectionEntry(name, kind, off, size, extra));
        }
        return (header, tocHeader, list);
    }

    public static NwdContainer Open(string path) => new(path);

    public SectionEntry? Find(string shortName) =>
        Entries.FirstOrDefault(e => e.ShortName.Equals(shortName, StringComparison.Ordinal));

    public byte[] ReadBytes(long offset, int length)
    {
        var b = new byte[length];
        int got = 0;
        while (got < length)
        {
            int n = RandomAccess.Read(handle, b.AsSpan(got), offset + got);
            if (n <= 0) throw new EndOfStreamException();
            got += n;
        }
        return b;
    }

    /// <summary>Decompress a whole section into memory.</summary>
    public byte[] ReadAll(SectionEntry e)
    {
        if (e.Kind == 3) return ReadBytes(e.Offset, checked((int)e.Size));
        if ((e.Extra & 0xffffffff) != 0)
        {
            var s = Open(e, long.MaxValue);
            var all = new byte[s.Length];
            s.Read(0, all);
            return all;
        }
        return Section.Inflate(ReadBytes(e.Offset, checked((int)e.Size)));
    }

    /// <summary>
    /// Open a section for random access. Chunked sections (a 4-byte prefix, then zlib chunks,
    /// then a compressed index whose size is the high half of Extra) are decompressed on demand.
    /// </summary>
    public Section Open(SectionEntry e, long cacheBytes = 64L << 20)
    {
        int prefix = (int)(e.Extra & 0xffffffff);
        if (e.Kind == 3 || prefix == 0) return new Section(ReadAll(e));
        int indexLen = (int)(e.Extra >> 32);
        if (indexLen <= 0) throw new InvalidDataException($"Section {e.ShortName} has no chunk index.");
        var index = Section.Inflate(ReadBytes(e.Offset + e.Size - indexLen, indexLen));
        var info = ChunkIndex.Parse(index);
        int chunkSize = prefix >= 4 ? (int)BinaryPrimitives.ReadUInt32LittleEndian(ReadBytes(e.Offset, 4)) : 0;

        var compOff = new long[info.CompressedSizes.Length + 1];
        compOff[0] = e.Offset + prefix;
        for (int i = 0; i < info.CompressedSizes.Length; i++) compOff[i + 1] = compOff[i] + info.CompressedSizes[i];
        if (compOff[^1] != e.Offset + e.Size - indexLen)
            throw new InvalidDataException($"Section {e.ShortName}: chunk sizes do not add up.");

        int n = info.CompressedSizes.Length;
        Func<int, byte[]> load = i =>
        {
            var raw = ReadBytes(compOff[i], (int)(compOff[i + 1] - compOff[i]));
            int expect = info.BlobSizes != null && chunkSize > 0 && i < n - 1 ? chunkSize : 0;
            return Section.Inflate(raw, expect);
        };
        if (info.BlobSizes != null && chunkSize > 0)
        {
            long total = 0;
            foreach (var s in info.BlobSizes) total += s;
            return new Section(n, load, chunkSize, total, cacheBytes) { };
        }
        return new Section(n, load, 0, 0, cacheBytes);
    }

    /// <summary>The chunk index of a chunked section.</summary>
    public ChunkIndex ReadChunkIndex(SectionEntry e)
    {
        int indexLen = (int)(e.Extra >> 32);
        return ChunkIndex.Parse(Section.Inflate(ReadBytes(e.Offset + e.Size - indexLen, indexLen)));
    }

    public void Dispose() => handle.Dispose();
}

/// <summary>
/// Index stored after the chunks of a chunked section. Two layouts are known:
/// [n, n compressed sizes] (properties) and [nBlobs, n, n compressed sizes, nBlobs blob sizes] (geometry).
/// Either may be padded with zeros to a multiple of 8 bytes.
/// </summary>
public sealed record ChunkIndex(uint[] CompressedSizes, uint[]? BlobSizes)
{
    public static ChunkIndex Parse(byte[] b)
    {
        if (b.Length < 4) throw new InvalidDataException("Unknown chunk index layout (empty).");
        // the index fills the bytes exactly, or up to the next multiple of 8 with zeros after it
        bool Fits(long used) => used <= b.Length && (used == b.Length || (b.Length == ((used + 7) & ~7L) && b.AsSpan((int)used).IndexOfAnyExcept((byte)0) < 0));
        uint a = BinaryPrimitives.ReadUInt32LittleEndian(b);
        if (Fits(4 + 4L * a))
            return new ChunkIndex(Read(b, 4, (int)a), null);
        if (b.Length >= 8)
        {
            uint n = BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(4));
            if (Fits(8 + 4L * n + 4L * a))
                return new ChunkIndex(Read(b, 8, (int)n), Read(b, 8 + 4 * (int)n, (int)a));
        }
        throw new InvalidDataException($"Unknown chunk index layout ({b.Length} bytes, starting {a}).");
    }

    static uint[] Read(byte[] b, int off, int n)
    {
        var v = new uint[n];
        for (int i = 0; i < n; i++) v[i] = BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(off + 4 * i));
        return v;
    }
}
