using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("AURELIA — Hi-Fi Music & Media Center")]
[assembly: AssemblyDescription("Hi-Fi Audio, Video, Cloud & Vintage Player Desktop App")]
[assembly: AssemblyProduct("AURELIA")]
[assembly: AssemblyVersion("3.0.9.0")]
[assembly: AssemblyFileVersion("3.0.9.0")]

namespace AureliaLauncher
{
    static class Program
    {
        private const int DefaultPort = 5179;
        private const string ExpectedVersion = "3.0.9";
        private static Process _backendProc;
        private static NotifyIcon _trayIcon;
        private static string _appRoot;
        private static string _serverUrl;
        private static IntPtr _hiddenAppHwnd = IntPtr.Zero;
        private static bool _balloonShown = false;
        private static System.Windows.Forms.Timer _minWatchTimer;

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
        [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
        [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hWnd);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
        [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
        [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
        [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

        private const int SW_HIDE = 0;
        private const int SW_SHOW = 5;
        private const int SW_RESTORE = 9;
        private const uint WM_CLOSE = 0x0010;
        private const uint WM_AURELIA_RESTORE = 0x0400 + 43;
        private static Mutex _singleInstanceMutex;

        [STAThread]
        static void Main(string[] args)
        {
            bool createdNew = false;
            _singleInstanceMutex = new Mutex(true, "Local\\AURELIA_HiFi_SingleInstance_Mutex", out createdNew);
            if (!createdNew)
            {
                IntPtr trayHwnd = FindWindow("AureliaRustTrayClass", "AureliaTrayHidden");
                if (trayHwnd != IntPtr.Zero)
                {
                    PostMessage(trayHwnd, WM_AURELIA_RESTORE, IntPtr.Zero, IntPtr.Zero);
                }
                else
                {
                    IntPtr existing = FindAureliaWindow();
                    if (existing != IntPtr.Zero)
                    {
                        ShowWindow(existing, SW_SHOW);
                        ShowWindow(existing, SW_RESTORE);
                        SetForegroundWindow(existing);
                    }
                }
                return;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string exeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            if (File.Exists(Path.Combine(exeDir, "aurelia.py")))
            {
                _appRoot = exeDir;
            }
            else
            {
                DirectoryInfo parent = Directory.GetParent(exeDir);
                _appRoot = (parent != null && File.Exists(Path.Combine(parent.FullName, "aurelia.py")))
                    ? parent.FullName
                    : exeDir;
            }
            _serverUrl = "http://127.0.0.1:" + DefaultPort;

            string runningVer = GetRunningVersion(_serverUrl);
            if (runningVer == ExpectedVersion)
            {
                RestoreOrOpenWindow();
                return;
            }
            if (runningVer != null)
            {
                TryShutdownOldServer(_serverUrl);
                Thread.Sleep(500);
            }

            if (!StartBackend()) return;

            bool ready = false;
            for (int i = 0; i < 60; i++)
            {
                if (GetRunningVersion(_serverUrl) != null)
                {
                    ready = true;
                    break;
                }
                if (_backendProc != null && _backendProc.HasExited) break;
                Thread.Sleep(250);
            }

            if (!ready)
            {
                MessageBox.Show(
                    "Không thể khởi động máy chủ AURELIA trên cổng " + DefaultPort + ".",
                    "AURELIA",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                StopBackend();
                return;
            }

            SetupTrayIcon();
            OpenAppWindow(_serverUrl);
            StartMinimizeWatcher();

            Application.ApplicationExit += (s, e) => Cleanup();
            Application.Run();
            GC.KeepAlive(_singleInstanceMutex);
        }

        static IntPtr FindAureliaWindow()
        {
            IntPtr found = IntPtr.Zero;
            EnumWindows((hWnd, lParam) =>
            {
                int len = GetWindowTextLength(hWnd);
                if (len > 0)
                {
                    StringBuilder sb = new StringBuilder(len + 1);
                    GetWindowText(hWnd, sb, sb.Capacity);
                    string title = sb.ToString();
                    if (title.Contains("AURELIA") && (title.Contains("Hi-Fi") || title.Contains("Media Center")))
                    {
                        found = hWnd;
                        return false;
                    }
                }
                return true;
            }, IntPtr.Zero);
            return found;
        }

        static void RestoreOrOpenWindow()
        {
            IntPtr target = (_hiddenAppHwnd != IntPtr.Zero && IsWindow(_hiddenAppHwnd))
                ? _hiddenAppHwnd
                : FindAureliaWindow();

            if (target != IntPtr.Zero)
            {
                ShowWindow(target, SW_SHOW);
                ShowWindow(target, SW_RESTORE);
                SetForegroundWindow(target);
                _hiddenAppHwnd = IntPtr.Zero;
            }
            else
            {
                OpenAppWindow(_serverUrl);
            }
        }

        static void StartMinimizeWatcher()
        {
            _minWatchTimer = new System.Windows.Forms.Timer { Interval = 300 };
            _minWatchTimer.Tick += (s, e) =>
            {
                try
                {
                    IntPtr hwnd = FindAureliaWindow();
                    if (hwnd != IntPtr.Zero && IsWindowVisible(hwnd) && IsIconic(hwnd))
                    {
                        _hiddenAppHwnd = hwnd;
                        ShowWindow(hwnd, SW_HIDE);
                        if (!_balloonShown && _trayIcon != null)
                        {
                            _balloonShown = true;
                            _trayIcon.ShowBalloonTip(
                                2800,
                                "AURELIA đang chạy dưới khay hệ thống",
                                "Nhấn vào biểu tượng AURELIA ở System Tray để mở lại cửa sổ.",
                                ToolTipIcon.Info
                            );
                        }
                    }
                }
                catch { }
            };
            _minWatchTimer.Start();
        }

        static string FindPythonExe()
        {
            string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] candidates = new string[]
            {
                Path.Combine(localApp, @"Python\bin\python.exe"),
                Path.Combine(localApp, @"Programs\Python\Python314\python.exe"),
                Path.Combine(localApp, @"Programs\Python\Python313\python.exe"),
                Path.Combine(localApp, @"Programs\Python\Python312\python.exe"),
                @"C:\Program Files\Python314\python.exe",
                @"C:\Program Files\Python313\python.exe"
            };
            foreach (string c in candidates)
            {
                if (File.Exists(c)) return c;
            }
            return "python.exe";
        }

        static bool StartBackend()
        {
            string scriptPath = Path.Combine(_appRoot, "aurelia.py");
            if (!File.Exists(scriptPath))
            {
                MessageBox.Show("Không tìm thấy aurelia.py trong:\n" + _appRoot, "AURELIA", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return false;
            }
            try
            {
                _backendProc = Process.Start(new ProcessStartInfo
                {
                    FileName = FindPythonExe(),
                    Arguments = string.Format("\"{0}\" --headless --port {1}", scriptPath, DefaultPort),
                    WorkingDirectory = _appRoot,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                });
                return _backendProc != null;
            }
            catch (Exception ex)
            {
                MessageBox.Show("Lỗi khởi chạy Python backend:\n" + ex.Message, "AURELIA", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return false;
            }
        }

        static void StopBackend()
        {
            try
            {
                if (_backendProc != null && !_backendProc.HasExited)
                {
                    _backendProc.Kill();
                    _backendProc.WaitForExit(2000);
                }
            }
            catch { }
            finally { _backendProc = null; }
        }

        static string GetRunningVersion(string baseUrl)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(baseUrl + "/api/health");
                req.Timeout = 700;
                req.Method = "GET";
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (StreamReader sr = new StreamReader(resp.GetResponseStream()))
                {
                    string json = sr.ReadToEnd();
                    int idx = json.IndexOf("\"version\"");
                    if (idx >= 0)
                    {
                        int q1 = json.IndexOf('"', idx + 9);
                        int q2 = q1 >= 0 ? json.IndexOf('"', q1 + 1) : -1;
                        if (q1 >= 0 && q2 > q1) return json.Substring(q1 + 1, q2 - q1 - 1);
                    }
                    return "unknown";
                }
            }
            catch { return null; }
        }

        static void TryShutdownOldServer(string baseUrl)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(baseUrl + "/api/shutdown");
                req.Timeout = 900;
                req.Method = "POST";
                req.ContentLength = 0;
                using (req.GetResponse()) { }
            }
            catch { }
        }

        static void OpenAppWindow(string url)
        {
            string profileDir = Path.Combine(_appRoot, "data", "app_profile");
            Directory.CreateDirectory(profileDir);
            string[] browsers = new string[]
            {
                @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Google\Chrome\Application\chrome.exe",
                @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
            };
            foreach (string browser in browsers)
            {
                if (File.Exists(browser))
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = browser,
                        Arguments = string.Format("--app={0} --window-size=1380,880 --enable-accelerated-2d-canvas --ignore-gpu-blocklist --user-data-dir=\"{1}\"", url, profileDir),
                        UseShellExecute = false
                    });
                    return;
                }
            }
            Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
        }

        static void SetupTrayIcon()
        {
            Icon appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            ContextMenuStrip menu = new ContextMenuStrip();

            ToolStripMenuItem openItem = new ToolStripMenuItem("Mở / Hiện cửa sổ AURELIA");
            openItem.Font = new Font(openItem.Font, FontStyle.Bold);
            openItem.Click += (s, e) => RestoreOrOpenWindow();

            ToolStripMenuItem folderItem = new ToolStripMenuItem("Mở thư mục cài đặt");
            folderItem.Click += (s, e) => Process.Start("explorer.exe", _appRoot);

            ToolStripMenuItem restartItem = new ToolStripMenuItem("Khởi động lại máy chủ");
            restartItem.Click += (s, e) =>
            {
                StopBackend();
                if (StartBackend())
                {
                    Thread.Sleep(800);
                    RestoreOrOpenWindow();
                }
            };

            ToolStripMenuItem exitItem = new ToolStripMenuItem("Thoát hẳn AURELIA");
            exitItem.Click += (s, e) => Application.Exit();

            menu.Items.Add(openItem);
            menu.Items.Add(folderItem);
            menu.Items.Add(restartItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(exitItem);

            _trayIcon = new NotifyIcon
            {
                Icon = appIcon ?? SystemIcons.Application,
                Text = "AURELIA — Hi-Fi Music & Media Center (Nhấn để mở lại)",
                ContextMenuStrip = menu,
                Visible = true
            };
            _trayIcon.MouseClick += (s, e) =>
            {
                if (e.Button == MouseButtons.Left) RestoreOrOpenWindow();
            };
            _trayIcon.DoubleClick += (s, e) => RestoreOrOpenWindow();
        }

        static void Cleanup()
        {
            if (_minWatchTimer != null)
            {
                _minWatchTimer.Stop();
                _minWatchTimer.Dispose();
                _minWatchTimer = null;
            }
            if (_hiddenAppHwnd != IntPtr.Zero && IsWindow(_hiddenAppHwnd))
            {
                try { PostMessage(_hiddenAppHwnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero); } catch { }
            }
            if (_trayIcon != null)
            {
                _trayIcon.Visible = false;
                _trayIcon.Dispose();
                _trayIcon = null;
            }
            StopBackend();
        }
    }
}
