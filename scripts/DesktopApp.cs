using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Windows.Forms;

// The Desktop executable contains the complete Windows build. Unpack once per release.
internal static class DesktopApp
{
    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            var assembly = Assembly.GetExecutingAssembly();
            var version = assembly.GetName().Version.ToString();
            var cache = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Amartya AI", "releases");
            var release = Path.Combine(cache, version);
            var executable = Path.Combine(release, "Amartya AI.exe");
            if (!File.Exists(executable))
            {
                Directory.CreateDirectory(cache);
                var staging = Directory.CreateDirectory(Path.Combine(cache, Guid.NewGuid().ToString("N"))).FullName;
                try
                {
                    using (var stream = assembly.GetManifestResourceStream("application.zip"))
                    using (var zip = new ZipArchive(stream, ZipArchiveMode.Read))
                        zip.ExtractToDirectory(staging);
                    try { Directory.Move(staging, release); }
                    catch (IOException) { if (!File.Exists(executable)) throw; }
                }
                finally { if (Directory.Exists(staging)) Directory.Delete(staging, true); }
            }
            var start = new ProcessStartInfo(executable, Array.IndexOf(args, "--startup") >= 0 ? "--startup" : "--open-main");
            start.WorkingDirectory = release;
            start.UseShellExecute = false;
            start.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
            using (Process.Start(start)) { }
            return 0;
        }
        catch (Exception ex)
        {
            MessageBox.Show(ex.Message, "Amartya AI could not start", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
