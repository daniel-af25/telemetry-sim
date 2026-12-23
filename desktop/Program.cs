using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace TelemetrySim
{
    internal static class Program
    {
#if PERSONAL
        public const string Title = "telemetry-sim (personal, do not share)";
        private const string DataName = "telemetry-sim-personal";
#else
        public const string Title = "telemetry-sim";
        private const string DataName = "telemetry-sim";
#endif

        private static readonly Dictionary<string, Assembly> Libraries = new Dictionary<string, Assembly>();

        /// <summary>Of this version: saved trips, window size and the loader.</summary>
        public static string DataFolder { get; private set; }

        [STAThread]
        private static int Main()
        {
            AppDomain.CurrentDomain.AssemblyResolve += LoadLibrary;
            // These would let another program change the browser part, for example open a debugging port
            foreach (DictionaryEntry variable in Environment.GetEnvironmentVariables())
            {
                var name = (string)variable.Key;
                if (name.StartsWith("WEBVIEW2_", StringComparison.OrdinalIgnoreCase))
                {
                    Environment.SetEnvironmentVariable(name, null);
                }
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            try
            {
                string unwanted = NearbyFiles.FindUnwanted(Assembly.GetExecutingAssembly().Location);
                if (unwanted != null)
                {
                    Messages.Error("telemetry-sim did not start, because \"" + unwanted + "\" is in the same folder and "
                        + "could change the program.\n\nMove telemetry-sim to a folder of its own and start it there.");
                    return 3;
                }
                return Run();
            }
            catch (Exception error)
            {
                Messages.Error("telemetry-sim had to stop.\n\n" + error.Message);
                return 1;
            }
        }

        // Apart from Main, because it needs the libraries that LoadLibrary finds
        [MethodImpl(MethodImplOptions.NoInlining)]
        private static int Run()
        {
            string localAppData = Environment.GetFolderPath(
                Environment.SpecialFolder.LocalApplicationData, Environment.SpecialFolderOption.Create);
            DataFolder = Path.Combine(localAppData, DataName);
            string browserFolder = null;
#if TEST_BUILD
            DataFolder = TestHooks.DataFolder;
            browserFolder = TestHooks.BrowserFolder;
#endif
            string loaderFolder = LoaderFile.Prepare(
                Path.Combine(DataFolder, "loader"), ReadResource(LoaderFile.FileName));
            CoreWebView2Environment.SetLoaderDllFolderPath(loaderFolder);

            try
            {
                CoreWebView2Environment.GetAvailableBrowserVersionString(browserFolder);
            }
            catch (WebView2RuntimeNotFoundException)
            {
                Messages.MissingWebView2();
                return 2;
            }
            using (var window = new MainWindow(new BuiltInFiles(ReadResource("app.pak")), browserFolder))
            {
                Application.Run(window);
                return window.ExitCode;
            }
        }

        public static Stream OpenResource(string name)
        {
            return Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
        }

        private static byte[] ReadResource(string name)
        {
            using (Stream resource = OpenResource(name))
            using (var content = new MemoryStream((int)resource.Length))
            {
                resource.CopyTo(content);
                return content.ToArray();
            }
        }

        /// <summary>The libraries of WebView2 for .NET are inside the program as well.</summary>
        private static Assembly LoadLibrary(object sender, ResolveEventArgs args)
        {
            string name = new AssemblyName(args.Name).Name;
            if (!name.StartsWith("Microsoft.Web.WebView2.", StringComparison.Ordinal)) return null;
            lock (Libraries)
            {
                Assembly library;
                if (Libraries.TryGetValue(name, out library)) return library;
                using (Stream resource = OpenResource(name + ".dll"))
                {
                    if (resource == null) return null;
                }
                library = Assembly.Load(ReadResource(name + ".dll"));
                Libraries.Add(name, library);
                return library;
            }
        }
    }
}
