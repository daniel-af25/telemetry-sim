using System;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Threading;

namespace TelemetrySim
{
    /// <summary>
    /// Microsoft's WebView2Loader.dll, the only part that Windows cannot load from memory. Each version
    /// has a folder named after its SHA-256, so versions that run together never share a file.
    /// </summary>
    internal static class LoaderFile
    {
        public const string FileName = "WebView2Loader.dll";
        // Keeps the checked file from being changed or deleted as long as the program runs
        private static FileStream guard;

        /// <summary>Returns the folder with the checked file.</summary>
        public static string Prepare(string parent, byte[] content)
        {
            byte[] expected = Hash(new MemoryStream(content, false));
            string name = BitConverter.ToString(expected).Replace("-", "").ToLowerInvariant();
            string folder = Path.Combine(parent, name);
            string file = Path.Combine(folder, FileName);

            for (int attempt = 0; ; attempt++)
            {
                try
                {
                    if (OpenChecked(file, expected)) break;
                    Write(folder, file, content);
                }
                catch (IOException)
                {
                    // Another copy is writing or checking the same file
                    if (attempt >= 20) throw;
                    Thread.Sleep(50);
                }
                if (attempt >= 20) throw new IOException("Cannot write a correct " + file);
            }
            DeleteOthers(parent, name);
            return folder;
        }

        private static bool OpenChecked(string file, byte[] expected)
        {
            if (!File.Exists(file)) return false;
            // Reading is shared, writing and deleting are not
            var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (Hash(stream).SequenceEqual(expected))
            {
                guard = stream;
                return true;
            }
            stream.Dispose();
            return false;
        }

        private static void Write(string folder, string file, byte[] content)
        {
            Directory.CreateDirectory(folder);
            string draft = Path.Combine(folder, Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                File.WriteAllBytes(draft, content);
                if (File.Exists(file)) File.Replace(draft, file, null);
                else File.Move(draft, file);
            }
            finally
            {
                File.Delete(draft);
            }
        }

        private static void DeleteOthers(string parent, string current)
        {
            foreach (string folder in Directory.GetDirectories(parent))
            {
                if (Path.GetFileName(folder) == current) continue;
                try
                {
                    // Fails while a program of that version runs, and then changes nothing
                    File.Delete(Path.Combine(folder, FileName));
                    Directory.Delete(folder);
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }

        private static byte[] Hash(Stream stream)
        {
            using (var sha = SHA256.Create()) return sha.ComputeHash(stream);
        }
    }
}
