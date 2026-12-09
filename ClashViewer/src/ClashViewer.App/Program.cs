namespace NavisEagles.ClashViewer;

static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        string? file = args.FirstOrDefault(a => !a.StartsWith("--") && File.Exists(a));
        // --selftest <folder>: open the window, wait for the page, save a screenshot and a report, then exit
        int st = Array.IndexOf(args, "--selftest");
        string? selfTest = st >= 0 && st + 1 < args.Length ? Path.GetFullPath(args[st + 1]) : null;
        Application.Run(new MainForm(file is null ? null : Path.GetFullPath(file), selfTest));
    }
}
