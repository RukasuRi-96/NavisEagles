namespace NavisEagles.Nwd.Model;

/// <summary>IFC GlobalId helpers.</summary>
public static class IfcGuid
{
    const string Chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";

    /// <summary>
    /// The IFC GlobalId Revit exports for an element, from its UniqueId
    /// ("episode GUID" + "-" + 8 hex digits of the element id): the last 32 bits of the GUID
    /// are XORed with the element id, then the GUID is written in IFC base-64.
    /// </summary>
    public static string? FromRevitUniqueId(string uniqueId)
    {
        if (uniqueId.Length != 45 || uniqueId[36] != '-') return null;
        if (!Guid.TryParse(uniqueId[..36], out _)) return null;
        if (!uint.TryParse(uniqueId[37..], System.Globalization.NumberStyles.HexNumber, null, out uint id)) return null;
        var hex = uniqueId[..36].Replace("-", "");
        uint tail = Convert.ToUInt32(hex[24..], 16) ^ id;
        hex = hex[..24] + tail.ToString("x8");
        return Compress(Convert.FromHexString(hex));
    }

    /// <summary>Encode 16 bytes (in the GUID's text order) as a 22-character IFC GlobalId.</summary>
    public static string Compress(byte[] b)
    {
        var c = new char[22];
        c[0] = Chars[b[0] >> 6 & 3];
        c[1] = Chars[b[0] & 63];
        int k = 2;
        for (int i = 1; i < 16; i += 3)
        {
            int v = b[i] << 16 | b[i + 1] << 8 | b[i + 2];
            c[k++] = Chars[v >> 18 & 63];
            c[k++] = Chars[v >> 12 & 63];
            c[k++] = Chars[v >> 6 & 63];
            c[k++] = Chars[v & 63];
        }
        return new string(c);
    }
}
