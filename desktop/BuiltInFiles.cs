using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Text;

namespace TelemetrySim
{
    /// <summary>
    /// The files of the app inside the program, as `desktop/package.ts` writes them. A file is
    /// unpacked in memory each time it is asked for.
    /// </summary>
    internal sealed class BuiltInFiles
    {
        internal sealed class Entry
        {
            public string ContentType;
            public int Offset;
            public int StoredLength;
            public int Length;
        }

        private readonly byte[] package;
        private readonly Dictionary<string, Entry> entries =
            new Dictionary<string, Entry>(StringComparer.Ordinal);

        public BuiltInFiles(byte[] package)
        {
            this.package = package;
            using (var reader = new BinaryReader(new MemoryStream(package, false), Encoding.UTF8))
            {
                if (Encoding.ASCII.GetString(reader.ReadBytes(8)) != "TSIMPAK1")
                {
                    throw new InvalidDataException("The files of the app are damaged. Copy the program again.");
                }
                int count = reader.ReadInt32();
                int dataStart = reader.ReadInt32();
                for (int i = 0; i < count; i++)
                {
                    string name = ReadText(reader);
                    var entry = new Entry { ContentType = ReadText(reader) };
                    entry.Offset = dataStart + reader.ReadInt32();
                    entry.StoredLength = reader.ReadInt32();
                    entry.Length = reader.ReadInt32();
                    entries.Add(name, entry);
                }
            }
        }

        /// <summary>Null when there is no such file.</summary>
        public Entry Find(string name)
        {
            Entry entry;
            return name != null && entries.TryGetValue(name, out entry) ? entry : null;
        }

        public MemoryStream Open(Entry entry)
        {
            var content = new MemoryStream(entry.Length);
            using (var stored = new MemoryStream(package, entry.Offset, entry.StoredLength, false))
            using (var gzip = new GZipStream(stored, CompressionMode.Decompress))
            {
                gzip.CopyTo(content);
            }
            content.Position = 0;
            return content;
        }

        private static string ReadText(BinaryReader reader)
        {
            return Encoding.UTF8.GetString(reader.ReadBytes(reader.ReadUInt16()));
        }
    }
}
