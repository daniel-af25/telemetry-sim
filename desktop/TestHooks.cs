#if TEST_BUILD
using System;
using System.Drawing;
using System.IO;
using System.Linq;

namespace TelemetrySim
{
    /// <summary>
    /// Only in the build made with `--test`, for automatic checks: another data folder, a debugging port, a
    /// window off the screen, and a log instead of messages, file dialogs and the normal browser.
    /// `desktop/check.ts` refuses a finished program that contains them.
    /// </summary>
    internal static class TestHooks
    {
        // Never the data or the documents of the user, also when nothing is set
        public static readonly string DataFolder =
            Read("DATA") ?? Path.Combine(Path.GetTempPath(), "telemetry-sim-test");
        public static readonly bool ShowsSaveDialog = Read("SAVE") == "dialog";
        public static readonly string BrowserFolder = Read("BROWSER");
        public static readonly string BrowserArguments = Read("ARGS");

        public static Rectangle? Bounds
        {
            get
            {
                string text = Read("BOUNDS");
                if (text == null) return null;
                int[] n = text.Split(',').Select(int.Parse).ToArray();
                return new Rectangle(n[0], n[1], n[2], n[3]);
            }
        }

        /// <summary>The only folder where a test build saves files.</summary>
        public static string DownloadFolder
        {
            get { return Directory.CreateDirectory(Path.Combine(DataFolder, "downloads")).FullName; }
        }

        public static bool IsInDownloadFolder(string file)
        {
            return file.StartsWith(DownloadFolder + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
        }

        public static void Log(string line)
        {
            string file = Read("LOG");
            if (file != null) File.AppendAllText(file, line.Replace("\n", " ") + Environment.NewLine);
        }

        private static string Read(string name)
        {
            string value = Environment.GetEnvironmentVariable("TELEMETRY_SIM_TEST_" + name);
            return string.IsNullOrEmpty(value) ? null : value;
        }
    }
}
#endif
