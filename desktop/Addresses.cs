using System;

namespace TelemetrySim
{
    /// <summary>
    /// The made-up address of the app, and which addresses may leave it. No server has this address:
    /// names under ".example" are reserved and never registered.
    /// </summary>
    internal static class Addresses
    {
        public const string Host = "telemetry-sim.example";
        public const string Origin = "https://" + Host;
        public const string WebView2Page = "https://developer.microsoft.com/microsoft-edge/webview2/";

        public static bool IsOwn(string address)
        {
            Uri uri;
            return Uri.TryCreate(address, UriKind.Absolute, out uri) && IsOwn(uri);
        }

        private static bool IsOwn(Uri uri)
        {
            return uri.Scheme == Uri.UriSchemeHttps
                && uri.Host == Host
                && uri.IsDefaultPort
                && uri.UserInfo.Length == 0;
        }

        /// <summary>
        /// The name of the built-in file for an address, or null for an address of somebody else. The
        /// name is only looked up in the list of built-in files, so no address reaches the disk.
        /// </summary>
        public static string FileName(string address)
        {
            Uri uri;
            if (!Uri.TryCreate(address, UriKind.Absolute, out uri) || !IsOwn(uri)) return null;
            string path = Uri.UnescapeDataString(uri.AbsolutePath).Substring(1);
            return path.Length == 0 ? "index.html" : path;
        }

        /// <summary>The address to open in the normal browser, or null when it must not be opened.</summary>
        public static string External(string address)
        {
            Uri uri;
            if (!Uri.TryCreate(address, UriKind.Absolute, out uri)) return null;
            if (uri.Scheme != Uri.UriSchemeHttps || uri.UserInfo.Length > 0 || uri.Host == Host) return null;
            return uri.AbsoluteUri;
        }
    }
}
