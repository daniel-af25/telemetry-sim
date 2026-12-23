using System;
using System.IO;
using System.Text;

namespace TelemetrySim
{
    /// <summary>Runs the parts of the Windows program that need no window, for host.test.ts.</summary>
    internal static class HostProbe
    {
        private static int Main(string[] args)
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            if (args[0] == "loader")
            {
                Console.WriteLine(LoaderFile.Prepare(args[1], File.ReadAllBytes(args[2])));
                // Holds the file until the test closes the input
                Console.In.ReadToEnd();
                return 0;
            }
            if (args[0] == "nearby")
            {
                Console.WriteLine(NearbyFiles.FindUnwanted(args[1]) ?? "nothing");
                return 0;
            }
            var files = new BuiltInFiles(File.ReadAllBytes(args[0]));
            string address;
            while ((address = Console.In.ReadLine()) != null)
            {
                BuiltInFiles.Entry entry = files.Find(Addresses.FileName(address));
                string content = entry == null
                    ? "404"
                    : entry.ContentType + " " + new StreamReader(files.Open(entry)).ReadToEnd();
                Console.WriteLine(Addresses.IsOwn(address) + "|" + content + "|" + Addresses.External(address));
            }
            return 0;
        }
    }
}
