using System;
using System.IO;
using System.Linq;

namespace TelemetrySim
{
    /// <summary>
    /// .NET looks for a library beside the program before it asks for the one inside, so a file with the
    /// name of a library would run as a part of the program. Settings beside it can name other folders.
    /// </summary>
    internal static class NearbyFiles
    {
        /// <summary>The first file or folder that must not be beside the program, or null.</summary>
        public static string FindUnwanted(string program)
        {
            string settings = Path.GetFileName(program) + ".config";
            return Directory.GetFileSystemEntries(Path.GetDirectoryName(program))
                .Select(Path.GetFileName)
                .FirstOrDefault(name => name.StartsWith("Microsoft.Web.WebView2.", StringComparison.OrdinalIgnoreCase)
                    || name.Equals("WebView2Loader.dll", StringComparison.OrdinalIgnoreCase)
                    || name.Equals(settings, StringComparison.OrdinalIgnoreCase));
        }
    }
}
