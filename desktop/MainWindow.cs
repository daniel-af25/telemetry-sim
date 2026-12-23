using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace TelemetrySim
{
    /// <summary>The window: one page, the app, answered from the files inside the program.</summary>
    internal sealed class MainWindow : Form
    {
        private const int WM_DPICHANGED = 0x02E0;
        private static readonly Color Background = Color.FromArgb(0x07, 0x0c, 0x18);

        // The page may only run its own scripts. Pictures and data also come from the online maps
        private const string ContentPolicy =
            "default-src 'self'; script-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; "
            + "img-src 'self' data: blob: https:; connect-src 'self' data: blob: https:; object-src 'none'; "
            + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

        private readonly BuiltInFiles files;
        private readonly string browserFolder;
        private readonly WebView2 view;
        private FormWindowState stateBeforeFullScreen;
        private bool isFullScreen;

        public int ExitCode { get; private set; }

        public MainWindow(BuiltInFiles files, string browserFolder)
        {
            this.files = files;
            this.browserFolder = browserFolder;
            Text = Program.Title;
            BackColor = Background;
            AutoScaleMode = AutoScaleMode.None;
            using (Stream icon = Program.OpenResource("app.ico")) Icon = new Icon(icon);

            view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Background };
            view.KeyDown += OnViewKeyDown;
            Controls.Add(view);
            ActiveControl = view;
            PlaceWindow();
        }

#if TEST_BUILD
        protected override bool ShowWithoutActivation { get { return TestHooks.Bounds.HasValue; } }
#endif

        protected override async void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            string failure = null;
            try
            {
                string arguments = null;
#if TEST_BUILD
                arguments = TestHooks.BrowserArguments;
#endif
                var options = new CoreWebView2EnvironmentOptions(arguments, "en-US")
                {
                    // Reports of a crash would contain parts of the open trip. They stay on this computer
                    IsCustomCrashReportingEnabled = true,
                };
                CoreWebView2Environment environment = await CoreWebView2Environment.CreateAsync(
                    browserFolder, Path.Combine(Program.DataFolder, "WebView2"), options);
                await view.EnsureCoreWebView2Async(environment);
                if (IsDisposed) return;
                Protect(view.CoreWebView2);
                view.CoreWebView2.Navigate(Addresses.Origin + "/");
            }
            catch (Exception error)
            {
                if (IsDisposed) return;
                failure = error.Message;
            }
            if (failure != null)
            {
                Stop("telemetry-sim could not start.\n\n" + failure + "\n\nClose other windows of telemetry-sim "
                    + "and try again. If that does not help, update Microsoft Edge WebView2:\n"
                    + Addresses.WebView2Page);
            }
        }

        private void Stop(string message)
        {
            ExitCode = 1;
            Messages.Error(message);
            Close();
        }

        // -----------------------------------------------------------------------------------------
        // What the page may do
        // -----------------------------------------------------------------------------------------

        private void Protect(CoreWebView2 web)
        {
            web.Settings.AreDevToolsEnabled = false;
            web.Settings.AreHostObjectsAllowed = false;
            web.Settings.IsWebMessageEnabled = false;
            web.Settings.IsGeneralAutofillEnabled = false;
            web.Settings.IsPasswordAutosaveEnabled = false;
            web.Settings.IsStatusBarEnabled = false;
            web.Settings.IsBuiltInErrorPageEnabled = false;

            web.AddWebResourceRequestedFilter(
                Addresses.Origin + "/*",
                CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
            web.WebResourceRequested += OnResourceRequested;
            web.NavigationStarting += OnNavigationStarting;
            web.FrameNavigationStarting += OnFrameNavigationStarting;
            web.NewWindowRequested += OnNewWindowRequested;
            web.LaunchingExternalUriScheme += (sender, e) => e.Cancel = true;
            web.PermissionRequested += (sender, e) =>
            {
                // A video that ends by itself after another file was saved. Each one still asks for its place
                bool isNeeded = e.PermissionKind == CoreWebView2PermissionKind.MultipleAutomaticDownloads
                    && Addresses.IsOwn(e.Uri);
                e.State = isNeeded ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
                e.Handled = true;
            };
            web.DownloadStarting += OnDownloadStarting;
#if TEST_BUILD
            web.Profile.DefaultDownloadFolderPath = TestHooks.DownloadFolder;
#endif
            web.ProcessFailed += OnProcessFailed;
        }

        private void OnResourceRequested(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            CoreWebView2Environment environment = view.CoreWebView2.Environment;
            BuiltInFiles.Entry entry = files.Find(Addresses.FileName(e.Request.Uri));
            if (entry == null)
            {
                e.Response = environment.CreateWebResourceResponse(null, 404, "Not Found", "Cache-Control: no-store");
                return;
            }
            e.Response = environment.CreateWebResourceResponse(
                files.Open(entry), 200, "OK",
                "Content-Type: " + entry.ContentType
                + "\r\nCache-Control: no-store"
                + "\r\nX-Content-Type-Options: nosniff"
                + "\r\nContent-Security-Policy: " + ContentPolicy);
        }

        private void OnNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            if (Addresses.IsOwn(e.Uri)) return;
            e.Cancel = true;
            if (e.IsUserInitiated) Messages.OpenInBrowser(e.Uri);
        }

        /// <summary>The only frame is the preview of the report, which has no address.</summary>
        private void OnFrameNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            if (e.Uri == "about:srcdoc" || e.Uri == "about:blank") return;
            e.Cancel = true;
            if (e.IsUserInitiated) Messages.OpenInBrowser(e.Uri);
        }

        private void OnNewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            e.Handled = true;
            if (e.IsUserInitiated) Messages.OpenInBrowser(e.Uri);
        }

        private void OnProcessFailed(object sender, CoreWebView2ProcessFailedEventArgs e)
        {
            // Not inside the event, because a message box would block the browser part
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited)
            {
                BeginInvoke(new Action(() => Stop("The browser part of telemetry-sim stopped. Start the program again.")));
            }
            else if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)
            {
                BeginInvoke(new Action(() =>
                {
                    Messages.Error("The page stopped and is loaded again. Open your trip once more.");
                    view.CoreWebView2.Navigate(Addresses.Origin + "/");
                }));
            }
        }

        // -----------------------------------------------------------------------------------------
        // Saving a video or a report
        // -----------------------------------------------------------------------------------------

        private void OnDownloadStarting(object sender, CoreWebView2DownloadStartingEventArgs e)
        {
            e.Handled = true;
            CoreWebView2Deferral deferral = e.GetDeferral();
            BeginInvoke(new Action(() =>
            {
                using (deferral)
                {
                    string file = AskWhereToSave(Path.GetFileName(e.ResultFilePath));
                    if (file == null)
                    {
                        e.Cancel = true;
                        return;
                    }
                    e.ResultFilePath = file;
                    CoreWebView2DownloadOperation download = e.DownloadOperation;
                    download.StateChanged += (operation, args) => OnDownloadChanged(download, file);
                }
            }));
        }

        private string AskWhereToSave(string name)
        {
#if TEST_BUILD
            if (!TestHooks.ShowsSaveDialog)
            {
                // As long as a person may take, and longer than the page keeps the address of the file
                System.Threading.Thread.Sleep(6000);
                return Path.Combine(TestHooks.DownloadFolder, name);
            }
#endif
            string extension = Path.GetExtension(name).TrimStart('.');
            using (var dialog = new SaveFileDialog())
            {
                dialog.FileName = name;
                dialog.DefaultExt = extension;
                dialog.Filter = (extension.Length == 0 ? "" : extension.ToUpperInvariant() + " file|*." + extension + "|")
                    + "All files|*.*";
#if TEST_BUILD
                dialog.InitialDirectory = TestHooks.DownloadFolder;
                dialog.FileOk += (sender, e) =>
                {
                    if (TestHooks.IsInDownloadFolder(dialog.FileName)) return;
                    TestHooks.Log("refused to save outside of the test folder");
                    e.Cancel = true;
                };
#endif
                return dialog.ShowDialog(this) == DialogResult.OK ? dialog.FileName : null;
            }
        }

        private void OnDownloadChanged(CoreWebView2DownloadOperation download, string file)
        {
            if (download.State != CoreWebView2DownloadState.Interrupted) return;
            string reason = download.InterruptReason.ToString();
            BeginInvoke(new Action(() => Messages.Error("The file could not be saved (" + reason + "):\n" + file)));
        }

        // -----------------------------------------------------------------------------------------
        // Size, full screen and sharpness
        // -----------------------------------------------------------------------------------------

        private static string WindowFile
        {
            get { return Path.Combine(Program.DataFolder, "window.txt"); }
        }

        private void PlaceWindow()
        {
            StartPosition = FormStartPosition.Manual;
            Rectangle screen = Screen.PrimaryScreen.WorkingArea;
            float scale;
            using (Graphics graphics = Graphics.FromHwnd(IntPtr.Zero)) scale = graphics.DpiX / 96f;
            MinimumSize = new Size((int)(480 * scale), (int)(360 * scale));

            int width = Math.Min((int)(1360 * scale), screen.Width);
            int height = Math.Min((int)(850 * scale), screen.Height);
            Bounds = new Rectangle(
                screen.X + (screen.Width - width) / 2, screen.Y + (screen.Height - height) / 2, width, height);

            int[] saved = ReadWindowFile();
            if (saved != null)
            {
                var bounds = new Rectangle(saved[0], saved[1], saved[2], saved[3]);
                // The title bar has to be on a screen that is still connected
                var titleBar = new Rectangle(bounds.X, bounds.Y, bounds.Width, (int)(30 * scale));
                if (Screen.AllScreens.Any(s => Rectangle.Intersect(s.WorkingArea, titleBar).Width >= 100 * scale
                    && s.WorkingArea.Contains(s.WorkingArea.X, titleBar.Y)))
                {
                    Bounds = bounds;
                }
                if (saved[4] == 1) WindowState = FormWindowState.Maximized;
            }
#if TEST_BUILD
            if (TestHooks.Bounds.HasValue)
            {
                WindowState = FormWindowState.Normal;
                Bounds = TestHooks.Bounds.Value;
            }
#endif
        }

        private static int[] ReadWindowFile()
        {
            try
            {
                int[] values = File.ReadAllText(WindowFile).Split(' ').Select(int.Parse).ToArray();
                return values.Length == 5 && values[2] > 0 && values[3] > 0 ? values : null;
            }
            catch (Exception)
            {
                return null; // The first start, or a file that cannot be used
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (isFullScreen) SetFullScreen(false);
            Rectangle bounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            try
            {
                File.WriteAllText(WindowFile, string.Join(" ", new[]
                {
                    bounds.X, bounds.Y, bounds.Width, bounds.Height, WindowState == FormWindowState.Maximized ? 1 : 0,
                }));
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            base.OnFormClosing(e);
        }

        private void OnViewKeyDown(object sender, KeyEventArgs e)
        {
            if (e.KeyData != Keys.F11) return;
            e.Handled = true;
#if TEST_BUILD
            // Automatic checks must not cover the screen
            TestHooks.Log("full screen: " + !isFullScreen);
#else
            SetFullScreen(!isFullScreen);
#endif
        }

        private void SetFullScreen(bool on)
        {
            if (on == isFullScreen) return;
            isFullScreen = on;
            if (on)
            {
                stateBeforeFullScreen = WindowState;
                // A window that is already maximized would keep the taskbar in front
                WindowState = FormWindowState.Normal;
                FormBorderStyle = FormBorderStyle.None;
                WindowState = FormWindowState.Maximized;
            }
            else
            {
                WindowState = FormWindowState.Normal;
                FormBorderStyle = FormBorderStyle.Sizable;
                WindowState = stateBeforeFullScreen;
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct NativeRectangle
        {
            public int Left, Top, Right, Bottom;
        }

        protected override void WndProc(ref Message m)
        {
            base.WndProc(ref m);
            // On a screen with another scaling, Windows proposes the matching size. The page scales itself
            if (m.Msg == WM_DPICHANGED && WindowState == FormWindowState.Normal)
            {
                var proposed = (NativeRectangle)Marshal.PtrToStructure(m.LParam, typeof(NativeRectangle));
                Bounds = Rectangle.FromLTRB(proposed.Left, proposed.Top, proposed.Right, proposed.Bottom);
            }
        }
    }
}
