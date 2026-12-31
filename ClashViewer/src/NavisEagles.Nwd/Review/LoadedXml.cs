using System.Text;
using System.Text.Json;

namespace NavisEagles.Nwd.Review;

/// <summary>
/// A viewpoints XML loaded to read alongside an NWD's own viewpoints: comments and markups sent by colleagues or
/// other parties (exported from Navisworks' Saved Viewpoints, or by this program). Kept as received, so a later
/// version reads it with whatever it has learnt.
/// </summary>
public sealed class LoadedXmlFile
{
    /// <summary>Its number among the files loaded for this NWD, never used twice (viewpoint ids are made from it).</summary>
    public int No { get; set; }
    public string Name { get; set; } = "";
    public DateTime Added { get; set; } = DateTime.Now;
    public string Xml { get; set; } = "";
}

public sealed class LoadedXmlList
{
    public List<LoadedXmlFile> Files { get; set; } = new();
    /// <summary>The number the next file loaded gets.</summary>
    public int Next { get; set; } = 1;
}

/// <summary>
/// Keeps the viewpoint XML files loaded for each NWD in the settings folder, next to its review (in memory when
/// there is none), so they are there again the next time the NWD is opened, also when tonight's NWD replaces
/// yesterday's in the same place.
/// </summary>
public sealed class LoadedXmlStore(string? folder)
{
    /// <summary>Larger than any viewpoints XML seen: hundreds of viewpoints with markups are a few megabytes.</summary>
    public const int MaxBytes = 64 * 1024 * 1024;

    readonly Dictionary<string, byte[]> memory = new(StringComparer.OrdinalIgnoreCase);
    readonly object gate = new();

    public string? FileFor(string nwdPath) => folder == null ? null : ReviewStore.PathFor(folder, nwdPath, ".xml.json");

    public LoadedXmlList Load(string nwdPath)
    {
        byte[]? bytes;
        lock (gate)
        {
            var f = FileFor(nwdPath);
            if (f == null) bytes = memory.GetValueOrDefault(nwdPath);
            else
            {
                try { bytes = File.Exists(f) ? File.ReadAllBytes(f) : null; }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException) { bytes = null; }
            }
        }
        if (bytes == null) return new LoadedXmlList();
        try { return JsonSerializer.Deserialize<LoadedXmlList>(bytes, Api.ViewerApi.JsonOptions) ?? new LoadedXmlList(); }
        catch (JsonException) { return new LoadedXmlList(); }
    }

    public void Save(string nwdPath, LoadedXmlList list)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(list, Api.ViewerApi.JsonOptions);
        lock (gate)
        {
            var f = FileFor(nwdPath);
            if (f == null) { memory[nwdPath] = bytes; return; }
            Directory.CreateDirectory(Path.GetDirectoryName(f)!);
            string tmp = f + ".tmp";
            File.WriteAllBytes(tmp, bytes);
            File.Move(tmp, f, overwrite: true);
        }
    }

    /// <summary>
    /// Adds a file to this NWD's list. One of the same name already there is replaced (a colleague's updated
    /// comments); <paramref name="replaced"/> says so. The XML must have been read successfully before.
    /// </summary>
    public LoadedXmlFile Add(string nwdPath, string name, string xml, out bool replaced)
    {
        lock (gate)
        {
            var list = Load(nwdPath);
            var same = list.Files.FindIndex(f => string.Equals(f.Name, name, StringComparison.OrdinalIgnoreCase));
            replaced = same >= 0;
            var file = new LoadedXmlFile { No = replaced ? list.Files[same].No : list.Next++, Name = name, Added = DateTime.Now, Xml = xml };
            if (replaced) list.Files[same] = file; else list.Files.Add(file);
            Save(nwdPath, list);
            return file;
        }
    }

    /// <summary>Takes a file out of this NWD's list; false when it was not there.</summary>
    public bool Remove(string nwdPath, int no)
    {
        lock (gate)
        {
            var list = Load(nwdPath);
            if (list.Files.RemoveAll(f => f.No == no) == 0) return false;
            Save(nwdPath, list);
            return true;
        }
    }
}
