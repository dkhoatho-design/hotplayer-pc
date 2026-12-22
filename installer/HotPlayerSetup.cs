using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("HotPlayer Setup")]
[assembly: AssemblyProduct("HotPlayer Hi-Fi Music & Media Center")]
[assembly: AssemblyVersion("3.8.0.0")]
[assembly: AssemblyFileVersion("3.8.0.0")]

namespace HotPlayerSetup
{
    static class Program
    {
        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupForm());
        }
    }

    public class SetupForm : Form
    {
        private TextBox txtDir;
        private Button btnBrowse;
        private Button btnInstall;
        private Button btnClose;
        private CheckBox chkDesktop;
        private CheckBox chkStartMenu;
        private CheckBox chkLaunch;
        private ProgressBar progressBar;
        private Label lblStatus;
        private bool installing = false;

        public SetupForm()
        {
            Text = "Cài đặt HotPlayer v3.8.0 — Hi-Fi Music & Media Center";
            Size = new Size(560, 390);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(20, 22, 28);
            ForeColor = Color.FromArgb(238, 240, 245);
            Font = new Font("Segoe UI", 9.5f);

            try
            {
                using (Stream icoStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("HotPlayer.ico"))
                {
                    if (icoStream != null) Icon = new Icon(icoStream);
                }
            }
            catch { }

            Panel header = new Panel
            {
                Dock = DockStyle.Top,
                Height = 82,
                BackColor = Color.FromArgb(28, 31, 39)
            };
            Label lblTitle = new Label
            {
                Text = "HotPlayer v3.8.0",
                Font = new Font("Segoe UI", 17f, FontStyle.Bold),
                ForeColor = Color.FromArgb(226, 183, 110),
                Location = new Point(22, 16),
                AutoSize = true
            };
            Label lblSub = new Label
            {
                Text = "Hi-Fi Music & Media Center · Reel-to-Reel · Vinyl SL-1200MK7 · Cassette · Modern",
                Font = new Font("Segoe UI", 8.8f),
                ForeColor = Color.FromArgb(182, 188, 200),
                Location = new Point(24, 50),
                AutoSize = true
            };
            header.Controls.Add(lblTitle);
            header.Controls.Add(lblSub);
            Controls.Add(header);

            Label lblDir = new Label
            {
                Text = "Chọn thư mục cài đặt HotPlayer:",
                Location = new Point(24, 102),
                AutoSize = true,
                ForeColor = Color.FromArgb(224, 228, 236)
            };
            Controls.Add(lblDir);

            string defaultDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs", "HotPlayer"
            );
            txtDir = new TextBox
            {
                Text = defaultDir,
                Location = new Point(24, 128),
                Size = new Size(406, 28),
                BackColor = Color.FromArgb(32, 36, 46),
                ForeColor = Color.White,
                BorderStyle = BorderStyle.FixedSingle
            };
            Controls.Add(txtDir);

            btnBrowse = new Button
            {
                Text = "Chọn thư mục...",
                Location = new Point(438, 126),
                Size = new Size(94, 29),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(46, 51, 64),
                ForeColor = Color.White
            };
            btnBrowse.FlatAppearance.BorderColor = Color.FromArgb(90, 98, 116);
            btnBrowse.Click += BtnBrowse_Click;
            Controls.Add(btnBrowse);

            chkDesktop = new CheckBox
            {
                Text = "Tạo biểu tượng HotPlayer ngoài màn hình Desktop",
                Checked = true,
                Location = new Point(24, 172),
                AutoSize = true
            };
            chkStartMenu = new CheckBox
            {
                Text = "Tạo shortcut trong Start Menu",
                Checked = true,
                Location = new Point(24, 198),
                AutoSize = true
            };
            chkLaunch = new CheckBox
            {
                Text = "Khởi chạy HotPlayer ngay sau khi cài đặt xong",
                Checked = true,
                Location = new Point(24, 224),
                AutoSize = true
            };
            Controls.Add(chkDesktop);
            Controls.Add(chkStartMenu);
            Controls.Add(chkLaunch);

            Label lblNote = new Label
            {
                Text = "Lưu ý: Khi cài đè để nâng cấp, thư viện nhạc cũ (data\\aurelia.db) sẽ được giữ nguyên.",
                Font = new Font("Segoe UI", 8.2f),
                ForeColor = Color.FromArgb(156, 165, 180),
                Location = new Point(24, 254),
                AutoSize = true
            };
            Controls.Add(lblNote);

            progressBar = new ProgressBar
            {
                Location = new Point(24, 278),
                Size = new Size(508, 16),
                Style = ProgressBarStyle.Continuous
            };
            Controls.Add(progressBar);

            lblStatus = new Label
            {
                Text = "Sẵn sàng cài đặt.",
                Location = new Point(24, 302),
                Size = new Size(310, 24),
                ForeColor = Color.FromArgb(190, 196, 210)
            };
            Controls.Add(lblStatus);

            btnInstall = new Button
            {
                Text = "Cài đặt",
                Location = new Point(342, 304),
                Size = new Size(94, 32),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(226, 183, 110),
                ForeColor = Color.FromArgb(20, 16, 10),
                Font = new Font("Segoe UI", 9.5f, FontStyle.Bold)
            };
            btnInstall.FlatAppearance.BorderSize = 0;
            btnInstall.Click += BtnInstall_Click;
            Controls.Add(btnInstall);

            btnClose = new Button
            {
                Text = "Thoát",
                Location = new Point(442, 304),
                Size = new Size(90, 32),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(46, 51, 64),
                ForeColor = Color.White
            };
            btnClose.FlatAppearance.BorderColor = Color.FromArgb(90, 98, 116);
            btnClose.Click += (s, e) => { if (!installing) Close(); };
            Controls.Add(btnClose);
        }

        private void BtnBrowse_Click(object sender, EventArgs e)
        {
            using (FolderBrowserDialog fbd = new FolderBrowserDialog())
            {
                fbd.Description = "Chọn thư mục cài đặt HotPlayer";
                if (Directory.Exists(txtDir.Text)) fbd.SelectedPath = txtDir.Text;
                if (fbd.ShowDialog(this) == DialogResult.OK)
                {
                    string picked = fbd.SelectedPath;
                    if (!picked.EndsWith("HotPlayer", StringComparison.OrdinalIgnoreCase))
                    {
                        picked = Path.Combine(picked, "HotPlayer");
                    }
                    txtDir.Text = picked;
                }
            }
        }

        private void SetStatus(string msg, int pct)
        {
            if (InvokeRequired)
            {
                BeginInvoke((Action)(() => SetStatus(msg, pct)));
                return;
            }
            lblStatus.Text = msg;
            progressBar.Value = Math.Max(0, Math.Min(100, pct));
        }

        private void BtnInstall_Click(object sender, EventArgs e)
        {
            if (installing) return;
            string targetDir = (txtDir.Text ?? "").Trim();
            if (string.IsNullOrEmpty(targetDir))
            {
                MessageBox.Show(this, "Vui lòng chọn thư mục cài đặt hợp lệ.", "HotPlayer Setup", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            installing = true;
            btnInstall.Enabled = false;
            btnBrowse.Enabled = false;
            txtDir.Enabled = false;
            bool mkDesktop = chkDesktop.Checked;
            bool mkStart = chkStartMenu.Checked;
            bool launchAfter = chkLaunch.Checked;

            ThreadPool.QueueUserWorkItem(_ =>
            {
                try
                {
                    SetStatus("Đang tạo thư mục cài đặt...", 15);
                    Directory.CreateDirectory(targetDir);
                    Directory.CreateDirectory(Path.Combine(targetDir, "data"));

                    string exePath = Path.Combine(targetDir, "HotPlayer.exe");
                    string icoPath = Path.Combine(targetDir, "HotPlayer.ico");

                    SetStatus("Đang dừng phiên bản HotPlayer cũ (nếu có)...", 28);
                    try
                    {
                        foreach (var proc in Process.GetProcessesByName("HotPlayer"))
                        {
                            try { proc.Kill(); proc.WaitForExit(2000); } catch { }
                        }
                    }
                    catch { }

                    SetStatus("Đang giải nén HotPlayer.exe...", 52);
                    ExtractResource("HotPlayer.exe", exePath);
                    ExtractResource("HotPlayer.ico", icoPath);

                    SetStatus("Đang tạo trình gỡ cài đặt...", 70);
                    string uninstBat = Path.Combine(targetDir, "Uninstall-HotPlayer.bat");
                    File.WriteAllText(uninstBat,
                        "@echo off\r\n" +
                        "taskkill /F /IM HotPlayer.exe >nul 2>&1\r\n" +
                        "del /Q \"%USERPROFILE%\\Desktop\\HotPlayer.lnk\" >nul 2>&1\r\n" +
                        "del /Q \"%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\HotPlayer.lnk\" >nul 2>&1\r\n" +
                        "reg delete \"HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\HotPlayer\" /f >nul 2>&1\r\n" +
                        "echo Da go cai dat HotPlayer. Thu muc data\\aurelia.db duoc giu an toan tai: " + targetDir + "\r\n" +
                        "pause\r\n"
                    );

                    try
                    {
                        using (RegistryKey key = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\HotPlayer"))
                        {
                            if (key != null)
                            {
                                key.SetValue("DisplayName", "HotPlayer — Hi-Fi Music & Media Center");
                                key.SetValue("DisplayVersion", "3.4.7");
                                key.SetValue("Publisher", "HotPlayer");
                                key.SetValue("InstallLocation", targetDir);
                                key.SetValue("DisplayIcon", exePath);
                                key.SetValue("UninstallString", "\"" + uninstBat + "\"");
                                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                            }
                        }
                    }
                    catch { }

                    SetStatus("Đang tạo shortcut...", 86);
                    if (mkDesktop)
                    {
                        string desk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "HotPlayer.lnk");
                        CreateShortcut(desk, exePath, targetDir, icoPath);
                    }
                    if (mkStart)
                    {
                        string sm = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "HotPlayer.lnk");
                        CreateShortcut(sm, exePath, targetDir, icoPath);
                    }

                    SetStatus("Cài đặt hoàn tất!", 100);
                    BeginInvoke((Action)(() =>
                    {
                        installing = false;
                        btnClose.Text = "Đóng";
                        if (launchAfter && File.Exists(exePath))
                        {
                            try { Process.Start(new ProcessStartInfo(exePath) { WorkingDirectory = targetDir, UseShellExecute = true }); } catch { }
                        }
                        MessageBox.Show(this, "Đã cài đặt HotPlayer v3.4.7 thành công tại:\n" + targetDir, "HotPlayer Setup", MessageBoxButtons.OK, MessageBoxIcon.Information);
                        Close();
                    }));
                }
                catch (Exception ex)
                {
                    BeginInvoke((Action)(() =>
                    {
                        installing = false;
                        btnInstall.Enabled = true;
                        btnBrowse.Enabled = true;
                        txtDir.Enabled = true;
                        SetStatus("Lỗi cài đặt!", 0);
                        MessageBox.Show(this, "Không thể cài đặt:\n" + ex.Message, "HotPlayer Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    }));
                }
            });
        }

        private static void ExtractResource(string resName, string destPath)
        {
            using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(resName))
            {
                if (s == null) throw new InvalidOperationException("Thiếu tài nguyên: " + resName);
                using (FileStream fs = new FileStream(destPath, FileMode.Create, FileAccess.Write))
                {
                    s.CopyTo(fs);
                }
            }
        }

        private static void CreateShortcut(string shortcutPath, string targetPath, string workDir, string iconPath)
        {
            try
            {
                Type t = Type.GetTypeFromProgID("WScript.Shell");
                object shell = Activator.CreateInstance(t);
                object shortcut = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { shortcutPath });
                Type st = shortcut.GetType();
                st.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { targetPath });
                st.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { workDir });
                st.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { "HotPlayer — Hi-Fi Music & Media Center" });
                if (File.Exists(iconPath))
                    st.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { iconPath + ",0" });
                st.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
                Marshal.ReleaseComObject(shortcut);
                Marshal.ReleaseComObject(shell);
            }
            catch { }
        }
    }
}
