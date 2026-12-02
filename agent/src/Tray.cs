using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;
using SaveFileDialog = System.Windows.Forms.SaveFileDialog;
using Newtonsoft.Json;

namespace MirotechMeter
{
    public enum Light { Green, Red, Blue, Gray }

    public class TrayContext : ApplicationContext
    {
        readonly NotifyIcon icon;
        readonly Timer timer;
        MainForm form;
        Light current = (Light)(-1);

        public TrayContext(bool show)
        {
            Paths.Ensure();
            icon = new NotifyIcon { Visible = true, Text = "MIROPRINT" };
            var menu = new ContextMenuStrip { RightToLeft = RightToLeft.Yes };
            menu.Items.Add("פתח את MIROPRINT", null, (s, e) => ShowForm());
            menu.Items.Add("סרוק מדפסות עכשיו", null, (s, e) => Ui.SendCommand("scan"));
            var qrItem = new ToolStripMenuItem("קוד QR לפתיחת קריאת שירות", null, (s, e) => QrForm.ShowFor(null));
            menu.Items.Add(qrItem);
            menu.Opening += (s, e) => qrItem.Visible = QrForm.Available();
            menu.Items.Add("בדיקת חיבור לענן", null, (s, e) => DiagForm.ShowDiag(null));
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("אודות", null, (s, e) => AboutForm.ShowAbout(null));
            menu.Items.Add("סגור את האייקון", null, (s, e) => { icon.Visible = false; ExitThread(); });
            icon.ContextMenuStrip = menu;
            icon.DoubleClick += (s, e) => ShowForm();
            icon.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) ShowForm(); };
            timer = new Timer { Interval = 3000 };
            timer.Tick += (s, e) => Refresh();
            timer.Start();
            Refresh();
            if (show) ShowForm();
            // keep the icon visible next to the clock (Windows 11 hides new icons in the overflow by default)
            var pin = new Timer { Interval = 8000 };
            pin.Tick += (s, e) => { pin.Stop(); pin.Dispose(); if (TrayPin.Promote() == false) TrayPin.FirstRunHint(icon); };
            pin.Start();
        }

        void ShowForm()
        {
            if (form == null || form.IsDisposed) form = new MainForm();
            form.Show();
            if (form.WindowState == FormWindowState.Minimized) form.WindowState = FormWindowState.Normal;
            form.Activate();
        }

        void Refresh()
        {
            var f = Path.Combine(Paths.Commands, "show.ui");
            if (File.Exists(f)) { try { File.Delete(f); } catch { } ShowForm(); }
            var st = Ui.Status(out var light, out var text);
            if (light != current)
            {
                var old = icon.Icon;
                icon.Icon = Ui.MakeIcon(light);
                if (old != null) Ui.Destroy(old);
                current = light;
            }
            var tip = "MIROPRINT – " + text;
            icon.Text = tip.Length > 63 ? tip.Substring(0, 63) : tip;
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) { timer.Dispose(); icon.Dispose(); }
            base.Dispose(disposing);
        }
    }

    static class Ui
    {
        public static readonly Font Body = new Font("Segoe UI", 10f);
        public static readonly Color Navy = Color.FromArgb(19, 41, 75), Amber = Color.FromArgb(242, 169, 0);
        public static readonly Font Big = new Font("Segoe UI Semibold", 13f);

        [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr h);
        public static void Destroy(Icon i) { try { DestroyIcon(i.Handle); } catch { } }

        public static Color ColorOf(Light l) =>
            l == Light.Green ? Color.FromArgb(22, 163, 74) : l == Light.Red ? Color.FromArgb(220, 38, 38) : l == Light.Blue ? Color.FromArgb(37, 99, 235) : Color.FromArgb(150, 160, 170);

        public static Icon MakeIcon(Light l)
        {
            using (var bmp = new Bitmap(32, 32))
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);
                using (var dark = new SolidBrush(Color.FromArgb(19, 41, 75)))
                using (var white = new SolidBrush(Color.White))
                {
                    g.FillRectangle(white, 8, 2, 14, 9);
                    g.DrawRectangle(Pens.DimGray, 8, 2, 14, 9);
                    g.FillRectangle(dark, 2, 10, 26, 13);
                    g.FillRectangle(white, 8, 19, 14, 10);
                    g.DrawRectangle(Pens.DimGray, 8, 19, 14, 10);
                }
                using (var dot = new SolidBrush(ColorOf(l)))
                using (var ring = new Pen(Color.White, 2))
                {
                    g.FillEllipse(dot, 17, 15, 15, 15);
                    g.DrawEllipse(ring, 17, 15, 15, 15);
                }
                return Icon.FromHandle(bmp.GetHicon());
            }
        }

        public static AgentState Status(out Light light, out string text)
        {
            var st = AgentState.Load();
            var cfg = AgentConfig.Load();
            bool alive = File.Exists(Paths.State) && DateTime.UtcNow - File.GetLastWriteTimeUtc(Paths.State) < TimeSpan.FromMinutes(3);
            if (!cfg.Valid) { light = Light.Red; text = "חסר קוד רישוי"; }
            else if (!alive) { light = Light.Red; text = "שירות הקריאה לא פועל"; }
            else if (cfg.Offline) { light = Light.Blue; text = "גרסה לא מקוונת"; }
            else if (st.Revoked) { light = Light.Red; text = "הרישיון בוטל"; }
            else if (st.CloudOk && Util.Now() - st.LastCloudContact < 900) { light = Light.Green; text = "מחובר לענן"; }
            else { light = Light.Red; text = "לא מחובר לענן"; }
            return st;
        }

        public static void SendCommand(string cmd)
        {
            try { Paths.Ensure(); File.WriteAllText(Path.Combine(Paths.Commands, Guid.NewGuid().ToString("N") + ".cmd"), cmd); }
            catch (Exception ex) { MessageBox.Show("לא ניתן לשלוח פקודה לשירות: " + ex.Message, "MIROPRINT", MessageBoxButtons.OK, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button1, MessageBoxOptions.RtlReading | MessageBoxOptions.RightAlign); }
        }

        public static void Info(IWin32Window owner, string msg, MessageBoxIcon ic = MessageBoxIcon.Information) =>
            MessageBox.Show(owner, msg, "MIROPRINT", MessageBoxButtons.OK, ic, MessageBoxDefaultButton.Button1, MessageBoxOptions.RtlReading | MessageBoxOptions.RightAlign);

        public static string Ago(long t)
        {
            if (t <= 0) return "אף פעם";
            var s = Util.Now() - t;
            if (s < 90) return "עכשיו";
            if (s < 3600) return $"לפני {s / 60} דקות";
            if (s < 86400) return $"לפני {s / 3600} שעות";
            return $"לפני {s / 86400} ימים";
        }
    }

    public class MainForm : Form
    {
        readonly Label dot = new Label(), status = new Label(), info = new Label(), sync = new Label();
        readonly ListView list = new ListView();
        readonly Button bScan = new Button(), bEmail = new Button(), bExport = new Button(), bAdd = new Button(), bSettings = new Button(), bQr = new Button(), bDiag = new Button();
        readonly Timer timer = new Timer { Interval = 3000 };
        Timer emailWait;
        string lastJson = "";

        public MainForm()
        {
            Text = "MIROPRINT – קריאת מונים";
            RightToLeft = RightToLeft.Yes; RightToLeftLayout = true;
            Font = Ui.Body; BackColor = Color.FromArgb(244, 246, 250);
            Size = new Size(980, 560); MinimumSize = new Size(760, 420);
            StartPosition = FormStartPosition.CenterScreen;
            try { Icon = Ui.MakeIcon(Light.Green); } catch { }

            var header = new FlowLayoutPanel { Dock = DockStyle.Top, Height = 96, BackColor = Color.White, Padding = new Padding(16, 8, 16, 6), FlowDirection = FlowDirection.TopDown, WrapContents = false };
            var line = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.LeftToRight, WrapContents = false, Margin = new Padding(0) };
            dot.Text = "\u25CF"; dot.Font = new Font("Segoe UI", 20f); dot.AutoSize = true; dot.Margin = new Padding(0, 0, 0, 0);
            status.Font = Ui.Big; status.AutoSize = true; status.Margin = new Padding(6, 9, 0, 0);
            line.Controls.Add(dot); line.Controls.Add(status);
            info.AutoSize = true; info.ForeColor = Color.FromArgb(90, 100, 115); info.Margin = new Padding(2, 2, 0, 0);
            sync.AutoSize = true; sync.ForeColor = Color.FromArgb(90, 100, 115); sync.Margin = new Padding(2, 2, 0, 0);
            header.Controls.Add(line); header.Controls.Add(info); header.Controls.Add(sync);

            list.View = View.Details; list.FullRowSelect = true; list.GridLines = false; list.Dock = DockStyle.Fill;
            list.RightToLeftLayout = true; list.HeaderStyle = ColumnHeaderStyle.Nonclickable; list.BorderStyle = BorderStyle.None;
            foreach (var (t, w) in new[] { ("מדפסת", 210), ("כתובת IP", 110), ("מס׳ סידורי", 130), ("מונה כולל", 95), ("שחור-לבן", 90), ("צבע", 80), ("טונר", 170), ("מצב", 110) })
                list.Columns.Add(t, w);

            var bar = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 54, Padding = new Padding(10, 8, 10, 8), BackColor = Color.White, FlowDirection = FlowDirection.LeftToRight };
            void Btn(Button b, string t, EventHandler h, bool primary = false)
            {
                b.Text = t; b.AutoSize = true; b.Height = 36; b.Padding = new Padding(10, 2, 10, 2); b.Margin = new Padding(6, 0, 0, 0);
                b.FlatStyle = FlatStyle.Flat; b.FlatAppearance.BorderColor = Color.FromArgb(205, 212, 222);
                if (primary) { b.BackColor = Color.FromArgb(19, 41, 75); b.ForeColor = Color.White; b.FlatAppearance.BorderColor = b.BackColor; }
                else b.BackColor = Color.White;
                b.Click += h; bar.Controls.Add(b);
            }
            Btn(bScan, "סרוק מדפסות עכשיו", (s, e) => { Ui.SendCommand("scan"); bScan.Enabled = false; bScan.Text = "סורק…"; new Timer { Interval = 15000, Enabled = true }.Tick += (o, a) => { ((Timer)o).Dispose(); bScan.Enabled = true; bScan.Text = "סרוק מדפסות עכשיו"; }; }, true);
            Btn(bEmail, "שלח דוח למשכיר", SendEmail);
            Btn(bExport, "ייצא קובץ דוח", ExportFile);
            Btn(bAdd, "הוסף מדפסת לפי IP", AddIp);
            Btn(bQr, "QR לקריאת שירות", (s, e) => QrForm.ShowFor(this));
            Btn(bSettings, "הגדרות חיבור", (s, e) => new SettingsForm().ShowDialog(this));
            Btn(bDiag, "בדיקת חיבור", (s, e) => DiagForm.ShowDiag(this));
            var ver = new LinkLabel { Text = "אודות · גרסה " + Util.Version, AutoSize = true, LinkColor = Color.Gray, Margin = new Padding(20, 12, 0, 0) };
            ver.LinkClicked += (s, e) => AboutForm.ShowAbout(this);
            bar.Controls.Add(ver);

            Controls.Add(list); Controls.Add(bar); Controls.Add(header);
            timer.Tick += (s, e) => Reload();
            timer.Start();
            Reload();
            FormClosing += (s, e) => { if (e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); } };
        }

        void Reload()
        {
            var st = Ui.Status(out var light, out var text);
            var cfg = AgentConfig.Load();
            dot.ForeColor = Ui.ColorOf(light);
            status.Text = text + (st.Error != "" && light == Light.Red ? "  ·  " + st.Error : "");
            var who = cfg.Offline ? "אין לתוכנה שום תקשורת לאינטרנט. להעברת נתונים: \"ייצא קובץ דוח\" ושליחה למשכיר."
                : $"לקוח: {(st.Customer == "" ? "—" : st.Customer)}   ·   משכיר: {(st.Dealer == "" ? "—" : st.Dealer)}{(st.DealerPhone != "" ? " (" + st.DealerPhone + ")" : "")}";
            info.Text = who;
            sync.Text = $"סריקה אחרונה: {Ui.Ago(st.LastScan)}" + (cfg.Offline ? "" : $"   ·   עדכון ענן אחרון: {Ui.Ago(st.LastCloudContact)}" + (st.Queued > 0 ? $"   ·   ממתינים לשליחה: {st.Queued} (יישלחו כשיהיה אינטרנט)" : ""));
            bEmail.Visible = !cfg.Offline;
            bQr.Visible = QrForm.Available();
            bDiag.Visible = !cfg.Offline;

            var json = JsonConvert.SerializeObject(st.Devices);
            if (json == lastJson) return;
            lastJson = json;
            list.BeginUpdate();
            list.Items.Clear();
            foreach (var d in st.Devices.OrderBy(x => x.ip))
            {
                var toner = string.Join("  ", d.supplies.Where(x => x.type == 3 || x.type == 21 || x.type == 5 || x.type == 6)
                    .Select(x => $"{ColorName(x.color + " " + x.name)} {(x.pct.HasValue ? x.pct + "%" : x.level == -3 ? "יש" : "?")}"));
                var err = d.reachable ? (d.errors.Contains("jammed") ? "תקיעת נייר" : d.errors.Contains("doorOpen") ? "דלת פתוחה" : d.errors.Contains("noToner") ? "נגמר טונר" : d.errors.Contains("noPaper") ? "נגמר נייר" : "תקין") : "לא מגיב";
                var it = new ListViewItem(new[] {
                    $"{d.manufacturer} {d.model}".Trim(), d.ip, d.serial, Num(d.counters.total), Num(d.counters.bw), d.is_color ? Num(d.counters.color) : "—", toner, err });
                if (!d.reachable) it.ForeColor = Color.Gray;
                else if (err != "תקין") it.ForeColor = Color.FromArgb(185, 28, 28);
                list.Items.Add(it);
            }
            if (st.Devices.Count == 0)
                list.Items.Add(new ListViewItem(new[] { st.LastScan == 0 ? "מחפש מדפסות ברשת…" : "לא נמצאו מדפסות. ודא ש-SNMP מופעל במדפסת, או הוסף לפי IP.", "", "", "", "", "", "", "" }) { ForeColor = Color.Gray });
            list.EndUpdate();
        }

        static string Num(long? v) => v.HasValue ? v.Value.ToString("N0") : "—";
        static string ColorName(string s)
        {
            s = (s ?? "").ToLowerInvariant();
            if (s.Contains("cyan")) return "ציאן";
            if (s.Contains("magenta")) return "מג׳נטה";
            if (s.Contains("yellow")) return "צהוב";
            if (s.Contains("black")) return "שחור";
            return "טונר";
        }

        void SendEmail(object sender, EventArgs e)
        {
            var res = Path.Combine(Paths.Commands, "email.result");
            try { if (File.Exists(res)) File.Delete(res); } catch { }
            Ui.SendCommand("email");
            bEmail.Enabled = false; bEmail.Text = "שולח…";
            int waited = 0;
            emailWait?.Dispose();
            emailWait = new Timer { Interval = 1000 };
            emailWait.Tick += (s, a) =>
            {
                waited++;
                string r = null;
                try { if (File.Exists(res)) { r = File.ReadAllText(res); File.Delete(res); } } catch { }
                if (r == null && waited < 60) return;
                emailWait.Stop(); emailWait.Dispose(); emailWait = null;
                bEmail.Enabled = true; bEmail.Text = "שלח דוח למשכיר";
                if (r != null && r.StartsWith("ok:")) Ui.Info(this, "הדוח נשלח בהצלחה למשכיר" + (r.Length > 3 ? " (" + r.Substring(3) + ")" : ""));
                else if (MessageBox.Show(this, "לא ניתן לשלוח כרגע (אין חיבור לאינטרנט?).\nלהפיק קובץ דוח ולשלוח אותו ידנית?", "MIROPRINT", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button1, MessageBoxOptions.RtlReading | MessageBoxOptions.RightAlign) == DialogResult.Yes)
                    ExportFile(this, EventArgs.Empty);
            };
            emailWait.Start();
        }

        void ExportFile(object sender, EventArgs e)
        {
            var cfg = AgentConfig.Load();
            if (!cfg.Valid) { Ui.Info(this, "חסר קוד רישוי – לא ניתן להפיק דוח.", MessageBoxIcon.Warning); return; }
            if (!File.Exists(Paths.LastPayload)) { Ui.Info(this, "עדיין אין נתונים. לחץ \"סרוק מדפסות עכשיו\" ונסה שוב בעוד דקה.", MessageBoxIcon.Warning); return; }
            var payload = JsonConvert.DeserializeObject<ReportPayload>(Util.ReadShared(Paths.LastPayload));
            using (var dlg = new SaveFileDialog
            {
                Filter = "דוח מונים (*.mrt)|*.mrt", FileName = $"דוח מונים {Environment.MachineName} {DateTime.Now:yyyy-MM-dd}.mrt",
                InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), RightToLeft = RightToLeft.Yes,
            })
            {
                if (dlg.ShowDialog(this) != DialogResult.OK) return;
                File.WriteAllText(dlg.FileName, ReportFile.Build(cfg.Token, payload));
                var st = AgentState.Load();
                Ui.Info(this, $"הקובץ נשמר:\n{dlg.FileName}\n\nשלח אותו למשכיר במייל / וואטסאפ / דיסק-און-קי{(st.DealerEmail != "" ? " (" + st.DealerEmail + ")" : "")}.\nהקובץ מוצפן ומכיל רק נתוני מונים, טונר ותקלות של {payload.devices.Count(d => d.reachable)} מדפסות.");
                try { System.Diagnostics.Process.Start("explorer.exe", "/select,\"" + dlg.FileName + "\""); } catch { }
            }
        }

        void AddIp(object sender, EventArgs e)
        {
            var ip = Prompt.Show(this, "הוספת מדפסת", "כתובת IP של המדפסת (למשל 192.168.1.50):", "");
            if (ip == null) return;
            if (!IPAddress.TryParse(ip.Trim(), out var addr) || addr.AddressFamily != System.Net.Sockets.AddressFamily.InterNetwork) { Ui.Info(this, "כתובת IP לא תקינה", MessageBoxIcon.Warning); return; }
            try
            {
                var cfg = AgentConfig.Load();
                if (!cfg.ManualIps.Contains(addr.ToString())) cfg.ManualIps.Add(addr.ToString());
                cfg.Save();
                Ui.SendCommand("scan");
                Ui.Info(this, "המדפסת נוספה. הסריקה תתעדכן בעוד כחצי דקה.");
            }
            catch (Exception ex) { Ui.Info(this, "שמירה נכשלה: " + ex.Message, MessageBoxIcon.Error); }
        }
    }

    public class SettingsForm : Form
    {
        public SettingsForm()
        {
            var cfg = AgentConfig.Load();
            Text = "הגדרות חיבור"; RightToLeft = RightToLeft.Yes; RightToLeftLayout = true; Font = Ui.Body;
            FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = MinimizeBox = false; StartPosition = FormStartPosition.CenterParent;
            ClientSize = new Size(470, 330);
            var y = 16;
            Label L(string t) { var l = new Label { Text = t, AutoSize = true, Location = new Point(16, y) }; Controls.Add(l); y += 26; return l; }
            TextBox T(string v, bool pass = false) { var t = new TextBox { Text = v, Width = 430, Location = new Point(16, y), UseSystemPasswordChar = pass, RightToLeft = RightToLeft.No }; Controls.Add(t); y += 34; return t; }
            L("פרוקסי (לעקיפת סינון, אם נדרש):");
            var rSys = new RadioButton { Text = "לפי הגדרות Windows", AutoSize = true, Location = new Point(16, y), Checked = string.IsNullOrEmpty(cfg.Proxy) }; Controls.Add(rSys); y += 26;
            var rNone = new RadioButton { Text = "חיבור ישיר ללא פרוקסי", AutoSize = true, Location = new Point(16, y), Checked = cfg.Proxy == "none" }; Controls.Add(rNone); y += 26;
            var rMan = new RadioButton { Text = "פרוקסי ידני:", AutoSize = true, Location = new Point(16, y), Checked = !string.IsNullOrEmpty(cfg.Proxy) && cfg.Proxy != "none" }; Controls.Add(rMan); y += 28;
            var tProxy = T(rMan.Checked ? cfg.Proxy : "http://");
            L("משתמש וסיסמה לפרוקסי (לא חובה):");
            var tUser = new TextBox { Text = cfg.ProxyUser, Width = 210, Location = new Point(236, y), RightToLeft = RightToLeft.No }; Controls.Add(tUser);
            var tPass = new TextBox { Text = cfg.ProxyPass, Width = 210, Location = new Point(16, y), UseSystemPasswordChar = true, RightToLeft = RightToLeft.No }; Controls.Add(tPass); y += 40;
            var info = new Label { Text = $"שרת: {cfg.Server}\nקוד: {(cfg.Token.Length > 6 ? cfg.Token.Substring(0, 6) + "…" : "—")}", AutoSize = true, ForeColor = Color.Gray, Location = new Point(16, y) }; Controls.Add(info);
            var ok = new Button { Text = "שמירה", Width = 100, Height = 32, Location = new Point(346, 286), DialogResult = DialogResult.OK };
            var cancel = new Button { Text = "ביטול", Width = 100, Height = 32, Location = new Point(236, 286), DialogResult = DialogResult.Cancel };
            Controls.Add(ok); Controls.Add(cancel); AcceptButton = ok; CancelButton = cancel;
            ok.Click += (s, e) =>
            {
                try
                {
                    var c = AgentConfig.Load();
                    c.Proxy = rNone.Checked ? "none" : rMan.Checked ? tProxy.Text.Trim() : "";
                    c.ProxyUser = tUser.Text.Trim(); c.ProxyPass = tPass.Text;
                    c.Save();
                    Ui.SendCommand("upload");
                }
                catch (Exception ex) { Ui.Info(this, "שמירה נכשלה: " + ex.Message, MessageBoxIcon.Error); }
            };
        }
    }

    static class Prompt
    {
        public static string Show(IWin32Window owner, string title, string text, string value)
        {
            using (var f = new Form { Text = title, RightToLeft = RightToLeft.Yes, RightToLeftLayout = true, Font = Ui.Body, FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false, StartPosition = FormStartPosition.CenterParent, ClientSize = new Size(400, 140) })
            {
                var l = new Label { Text = text, AutoSize = true, Location = new Point(14, 14) };
                var t = new TextBox { Text = value, Width = 370, Location = new Point(14, 44), RightToLeft = RightToLeft.No };
                var ok = new Button { Text = "אישור", DialogResult = DialogResult.OK, Width = 90, Height = 30, Location = new Point(294, 92) };
                var c = new Button { Text = "ביטול", DialogResult = DialogResult.Cancel, Width = 90, Height = 30, Location = new Point(196, 92) };
                f.Controls.AddRange(new Control[] { l, t, ok, c }); f.AcceptButton = ok; f.CancelButton = c;
                return f.ShowDialog(owner) == DialogResult.OK ? t.Text : null;
            }
        }
    }
}

namespace MirotechMeter
{
    /// <summary>Printable QR sticker: anyone who scans it can open a service call for this customer.</summary>
    public class QrForm : Form
    {
        readonly Bitmap qr;
        readonly string url, customer, dealer, phone;

        public static bool Available()
        {
            var cfg = AgentConfig.Load();
            return !cfg.Offline && !string.IsNullOrEmpty(AgentState.Load().ReportUrl);
        }

        public static void ShowFor(IWin32Window owner)
        {
            var st = AgentState.Load();
            if (string.IsNullOrEmpty(st.ReportUrl)) { Ui.Info(owner, "הקוד עוד לא התקבל מהענן. ודא שיש חיבור לאינטרנט ונסה שוב בעוד דקה.", MessageBoxIcon.Warning); return; }
            using (var f = new QrForm(st)) f.ShowDialog(owner);
        }

        QrForm(AgentState st)
        {
            url = st.ReportUrl; customer = st.Customer; dealer = st.Dealer; phone = st.DealerPhone;
            using (var gen = new QRCoder.QRCodeGenerator())
            using (var data = gen.CreateQrCode(url, QRCoder.QRCodeGenerator.ECCLevel.M))
            using (var code = new QRCoder.QRCode(data))
                qr = code.GetGraphic(10, Color.Black, Color.White, true);

            Text = "QR לפתיחת קריאת שירות"; RightToLeft = RightToLeft.Yes; RightToLeftLayout = true; Font = Ui.Body;
            FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = MinimizeBox = false; StartPosition = FormStartPosition.CenterParent;
            BackColor = Color.White; ClientSize = new Size(420, 560);
            try { Icon = Ui.MakeIcon(Light.Green); } catch { }
            var title = new Label { Text = "תקלה במכונה?", Font = new Font("Segoe UI", 18f, FontStyle.Bold), ForeColor = Ui.Navy, AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, Bounds = new Rectangle(10, 14, 400, 40) };
            var sub = new Label { Text = "סרקו את הקוד לפתיחת קריאת שירות", AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, Bounds = new Rectangle(10, 54, 400, 24) };
            var pic = new PictureBox { Image = qr, SizeMode = PictureBoxSizeMode.Zoom, Bounds = new Rectangle(85, 86, 250, 250) };
            var who = new Label { Text = customer + (dealer != "" ? "\n" + dealer + (phone != "" ? " · " + phone : "") : ""), AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, ForeColor = Color.FromArgb(91, 107, 130), Bounds = new Rectangle(10, 342, 400, 44) };
            var info = new Label { Text = "הדביקו את המדבקה על המכונה. מי שסורק יכול לדווח על תקלה, והמשכיר מקבל התרעה מיד.", AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, ForeColor = Color.Gray, Bounds = new Rectangle(20, 392, 380, 44) };
            var bPrint = new Button { Text = "הדפסה", Bounds = new Rectangle(220, 450, 180, 40), FlatStyle = FlatStyle.Flat, BackColor = Ui.Navy, ForeColor = Color.White };
            var bSave = new Button { Text = "שמירה כתמונה", Bounds = new Rectangle(20, 450, 180, 40), FlatStyle = FlatStyle.Flat, BackColor = Color.White };
            var bClose = new Button { Text = "סגירה", Bounds = new Rectangle(150, 505, 120, 34), FlatStyle = FlatStyle.Flat, DialogResult = DialogResult.Cancel };
            bPrint.FlatAppearance.BorderColor = Ui.Navy;
            bPrint.Click += (s, e) => Print();
            bSave.Click += (s, e) => Save();
            Controls.AddRange(new Control[] { title, sub, pic, who, info, bPrint, bSave, bClose });
            CancelButton = bClose;
        }

        Bitmap Sticker()
        {
            var bmp = new Bitmap(800, 1000);
            using (var g = Graphics.FromImage(bmp))
            using (var navy = new SolidBrush(Ui.Navy))
            using (var grey = new SolidBrush(Color.FromArgb(91, 107, 130)))
            using (var fTitle = new Font("Segoe UI", 40f, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var fSub = new Font("Segoe UI", 30f, GraphicsUnit.Pixel))
            using (var fName = new Font("Segoe UI", 32f, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var fSmall = new Font("Segoe UI", 26f, GraphicsUnit.Pixel))
            using (var pen = new Pen(Ui.Navy, 6))
            using (var rtl = new StringFormat(StringFormatFlags.DirectionRightToLeft) { Alignment = StringAlignment.Center })
            {
                g.Clear(Color.White);
                g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                g.DrawRectangle(pen, 10, 10, 780, 980);
                g.DrawString("תקלה במכונה?", fTitle, navy, new RectangleF(20, 40, 760, 70), rtl);
                g.DrawString("סרקו את הקוד לפתיחת קריאת שירות", fSub, Brushes.Black, new RectangleF(20, 115, 760, 50), rtl);
                g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.NearestNeighbor;
                g.DrawImage(qr, new Rectangle(170, 190, 460, 460));
                g.DrawString(customer, fName, Brushes.Black, new RectangleF(20, 680, 760, 50), rtl);
                if (dealer != "") g.DrawString(dealer + (phone != "" ? " · " + phone : ""), fSmall, grey, new RectangleF(20, 740, 760, 44), rtl);
                g.DrawString("MIROPRINT", fSmall, navy, new RectangleF(20, 900, 760, 44), new StringFormat { Alignment = StringAlignment.Center });
            }
            return bmp;
        }

        void Print()
        {
            try
            {
                using (var sticker = Sticker())
                using (var doc = new System.Drawing.Printing.PrintDocument { DocumentName = "MIROPRINT QR" })
                using (var dlg = new PrintDialog { Document = doc, UseEXDialog = true })
                {
                    doc.PrintPage += (s, e) =>
                    {
                        // two stickers side by side, each ~9 cm wide
                        var w = (int)(e.MarginBounds.Width / 2.0) - 20;
                        var h = (int)(w * 1.25);
                        e.Graphics.DrawImage(sticker, e.MarginBounds.Left, e.MarginBounds.Top, w, h);
                        e.Graphics.DrawImage(sticker, e.MarginBounds.Left + w + 40, e.MarginBounds.Top, w, h);
                    };
                    if (dlg.ShowDialog(this) == DialogResult.OK) doc.Print();
                }
            }
            catch (Exception ex) { Ui.Info(this, "ההדפסה נכשלה: " + ex.Message, MessageBoxIcon.Error); }
        }

        void Save()
        {
            using (var dlg = new SaveFileDialog { Filter = "תמונה (*.png)|*.png", FileName = "MIROPRINT-QR.png", InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory) })
            {
                if (dlg.ShowDialog(this) != DialogResult.OK) return;
                using (var sticker = Sticker()) sticker.Save(dlg.FileName, System.Drawing.Imaging.ImageFormat.Png);
                Ui.Info(this, "התמונה נשמרה: " + dlg.FileName);
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) qr?.Dispose();
            base.Dispose(disposing);
        }
    }
}

namespace MirotechMeter
{
    static class TrayPin
    {
        const string Key = @"Software\MIROPRINT";

        static bool Enabled()
        {
            try
            {
                using (var k = Registry.LocalMachine.OpenSubKey(Key))
                    return !(k?.GetValue("PinTray") is int v) || v != 0;   // default: on
            }
            catch { return true; }
        }

        /// <summary>Windows 11: mark our icon as "shown on the taskbar". Returns null if not applicable, true/false otherwise.</summary>
        public static bool? Promote()
        {
            if (!Enabled()) return null;
            try
            {
                using (var root = Registry.CurrentUser.OpenSubKey(@"Control Panel\NotifyIconSettings", true))
                {
                    if (root == null) return false;                       // Windows 10 – no such setting
                    var exe = Path.GetFileName(Application.ExecutablePath);
                    bool found = false;
                    foreach (var name in root.GetSubKeyNames())
                        using (var k = root.OpenSubKey(name, true))
                        {
                            var path = k?.GetValue("ExecutablePath") as string;
                            if (path == null || !path.EndsWith("\\" + exe, StringComparison.OrdinalIgnoreCase)) continue;
                            found = true;
                            if (k.GetValue("IsPromoted") == null) k.SetValue("IsPromoted", 1, RegistryValueKind.DWord); // respect a user's own choice
                        }
                    return found;
                }
            }
            catch (Exception ex) { Log.Write("tray pin: " + ex.Message); return false; }
        }

        /// <summary>Where we can't pin it (Windows 10), show a one-time tip.</summary>
        public static void FirstRunHint(NotifyIcon icon)
        {
            if (!Enabled()) return;
            try
            {
                using (var k = Registry.CurrentUser.CreateSubKey(Key))
                {
                    if (k.GetValue("HintShown") != null) return;
                    k.SetValue("HintShown", 1, RegistryValueKind.DWord);
                }
                icon.ShowBalloonTip(10000, "MIROPRINT פועלת", "כדי שהאייקון יופיע תמיד ליד השעון: לחצו על החץ ^ בשורת המשימות וגררו את האייקון החוצה.", ToolTipIcon.Info);
            }
            catch { }
        }
    }

    public class AboutForm : Form
    {
        public static void ShowAbout(IWin32Window owner) { using (var f = new AboutForm()) f.ShowDialog(owner); }

        AboutForm()
        {
            var st = AgentState.Load();
            var cfg = AgentConfig.Load();
            Text = "אודות MIROPRINT"; RightToLeft = RightToLeft.Yes; RightToLeftLayout = true; Font = Ui.Body;
            FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = MinimizeBox = false; StartPosition = FormStartPosition.CenterParent;
            BackColor = Color.White; ClientSize = new Size(380, 330);
            try { Icon = Ui.MakeIcon(Light.Green); } catch { }
            var logo = new PictureBox { Bounds = new Rectangle(158, 18, 64, 64), SizeMode = PictureBoxSizeMode.Zoom };
            try { logo.Image = Ui.MakeIcon(Light.Green).ToBitmap(); } catch { }
            var name = new Label { Text = "MIROPRINT", Font = new Font("Segoe UI", 20f, FontStyle.Bold), ForeColor = Ui.Navy, AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, Bounds = new Rectangle(10, 86, 360, 38), RightToLeft = RightToLeft.No };
            var by = new Label { Text = "by Mirotech", ForeColor = Color.Gray, AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, Bounds = new Rectangle(10, 122, 360, 22), RightToLeft = RightToLeft.No };
            var ver = new Label { Text = "גרסה " + Util.Version + (cfg.Offline ? " · לא מקוונת" : ""), Font = new Font("Segoe UI", 11f, FontStyle.Bold), AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, Bounds = new Rectangle(10, 152, 360, 26) };
            var info = new Label
            {
                Text = (st.Customer != "" ? "לקוח: " + st.Customer + "\n" : "") + (st.Dealer != "" ? "משכיר: " + st.Dealer + (st.DealerPhone != "" ? " · " + st.DealerPhone : "") + "\n" : "")
                    + "קוד התקנה: " + (cfg.Token.Length > 6 ? cfg.Token.Substring(0, 6) + "…" : "—"),
                ForeColor = Color.FromArgb(91, 107, 130), AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, Bounds = new Rectangle(10, 182, 360, 64),
            };
            var copy = new Label { Text = "© " + DateTime.Now.Year + " Mirotech Solutions · מירוטק פתרונות", ForeColor = Color.Gray, AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, Bounds = new Rectangle(10, 250, 360, 22) };
            var ok = new Button { Text = "סגירה", Bounds = new Rectangle(130, 284, 120, 32), DialogResult = DialogResult.OK, FlatStyle = FlatStyle.Flat };
            Controls.AddRange(new Control[] { logo, name, by, ver, info, copy, ok });
            AcceptButton = ok; CancelButton = ok;
        }
    }
}

namespace MirotechMeter
{
    public class DiagForm : Form
    {
        readonly TextBox box = new TextBox();
        readonly Label result = new Label(), advice = new Label();
        readonly Button again = new Button(), copy = new Button();
        DiagResult last;

        public static void ShowDiag(IWin32Window owner)
        {
            if (AgentConfig.Load().Offline) { Ui.Info(owner, "בגרסה הלא מקוונת אין לתוכנה חיבור לאינטרנט."); return; }
            using (var f = new DiagForm()) f.ShowDialog(owner);
        }

        DiagForm()
        {
            Text = "בדיקת חיבור לענן"; RightToLeft = RightToLeft.Yes; RightToLeftLayout = true; Font = Ui.Body;
            FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = MinimizeBox = false; StartPosition = FormStartPosition.CenterParent;
            BackColor = Color.White; ClientSize = new Size(560, 420);
            try { Icon = Ui.MakeIcon(Light.Green); } catch { }
            result.Font = Ui.Big; result.AutoSize = false; result.Bounds = new Rectangle(16, 14, 528, 30);
            advice.AutoSize = false; advice.Bounds = new Rectangle(16, 46, 528, 44); advice.ForeColor = Color.FromArgb(91, 107, 130);
            box.Multiline = true; box.ReadOnly = true; box.ScrollBars = ScrollBars.Vertical; box.Bounds = new Rectangle(16, 96, 528, 260);
            box.BackColor = Color.FromArgb(247, 249, 252); box.BorderStyle = BorderStyle.FixedSingle; box.Font = new Font("Segoe UI", 9.5f);
            again.Text = "בדיקה חוזרת"; again.Bounds = new Rectangle(424, 370, 120, 34); again.FlatStyle = FlatStyle.Flat; again.BackColor = Ui.Navy; again.ForeColor = Color.White;
            copy.Text = "העתקה (לשליחה)"; copy.Bounds = new Rectangle(290, 370, 128, 34); copy.FlatStyle = FlatStyle.Flat;
            var close = new Button { Text = "סגירה", Bounds = new Rectangle(16, 370, 100, 34), FlatStyle = FlatStyle.Flat, DialogResult = DialogResult.Cancel };
            again.Click += (s, e) => Start();
            copy.Click += (s, e) => { if (last != null) { Clipboard.SetText(last.ToText()); Ui.Info(this, "הדוח הועתק – אפשר להדביק בוואטסאפ או במייל למשכיר."); } };
            Controls.AddRange(new Control[] { result, advice, box, again, copy, close });
            CancelButton = close;
            Shown += (s, e) => Start();
        }

        void Start()
        {
            again.Enabled = copy.Enabled = false;
            result.ForeColor = Ui.Navy; result.Text = "בודק…"; advice.Text = ""; box.Text = "";
            var cfg = AgentConfig.Load();
            var st = AgentState.Load();
            var server = string.IsNullOrEmpty(st.ActiveServer) ? cfg.Server : st.ActiveServer;
            System.Threading.Tasks.Task.Run(() =>
            {
                DiagResult r;
                try { r = ConnDiag.Run(cfg, cfg.Server, true); }
                catch (Exception ex) { r = new DiagResult { Summary = "הבדיקה נכשלה: " + ex.Message, Server = cfg.Server }; }
                // primary failed but a fallback address is in use – check that one too
                if (!r.Ok && !string.Equals(server, cfg.Server, StringComparison.OrdinalIgnoreCase))
                {
                    var alt = ConnDiag.Run(cfg, server, true);
                    if (alt.Ok) { r.Summary += " · כתובת הגיבוי עובדת (" + server + ")"; r.Steps.AddRange(alt.Steps.Select(x => new DiagStep { Name = "גיבוי: " + x.Name, Ok = x.Ok, Detail = x.Detail })); }
                }
                return r;
            }).ContinueWith(t =>
            {
                if (IsDisposed) return;
                BeginInvoke((Action)(() =>
                {
                    last = t.Result;
                    result.ForeColor = last.Ok ? Color.FromArgb(21, 128, 61) : Color.FromArgb(185, 28, 28);
                    result.Text = (last.Ok ? "✔ " : "✖ ") + last.Summary;
                    advice.Text = last.Advice;
                    box.Text = string.Join(Environment.NewLine, last.Steps.Select(x => (x.Ok ? "✔  " : "✖  ") + x.Name + (string.IsNullOrEmpty(x.Detail) ? "" : "  –  " + x.Detail)))
                        + Environment.NewLine + Environment.NewLine + "שרת: " + last.Server;
                    again.Enabled = copy.Enabled = true;
                }));
            });
        }
    }
}
