using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Management;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace UsbProbe
{
    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            bool force = args.Any(a => a.Equals("--force-pjl", StringComparison.OrdinalIgnoreCase));
            // console / unattended mode:  OmniPrint_USB_Probe.exe --out C:\path\result.txt [--force-pjl]
            int i = Array.FindIndex(args, a => a.Equals("--out", StringComparison.OrdinalIgnoreCase));
            if (i >= 0 && i + 1 < args.Length)
            {
                var text = Probe.Run(force, _ => { });
                File.WriteAllText(args[i + 1], text, new UTF8Encoding(true));
                return 0;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
            return 0;
        }
    }

    /// <summary>The actual test: Windows printers on USB ports + direct IEEE-1284 / PJL queries.</summary>
    static class Probe
    {
        static readonly string[] Commands =
        {
            "@PJL INFO ID",
            "@PJL INFO PAGECOUNT",
            "@PJL INFO STATUS",
            "@PJL INFO USTATUS",
            "@PJL INFO CONFIG",
            "@PJL INFO PRODINFO",
            "@PJL INFO SUPPLIES",
            "@PJL INFO BRFIRMWARE",
        };

        public static string Run(bool forcePjl, Action<string> progress)
        {
            var sb = new StringBuilder();
            void L(string s = "") { sb.AppendLine(s); progress(s); }

            L("OmniPrint · USB printer probe v0.3 · by mirotech");
            L($"Computer: {Environment.MachineName}   Windows: {Environment.OSVersion}   64-bit: {Environment.Is64BitOperatingSystem}");
            L($"Time: {DateTime.Now:yyyy-MM-dd HH:mm:ss}   Force PJL: {forcePjl}");
            L(new string('=', 70));

            // 1) Windows print queues on USB ports
            L("[1] Windows printers on USB ports");
            try
            {
                using (var s = new ManagementObjectSearcher("SELECT Name, DriverName, PortName, PrinterStatus, WorkOffline FROM Win32_Printer"))
                    foreach (ManagementObject p in s.Get())
                    {
                        var port = (p["PortName"] ?? "").ToString();
                        if (!port.StartsWith("USB", StringComparison.OrdinalIgnoreCase) && !port.StartsWith("DOT4", StringComparison.OrdinalIgnoreCase)) continue;
                        int jobs = 0;
                        try
                        {
                            var nm = (p["Name"] ?? "").ToString().Replace("\\", "\\\\").Replace("'", "\\'");
                            using (var js = new ManagementObjectSearcher($"SELECT JobId FROM Win32_PrintJob WHERE Name LIKE '{nm},%'"))
                                jobs = js.Get().Count;
                        }
                        catch { }
                        L($"  - {p["Name"]}  |  driver: {p["DriverName"]}  |  port: {port}  |  status: {p["PrinterStatus"]}  |  jobs in queue: {jobs}");
                    }
            }
            catch (Exception ex) { L("  WMI error: " + ex.Message); }
            try
            {
                using (var cfg = new System.Diagnostics.Eventing.Reader.EventLogConfiguration("Microsoft-Windows-PrintService/Operational"))
                    L($"  PrintService/Operational log enabled (page counting fallback): {cfg.IsEnabled}");
            }
            catch (Exception ex) { L("  PrintService log: " + ex.Message); }
            L();

            // 2) USB printer devices – direct access
            L("[2] USB printer devices (direct, two-way)");
            List<UsbPrinterInfo> devs;
            try { devs = UsbPrinter.Enumerate(); }
            catch (Exception ex) { L("  enumerate error: " + ex.Message); devs = new List<UsbPrinterInfo>(); }
            foreach (var dg in UsbPrinter.Diag) L("  diag: " + dg);
            if (devs.Count == 0) L("  No USB printer device found. Is the printer on and connected by USB?");
            try
            {
                using (var s = new ManagementObjectSearcher("SELECT Name, DeviceID, Service, Status, ConfigManagerErrorCode FROM Win32_PnPEntity WHERE Service='usbprint' OR PNPClass='Printer' OR Service='usbccgp'"))
                    foreach (ManagementObject p in s.Get())
                        L($"  pnp: {p["Name"]}  |  service: {p["Service"]}  |  status: {p["Status"]} err={p["ConfigManagerErrorCode"]}  |  {p["DeviceID"]}");
            }
            catch (Exception ex) { L("  pnp error: " + ex.Message); }

            var summary = new List<string>();
            int n = 0;
            foreach (var d in devs)
            {
                n++;
                L($"--- Device {n}: {d.Description}");
                L($"    path: {d.DevicePath}");
                string mfg = "", mdl = "", sn = "", cmd = "", count = null;
                try
                {
                    using (var u = new UsbPrinter(d.DevicePath))
                    {
                        var id = u.Get1284Id();
                        L($"    IEEE-1284 ID: {id ?? "(none)"}");
                        var f = Parse1284(id);
                        f.TryGetValue("MFG", out mfg); f.TryGetValue("MDL", out mdl);
                        if (!f.TryGetValue("SN", out sn)) f.TryGetValue("SERN", out sn);
                        f.TryGetValue("CMD", out cmd);
                        mfg = mfg ?? ""; mdl = mdl ?? ""; sn = sn ?? ""; cmd = cmd ?? "";
                        L($"    manufacturer: {mfg}   model: {mdl}   serial: {(sn == "" ? "(not in ID)" : sn)}");
                        L($"    languages (CMD): {(cmd == "" ? "(not declared)" : cmd)}");
                        var lpt = u.GetLptStatus();
                        if (lpt.HasValue) L($"    LPT status byte: 0x{lpt.Value:X2}  (paper-empty={(lpt & 0x20) != 0}, selected={(lpt & 0x10) != 0}, no-error={(lpt & 0x08) != 0})");

                        bool pjl = cmd.IndexOf("PJL", StringComparison.OrdinalIgnoreCase) >= 0;
                        if (!pjl && !forcePjl)
                        {
                            L("    PJL: NOT declared → skipped (probably a GDI/host-based printer). Run with \"force\" to try anyway.");
                        }
                        else
                        {
                            u.Drain();
                            foreach (var c in Commands)
                            {
                                string r;
                                try { r = u.Pjl(c); } catch (Exception ex) { r = "ERROR: " + ex.Message; }
                                L($"    > {c}");
                                L("      " + (string.IsNullOrWhiteSpace(r) ? "(no answer)" : Clean(r).Replace("\n", "\n      ")));
                                if (c.EndsWith("PAGECOUNT") && count == null)
                                {
                                    var m = Regex.Match(r ?? "", @"PAGECOUNT\s*(?:=\s*)?[\r\n]*\s*(\d+)", RegexOptions.IgnoreCase);
                                    if (!m.Success) m = Regex.Match(r ?? "", @"^\s*(\d{1,9})\s*$", RegexOptions.Multiline);
                                    if (m.Success) count = m.Groups[1].Value;
                                }
                            }
                        }
                    }
                }
                catch (Exception ex) { L("    open/ioctl error: " + ex.Message + "  (printer busy printing? close the print queue and retry)"); }
                summary.Add($"{(mfg + " " + mdl).Trim()}: " + (count != null ? $"COUNTER = {count}  ✔" : "no counter via PJL  ✘"));
                L();
            }

            L(new string('=', 70));
            L("SUMMARY");
            foreach (var s in summary) L("  " + s);
            return sb.ToString();
        }

        static Dictionary<string, string> Parse1284(string id)
        {
            var d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (string.IsNullOrEmpty(id)) return d;
            foreach (var part in id.Split(';'))
            {
                var kv = part.Split(new[] { ':' }, 2);
                if (kv.Length != 2) continue;
                var k = kv[0].Trim().ToUpperInvariant();
                k = k == "MANUFACTURER" ? "MFG" : k == "MODEL" ? "MDL" : k == "COMMAND SET" ? "CMD" : k;
                if (!d.ContainsKey(k)) d[k] = kv[1].Trim();
            }
            return d;
        }

        static string Clean(string s) => new string(s.Where(ch => ch == '\n' || (ch >= ' ' && ch < 127)).ToArray()).Trim();
    }

    class MainForm : Form
    {
        readonly TextBox box = new TextBox();
        readonly Button bRun = new Button(), bSave = new Button(), bCopy = new Button();
        readonly CheckBox chkForce = new CheckBox();
        string lastResult = "";

        public MainForm()
        {
            Text = "OmniPrint – בדיקת מדפסות USB";
            RightToLeft = RightToLeft.Yes; RightToLeftLayout = true;
            Size = new Size(900, 640); StartPosition = FormStartPosition.CenterScreen; Font = new Font("Segoe UI", 10f);
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            var top = new Panel { Dock = DockStyle.Top, Height = 92, BackColor = Color.FromArgb(19, 41, 75) };
            top.Controls.Add(new Label { Text = "בדיקת מדפסות USB", ForeColor = Color.White, Font = new Font("Segoe UI", 15f, FontStyle.Bold), AutoSize = true, Location = new Point(20, 12) });
            top.Controls.Add(new Label { Text = "חברו את המדפסת ב-USB, הדליקו אותה, וודאו שאין הדפסה בתור. אחר כך לחצו \"התחל בדיקה\".", ForeColor = Color.FromArgb(200, 214, 235), AutoSize = true, Location = new Point(22, 52) });
            var bar = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 56, Padding = new Padding(12, 10, 12, 8), FlowDirection = FlowDirection.LeftToRight };
            bRun.Text = "התחל בדיקה"; bRun.Size = new Size(140, 36); bRun.BackColor = Color.FromArgb(19, 41, 75); bRun.ForeColor = Color.White; bRun.FlatStyle = FlatStyle.Flat;
            bSave.Text = "שמירה לקובץ"; bSave.Size = new Size(130, 36); bSave.Enabled = false;
            bCopy.Text = "העתקה"; bCopy.Size = new Size(100, 36); bCopy.Enabled = false;
            chkForce.Text = "נסה PJL גם אם המדפסת לא מצהירה (עלול להדפיס דף משובש)"; chkForce.AutoSize = true; chkForce.Margin = new Padding(16, 8, 0, 0);
            bar.Controls.AddRange(new Control[] { bRun, bSave, bCopy, chkForce });
            box.Multiline = true; box.ScrollBars = ScrollBars.Both; box.WordWrap = false; box.ReadOnly = true; box.Dock = DockStyle.Fill;
            box.Font = new Font("Consolas", 9.5f); box.RightToLeft = RightToLeft.No; box.BackColor = Color.White;
            Controls.Add(box); Controls.Add(bar); Controls.Add(top);

            bRun.Click += (s, e) =>
            {
                bRun.Enabled = false; bSave.Enabled = bCopy.Enabled = false; box.Clear(); bool force = chkForce.Checked;
                new Thread(() =>
                {
                    var text = Probe.Run(force, line => BeginInvoke((Action)(() => box.AppendText(line + Environment.NewLine))));
                    BeginInvoke((Action)(() =>
                    {
                        lastResult = text; bRun.Enabled = true; bSave.Enabled = bCopy.Enabled = true;
                        try
                        {
                            var f = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Desktop), $"OmniPrint_USB_{Environment.MachineName}_{DateTime.Now:yyyyMMdd_HHmm}.txt");
                            File.WriteAllText(f, text, new UTF8Encoding(true));
                            box.AppendText(Environment.NewLine + "Saved to: " + f + Environment.NewLine);
                        }
                        catch { }
                    }));
                }) { IsBackground = true }.Start();
            };
            bSave.Click += (s, e) =>
            {
                using (var d = new SaveFileDialog { FileName = $"OmniPrint_USB_{Environment.MachineName}.txt", Filter = "Text|*.txt" })
                    if (d.ShowDialog(this) == DialogResult.OK) File.WriteAllText(d.FileName, lastResult, new UTF8Encoding(true));
            };
            bCopy.Click += (s, e) => { try { Clipboard.SetText(lastResult); } catch { } };
        }
    }
}
