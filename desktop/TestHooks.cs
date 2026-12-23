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
        public static readonly string DataFolder = Read("DATA");
        public static readonly string BrowserFolder = Read("BROWSER");
        public static readonly string BrowserArguments = Read("ARGS");
        public static readonly string SaveFolder = Read("SAVE");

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
