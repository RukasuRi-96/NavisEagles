using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;
using NavisEagles.Nwd.Container;

namespace NavisEagles.Nwd.Tests;

/// <summary>Builds small synthetic LcUStream files, so the reader can be tested without a real model.</summary>
public class ContainerTests : IDisposable
{
    readonly string dir = Directory.CreateTempSubdirectory("nwdtest").FullName;

    public void Dispose() => Directory.Delete(dir, true);

    internal static byte[] Zlib(byte[] data)
    {
        using var ms = new MemoryStream();
        using (var z = new ZLibStream(ms, CompressionLevel.Optimal)) z.Write(data);
        return ms.ToArray();
    }

    static byte[] Pattern(int length, int seed)
    {
        var b = new byte[length];
        new Random(seed).NextBytes(b);
        return b;
    }

    static byte[] U32s(params uint[] v)
    {
        var b = new byte[v.Length * 4];
        for (int i = 0; i < v.Length; i++) BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(i * 4), v[i]);
        return b;
    }

    internal sealed record Part(string Name, uint Kind, byte[] Bytes, ulong Extra);

    /// <summary>A chunked section: 4-byte chunk size, zlib chunks, then the compressed index.</summary>
    static Part Chunked(string name, byte[] data, int chunkSize, bool withBlobSizes)
    {
        var chunks = data.Chunk(chunkSize).Select(c => Zlib(c)).ToArray();
        var sizes = chunks.Select(c => (uint)c.Length).ToArray();
        byte[] index = withBlobSizes
            ? Zlib([.. U32s(1, (uint)chunks.Length), .. U32s(sizes), .. U32s((uint)data.Length)])
            : Zlib([.. U32s((uint)chunks.Length), .. U32s(sizes)]);
        byte[] bytes = [.. U32s((uint)chunkSize), .. chunks.SelectMany(c => c), .. index];
        return new Part(name, 1, bytes, (ulong)index.Length << 32 | 4);
    }

    string Write(params Part[] parts) => WriteFile(dir, parts);

    /// <summary>Writes an LcUStream file holding the given sections into <paramref name="dir"/>.</summary>
    internal static string WriteFile(string dir, params Part[] parts)
    {
        const string header = "#LcUStream-V1.1 test\n";
        using var f = new MemoryStream();
        f.Write(Encoding.ASCII.GetBytes(header));
        var offsets = new List<long>();
        foreach (var p in parts) { offsets.Add(f.Position); f.Write(p.Bytes); }

        var toc = new MemoryStream();
        void Pad8() { while (toc.Length % 8 != 0) toc.WriteByte(0); }
        void U64(ulong v) { Pad8(); var b = new byte[8]; BinaryPrimitives.WriteUInt64LittleEndian(b, v); toc.Write(b); }
        toc.Write(U32s(0, (uint)parts.Length));
        for (int i = 0; i < parts.Length; i++)
        {
            var name = Encoding.UTF8.GetBytes(parts[i].Name);
            toc.Write(U32s((uint)name.Length));
            toc.Write(name);
            while (toc.Length % 4 != 0) toc.WriteByte(0);
            toc.Write(U32s(parts[i].Kind));
            U64((ulong)offsets[i]);
            U64((ulong)parts[i].Bytes.Length);
            U64(parts[i].Extra);
        }

        long tocOffset = f.Position;
        f.Write(Encoding.ASCII.GetBytes("#LcUStream-TOC test\n"));
        f.Write(Zlib(toc.ToArray()));
        f.Write(new byte[8]);
        var off = new byte[8];
        BinaryPrimitives.WriteUInt64LittleEndian(off, (ulong)tocOffset);
        f.Write(off);
        f.Write(Encoding.ASCII.GetBytes(header));

        string path = Path.Combine(dir, $"model{parts.Length}.nwd");
        File.WriteAllBytes(path, f.ToArray());
        return path;
    }

    [Fact]
    public void ReadsRawZlibAndChunkedSections()
    {
        var raw = Pattern(100, 1);
        var whole = Encoding.ASCII.GetBytes(string.Concat(Enumerable.Repeat("clash ", 500)));
        var props = Pattern(10_000, 2);
        var geometry = Pattern(200_000, 3);
        string path = Write(
            new Part("LcOaDocument\\LcRaw", 3, raw, 0),
            new Part("LcOaDocument\\LcOpClashElement", 1, Zlib(whole), 0),
            Chunked("LcOaDocument\\LcOaPartitionProps", props, 4096, withBlobSizes: false),
            Chunked("LcOaDocument\\LcOaGeometry", geometry, 65536, withBlobSizes: true));

        using var c = NwdContainer.Open(path);
        Assert.Equal(4, c.Entries.Count);
        Assert.StartsWith("#LcUStream", c.Header);
        Assert.Equal(raw, c.ReadAll(c.Find("LcRaw")!));
        Assert.Equal(whole, c.ReadAll(c.Find("LcOpClashElement")!));
        Assert.Equal(props, c.ReadAll(c.Find("LcOaPartitionProps")!));

        var g = c.Open(c.Find("LcOaGeometry")!, cacheBytes: 100_000);
        Assert.Equal(geometry.Length, g.Length);
        Assert.Equal(4, g.ChunkCount);
        // a read that crosses a chunk boundary
        Assert.Equal(geometry.AsSpan(65530, 20).ToArray(), g.ReadBlock(65530, 20));
        Assert.Equal(geometry, c.ReadAll(c.Find("LcOaGeometry")!));
        Assert.Null(c.Find("Missing"));
    }

    [Fact]
    public void ReaderCrossesChunksWithUnknownSizes()
    {
        var data = new MemoryStream();
        data.Write(U32s(5));
        data.Write(Encoding.UTF8.GetBytes("Walls"));
        data.Write(new byte[3]);
        data.Write(U32s(7));
        var d = new byte[8];
        BinaryPrimitives.WriteDoubleLittleEndian(d, 304.8);
        data.Write(d);
        var bytes = data.ToArray();
        var pieces = new[] { bytes[..3], bytes[3..9], bytes[9..] };

        var s = new Section(pieces.Length, i => pieces[i], 0, 0, long.MaxValue);
        var r = s.Reader();
        Assert.Equal("Walls", r.Str());
        Assert.Equal(7u, r.U32());
        Assert.Equal(304.8, r.F64());
        Assert.Equal(bytes.Length, s.Length);
    }

    [Fact]
    public void RejectsFilesThatAreNotNavisworks()
    {
        string path = Path.Combine(dir, "notes.nwd");
        File.WriteAllText(path, "this is a text file\n");
        var e = Assert.Throws<InvalidDataException>(() => NwdContainer.Open(path));
        Assert.Contains("not a Navisworks", e.Message);
        File.Delete(path);   // fails on Windows if the reader left the file open
    }

    [Fact]
    public void RejectsDamagedFilesAndReleasesThem()
    {
        string path = Path.Combine(dir, "damaged.nwd");
        File.WriteAllBytes(path, [.. Encoding.ASCII.GetBytes("#LcUStream-V1.1 test\n"), .. Pattern(500, 4)]);
        Assert.ThrowsAny<Exception>(() => NwdContainer.Open(path));
        File.Delete(path);
    }

    [Fact]
    public void ParsesBothChunkIndexLayouts()
    {
        var a = ChunkIndex.Parse(U32s(2, 10, 20));
        Assert.Equal([10u, 20u], a.CompressedSizes);
        Assert.Null(a.BlobSizes);

        var b = ChunkIndex.Parse(U32s(1, 2, 10, 20, 99));
        Assert.Equal([10u, 20u], b.CompressedSizes);
        Assert.Equal([99u], b.BlobSizes!);
    }
}
