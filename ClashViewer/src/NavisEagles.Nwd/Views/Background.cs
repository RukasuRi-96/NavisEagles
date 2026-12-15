namespace NavisEagles.Nwd.Views;

/// <summary>
/// The background Navisworks draws behind the model (section <c>LcOpBackgroundElement</c>): a plain colour, a
/// gradient from top to bottom, or a horizon (sky above, ground below).
/// </summary>
/// <param name="Mode">"plain", "graduated" or "horizon".</param>
/// <param name="Colors">RGB colours from the top of the view down: 1 for plain, 2 for graduated, 4 for horizon
/// (sky, sky at the horizon, ground at the horizon, ground).</param>
public sealed record Background(string Mode, int[] Colors)
{
    /// <summary>
    /// Layout: a <c>u32</c> mode (0 plain, 1 graduated, 2 horizon) and a <c>u32</c>, then RGB colours as <c>f64</c>
    /// triples: the plain colour, the two graduated colours, the four horizon colours. Null when it doesn't fit.
    /// </summary>
    public static Background? Read(byte[] b)
    {
        if (b.Length < 8 + 7 * 24) return null;
        uint mode = BitConverter.ToUInt32(b, 0);
        int Rgb(int k)
        {
            int c = 0;
            for (int j = 0; j < 3; j++)
            {
                double v = BitConverter.ToDouble(b, 8 + 24 * k + 8 * j);
                if (!double.IsFinite(v)) v = 0;
                c = (c << 8) | (int)Math.Round(Math.Clamp(v, 0, 1) * 255);
            }
            return c;
        }
        return mode switch
        {
            0 => new Background("plain", [Rgb(0)]),
            1 => new Background("graduated", [Rgb(1), Rgb(2)]),
            2 => new Background("horizon", [Rgb(3), Rgb(4), Rgb(5), Rgb(6)]),
            _ => null,
        };
    }
}
