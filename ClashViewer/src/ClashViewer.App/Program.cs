using System.Diagnostics;
using NavisEagles.Nwd.Update;

namespace NavisEagles.ClashViewer;

static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        if (args.Length > 0 && args[0] == "--apply-update")
        {
            ApplyUpdate(args);
            return;
        }
        string? file = args.FirstOrDefault(a => !a.StartsWith("--") && File.Exists(a));
        // --selftest <folder>: open the window, wait for the page, save a screenshot and a report, then exit
        int st = Array.IndexOf(args, "--selftest");
        string? selfTest = st >= 0 && st + 1 < args.Length ? Path.GetFullPath(args[st + 1]) : null;
        Application.Run(new MainForm(file is null ? null : Path.GetFullPath(file), selfTest) { JustUpdated = args.Contains("--updated") });
    }

    /// <summary>
    /// Runs from the downloaded new version: ClashViewer.exe --apply-update &lt;program folder&gt; --wait-pid &lt;id&gt; [--reopen &lt;file&gt;].
    /// Waits for the old window to close, copies the new files over the old ones (putting them back if
    /// that fails), then starts the updated program.
    /// </summary>
    static void ApplyUpdate(string[] args)
    {
        string? Arg(string name)
        {
            int i = Array.IndexOf(args, name);
            return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
        }
        string target = args.Length > 1 ? args[1] : "";
        string? reopen = Arg("--reopen");
        if (!Directory.Exists(target) || !File.Exists(Path.Combine(target, "ClashViewer.exe"))) return;
        if (int.TryParse(Arg("--wait-pid"), out int pid))
        {
            try { using var p = Process.GetProcessById(pid); p.WaitForExit(60_000); }
            catch (ArgumentException) { }   // already closed
        }
        Exception? failure = null;
        for (int attempt = 0; attempt < 20; attempt++)
        {
            try { Installer.Install(AppContext.BaseDirectory, target); failure = null; break; }
            catch (IOException e) { failure = e; Thread.Sleep(500); }      // a file may still be in use for a moment
            catch (UnauthorizedAccessException e) { failure = e; break; }
        }
        if (failure != null)
        {
            MessageBox.Show($"Eagles Clash Viewer could not be updated, so the version you had is kept.\n\n{failure.Message}",
                "Eagles Clash Viewer update", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        var start = new ProcessStartInfo(Path.Combine(target, "ClashViewer.exe")) { UseShellExecute = false, WorkingDirectory = target };
        if (failure == null) start.ArgumentList.Add("--updated");
        if (reopen != null && File.Exists(reopen)) start.ArgumentList.Add(reopen);
        Process.Start(start);
    }
}
