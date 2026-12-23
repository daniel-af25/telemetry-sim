using System;
using System.Diagnostics;
using System.Windows.Forms;

namespace TelemetrySim
{
    internal static class Messages
    {
        public static void Error(string text)
        {
#if TEST_BUILD
            TestHooks.Log("message: " + text);
#else
            MessageBox.Show(text, Program.Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
#endif
        }

        public static void MissingWebView2()
        {
            string text =
                "telemetry-sim needs Microsoft Edge WebView2, a free part of Windows that is missing on "
                + "this computer.\n\nInstall the \"Evergreen Bootstrapper\" from Microsoft's page and start "
                + "telemetry-sim again:\n" + Addresses.WebView2Page + "\n\nOpen this page now?";
#if TEST_BUILD
            TestHooks.Log("message: " + text);
#else
            var answer = MessageBox.Show(text, Program.Title, MessageBoxButtons.YesNo, MessageBoxIcon.Warning);
            if (answer == DialogResult.Yes) OpenInBrowser(Addresses.WebView2Page);
#endif
        }

        /// <summary>Opens a link in the normal browser. Anything but a foreign https address is ignored.</summary>
        public static void OpenInBrowser(string address)
        {
            string external = Addresses.External(address);
#if TEST_BUILD
            TestHooks.Log("external: " + (external ?? "refused " + address));
#else
            if (external == null) return;
            try
            {
                using (Process.Start(new ProcessStartInfo(external) { UseShellExecute = true })) { }
            }
            catch (Exception error)
            {
                Error("The link could not be opened:\n" + external + "\n\n" + error.Message);
            }
#endif
        }
    }
}
