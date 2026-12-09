using System;
using System.Text.RegularExpressions;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;
using SaveFileDialog = System.Windows.Forms.SaveFileDialog;
using System.Collections.Generic;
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
            icon = new NotifyIcon { Visible = true, Text = "OmniPrint" };
            var menu = new ContextMenuStrip { RightToLeft = RightToLeft.Yes };
            menu.Items.Add("פתח את OmniPrint", null, (s, e) => ShowForm());
            menu.Items.Add("סרוק מדפסות עכשיו", null, (s, e) => Ui.SendCommand("scan"));
            var qrItem = new ToolStripMenuItem("פתיחת קריאה", null, (s, e) => QrForm.ShowFor(null));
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
            var tip = "OmniPrint – " + text;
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
        public static readonly Color Navy = Color.FromArgb(19, 41, 75), Amber = Color.FromArgb(247, 128, 26);
        public static readonly Color Bg = Color.FromArgb(244, 246, 250), Ink = Color.FromArgb(15, 27, 45), Muted = Color.FromArgb(91, 107, 130), Line = Color.FromArgb(227, 232, 241);

        public static GraphicsPath Round(Rectangle r, int radius)
        {
            var p = new GraphicsPath();
            int d = Math.Max(1, Math.Min(radius * 2, Math.Min(r.Width, r.Height)));
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        /// <summary>The app logo: a white rounded square with a navy printer and the amber status light.</summary>
        public static void DrawLogo(Graphics g, Rectangle r)
        {
            float s = r.Width / 40f;
            RectangleF R(float x, float y, float w, float h) => new RectangleF(r.X + x * s, r.Y + y * s, w * s, h * s);
            using (var bg = new SolidBrush(Color.White))
            using (var path = Round(r, (int)(10 * s))) g.FillPath(bg, path);
            using (var navy = new SolidBrush(Navy))
            using (var white = new SolidBrush(Color.White))
            using (var pen = new Pen(Navy, 2 * s))
            using (var amber = new SolidBrush(Amber))
            {
                g.FillRectangle(navy, R(12, 7, 16, 9));
                g.FillRectangle(navy, R(7, 14, 26, 13));
                g.FillRectangle(white, R(12, 23, 16, 10));
                var o = R(12, 23, 16, 10); g.DrawRectangle(pen, o.X, o.Y, o.Width, o.Height);
                using (var orange = new SolidBrush(Print)) g.FillEllipse(orange, R(26.3f, 16.3f, 4.4f, 4.4f));
            }
        }
        public static readonly Font Big = new Font("Segoe UI Semibold", 13f);
        public static readonly Color Omni = Color.FromArgb(29, 111, 224), OmniLight = Color.FromArgb(77, 166, 255), Print = Color.FromArgb(247, 128, 26);

        static System.Drawing.Text.PrivateFontCollection pfc;
        static FontFamily wmFamily;
        /// <summary>Wordmark font (Poppins Bold, embedded – no installation on the customer PC).</summary>
        static FontFamily WmFamily
        {
            get
            {
                if (wmFamily != null) return wmFamily;
                try
                {
                    using (var s = System.Reflection.Assembly.GetExecutingAssembly().GetManifestResourceStream("wm-700.ttf"))
                    {
                        var bytes = new byte[s.Length]; s.Read(bytes, 0, bytes.Length);
                        var mem = Marshal.AllocCoTaskMem(bytes.Length);       // must stay allocated for the life of the process
                        Marshal.Copy(bytes, 0, mem, bytes.Length);
                        pfc = new System.Drawing.Text.PrivateFontCollection();
                        pfc.AddMemoryFont(mem, bytes.Length);
                        wmFamily = pfc.Families[0];
                    }
                }
                catch { wmFamily = new FontFamily("Segoe UI"); }
                return wmFamily;
            }
        }
        public static Font WmFont(float px)
        {
            var f = WmFamily;
            var style = f.IsStyleAvailable(FontStyle.Bold) ? FontStyle.Bold : FontStyle.Regular;
            return new Font(f, px, style, GraphicsUnit.Pixel);
        }
        /// <summary>Draws "OmniPrint" (Omni blue, Print orange). Returns the width. Pass draw=false to measure only.</summary>
        public static float DrawWordmark(Graphics g, float x, float y, float px, bool dark, bool draw = true)
        {
            var tf = g.TextRenderingHint; g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
            using (var f = WmFont(px))
            {
                var fmt = StringFormat.GenericTypographic;
                float w1 = g.MeasureString("Omni", f, PointF.Empty, fmt).Width, w2 = g.MeasureString("Print", f, PointF.Empty, fmt).Width;
                if (draw)
                {
                    using (var b1 = new SolidBrush(dark ? OmniLight : Omni)) g.DrawString("Omni", f, b1, x, y, fmt);
                    using (var b2 = new SolidBrush(Print)) g.DrawString("Print", f, b2, x + w1, y, fmt);
                }
                g.TextRenderingHint = tf;
                return w1 + w2;
            }
        }

        /// <summary>Rotating arc spinner (track + 100° arc).</summary>
        public static void Spinner(Graphics g, Rectangle r, int angle, Color arc, Color track)
        {
            var sm = g.SmoothingMode; g.SmoothingMode = SmoothingMode.AntiAlias;
            float w = Math.Max(2f, r.Width / 7f);
            var rr = new RectangleF(r.X + w / 2, r.Y + w / 2, r.Width - w, r.Height - w);
            using (var t = new Pen(track, w)) g.DrawEllipse(t, rr);
            using (var a = new Pen(arc, w) { StartCap = LineCap.Round, EndCap = LineCap.Round }) g.DrawArc(a, rr, angle, 100);
            g.SmoothingMode = sm;
        }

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
            else if (cfg.IsStation)
            {
                long fresh = Math.Max(1800, 3L * Math.Max(5, cfg.PollMinutes) * 60);
                if (Util.Now() - st.LastMainContact < fresh) { light = Light.Green; text = "מחובר לתוכנה הראשית"; }
                else if (st.CloudOk && Util.Now() - st.LastCloudContact < fresh) { light = Light.Green; text = "נשלח לענן (התוכנה הראשית לא זמינה)"; }
                else { light = Light.Red; text = "התוכנה הראשית לא נמצאה ברשת"; }
            }
            else if (cfg.Offline) { light = Light.Blue; text = "גרסה לא מקוונת"; }
            else if (st.Revoked) { light = Light.Red; text = "הרישיון בוטל"; }
            else if (st.CloudOk && Util.Now() - st.LastCloudContact < 900) { light = Light.Green; text = "מחובר לענן"; }
            else { light = Light.Red; text = "לא מחובר לענן"; }
            return st;
        }

        public static void SendCommand(string cmd)
        {
            try { Paths.Ensure(); File.WriteAllText(Path.Combine(Paths.Commands, Guid.NewGuid().ToString("N") + ".cmd"), cmd); }
            catch (Exception ex) { MessageBox.Show("לא ניתן לשלוח פקודה לשירות: " + ex.Message, "OmniPrint", MessageBoxButtons.OK, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button1, MessageBoxOptions.RtlReading | MessageBoxOptions.RightAlign); }
        }

        public static void Info(IWin32Window owner, string msg, MessageBoxIcon ic = MessageBoxIcon.Information) =>
            MessageBox.Show(owner, msg, "OmniPrint", MessageBoxButtons.OK, ic, MessageBoxDefaultButton.Button1, MessageBoxOptions.RtlReading | MessageBoxOptions.RightAlign);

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
        readonly HeaderPanel header = new HeaderPanel();
        readonly ListView list = new ListView();
        readonly DetailPanel detail = new DetailPanel();
        readonly RoundButton bRefresh, bScan, bEmail, bUpdate;
        readonly IconButton iExport, iQr, iAdd, iDiag;
        readonly Timer timer = new Timer { Interval = 1500 };
        readonly Timer spin = new Timer { Interval = 40 };
        string pending = ""; long pendingAt;
        Timer emailWait;
        string lastJson = "";
        bool loading;
        string selectedSerial;
        List<DeviceData> devices = new List<DeviceData>();

        public MainForm()
        {
            Text = "OmniPrint – קריאת מונים";
            RightToLeft = RightToLeft.Yes; RightToLeftLayout = true;
            Font = Ui.Body; BackColor = Ui.Bg;
            Size = new Size(1060, 680); MinimumSize = new Size(880, 560);
            StartPosition = FormStartPosition.CenterScreen;
            try { Icon = Ui.MakeIcon(Light.Green); } catch { }

            header.Dock = DockStyle.Top; header.Height = 116;

            // bottom action bar
            var bar = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 66, Padding = new Padding(16, 13, 16, 10), BackColor = Color.White, FlowDirection = FlowDirection.LeftToRight, WrapContents = false };
            bRefresh = RoundButton.Make("רענן מדפסות", RoundButton.Kind.Primary);
            bScan = RoundButton.Make("סריקת רשת מלאה", RoundButton.Kind.Secondary);
            bEmail = RoundButton.Make("שלח דוח למשכיר", RoundButton.Kind.Accent);
            bRefresh.Click += (s, e) => Start("upload");
            bScan.Click += (s, e) => Start("scan");
            spin.Tick += (s, e) => { header.Angle = (header.Angle + 12) % 360; header.Invalidate(); bRefresh.Angle = bScan.Angle = header.Angle; if (bRefresh.Spinning) bRefresh.Invalidate(); if (bScan.Spinning) bScan.Invalidate(); };
            bEmail.Click += SendEmail;
            bUpdate = RoundButton.Make("עדכן עכשיו לגרסה 0.00.00", RoundButton.Kind.Accent);
            bUpdate.Visible = false;
            bUpdate.Click += (s, e) =>
            {
                if (MessageBox.Show(this, "התוכנה תתעדכן לגרסה החדשה ותיפתח מחדש בעוד כדקה.\nההגדרות והרישוי נשמרים.\n\nלעדכן עכשיו?", "OmniPrint", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button1, MessageBoxOptions.RtlReading | MessageBoxOptions.RightAlign) != DialogResult.Yes) return;
                Start("update");
            };
            bar.Controls.AddRange(new Control[] { bRefresh, bScan, bEmail, bUpdate });
            var tip = new ToolTip { InitialDelay = 150, ReshowDelay = 50, AutoPopDelay = 6000 };
            iExport = header.AddIcon(IconButton.Glyph.Export, "ייצא קובץ דוח (אופליין)", tip, (s, e) => ExportFile(s, e));
            iQr = header.AddIcon(IconButton.Glyph.Qr, "פתיחת קריאה", tip, (s, e) => QrForm.ShowFor(this));
            iAdd = header.AddIcon(IconButton.Glyph.Add, "הוסף מדפסת לפי IP", tip, AddIp);
            iDiag = header.AddIcon(IconButton.Glyph.Diag, "בדיקת חיבור לענן", tip, (s, e) => DiagForm.ShowDiag(this));
            header.AddIcon(IconButton.Glyph.Settings, "הגדרות", tip, (s, e) => new SettingsForm().ShowDialog(this));
            header.AddIcon(IconButton.Glyph.About, "אודות · גרסה " + Util.Version, tip, (s, e) => AboutForm.ShowAbout(this));

            // body: printer list (right) + details (left)
            var body = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 1, Padding = new Padding(14, 14, 14, 10), BackColor = Ui.Bg };
            body.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 360));
            body.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            body.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

            var listCard = new CardPanel { Dock = DockStyle.Fill, Padding = new Padding(14, 12, 14, 12), Margin = new Padding(0, 0, 0, 0) };
            var listTitle = new Label { Text = "מדפסות ברשת", Dock = DockStyle.Top, Height = 28, Font = new Font("Segoe UI Semibold", 11.5f), ForeColor = Ui.Navy };
            var listHint = new Label { Text = "מסומנת = נקראת ונשלחת. בטלו סימון למדפסת פרטית.", Dock = DockStyle.Top, Height = 24, ForeColor = Color.FromArgb(91, 107, 130) };
            list.View = View.Details; list.CheckBoxes = true; list.FullRowSelect = true; list.MultiSelect = false; list.HideSelection = false; list.ShowItemToolTips = true;
            list.Dock = DockStyle.Fill; list.BorderStyle = BorderStyle.None; list.HeaderStyle = ColumnHeaderStyle.None; list.RightToLeftLayout = true;
            list.Font = new Font("Segoe UI", 10.5f);
            list.SmallImageList = new ImageList { ImageSize = new Size(1, 34) };
            list.Columns.Add("מדפסת", 210);
            list.Columns.Add("מצב", 100);
            list.ItemChecked += OnItemChecked;
            list.SelectedIndexChanged += (s, e) => { if (list.SelectedItems.Count > 0) { selectedSerial = list.SelectedItems[0].Tag as string; ShowDetail(); } };
            list.Resize += (s, e) => { var w = list.ClientSize.Width; if (w > 150) { list.Columns[1].Width = 104; list.Columns[0].Width = w - 108; } };
            listCard.Controls.Add(list); listCard.Controls.Add(listHint); listCard.Controls.Add(listTitle);

            detail.Dock = DockStyle.Fill; detail.Margin = new Padding(14, 0, 0, 0);
            body.Controls.Add(listCard, 0, 0);
            body.Controls.Add(detail, 1, 0);

            Controls.Add(body); Controls.Add(bar); Controls.Add(header);
            timer.Tick += (s, e) => Reload();
            timer.Start();
            Reload();
            FormClosing += (s, e) => { if (e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); } };
        }

        void Start(string cmd)
        {
            Ui.SendCommand(cmd);
            pending = cmd == "scan" ? "discover" : cmd == "update" ? "update" : "poll"; pendingAt = Util.Now();
            ApplyBusy(pending);
        }

        void ApplyBusy(string busy)
        {
            bool on = busy != "";
            header.Busy = busy == "discover" ? "סורק את כל הרשת…" : busy == "poll" ? "קורא נתונים מהמדפסות…" : busy == "update" ? "מתעדכן לגרסה חדשה…" : "";
            bUpdate.Spinning = busy == "update"; bUpdate.Enabled = busy != "update";
            bRefresh.Spinning = busy == "poll"; bScan.Spinning = busy == "discover";
            bRefresh.Text = busy == "poll" ? "מרענן…" : AgentConfig.Load().IsStation ? "קרא מדפסות USB" : "רענן מדפסות";
            bScan.Text = busy == "discover" ? "סורק רשת…" : "סריקת רשת מלאה";
            bRefresh.Enabled = bScan.Enabled = !on;
            if (on && !spin.Enabled) spin.Start();
            if (!on && spin.Enabled) { spin.Stop(); header.Invalidate(); }
        }

        void Reload()
        {
            var st = Ui.Status(out var light, out var text);
            // engine reports what it is doing; a just-clicked command counts as busy until the engine picks it up (max 30s)
            var busy = st.Busy ?? "";
            if (busy != "" && Util.Now() - st.BusySince > 900) busy = "";       // stale flag (service stopped mid-scan)
            if (busy == "" && pending != "")
            {
                if (st.LastScan >= pendingAt || Util.Now() - pendingAt > 30) pending = "";
                else busy = pending;
            }
            else if (busy != "") pending = "";
            ApplyBusy(busy);
            var cfg = AgentConfig.Load();
            header.Light = light;
            header.StatusText = text;
            header.Error = st.Error != "" && light == Light.Red ? st.Error : "";
            header.Line1 = cfg.IsStation ? "תחנת USB · מעבירה את מוני מדפסות ה-USB אל: " + (st.MainName != "" ? st.MainName + (st.MainIp != "" ? " (" + st.MainIp + ")" : "") : "מחפשת את התוכנה הראשית ברשת…")
                : cfg.Offline ? "גרסה לא מקוונת – אין לתוכנה תקשורת לאינטרנט. להעברת נתונים: \"ייצא קובץ דוח\"."
                : $"לקוח: {(st.Customer == "" ? "—" : st.Customer)}   ·   משכיר: {(st.Dealer == "" ? "—" : st.Dealer)}{(st.DealerPhone != "" ? " (" + st.DealerPhone + ")" : "")}";
            header.Line2 = cfg.IsStation ? $"קריאה אחרונה: {Ui.Ago(st.LastScan)}   ·   העברה אחרונה: {Ui.Ago(st.LastMainContact)}" : $"סריקה אחרונה: {Ui.Ago(st.LastScan)}" + (cfg.Offline ? "" : $"   ·   עדכון ענן: {Ui.Ago(st.LastCloudContact)}" + (st.Queued > 0 ? $"   ·   ממתינים לשליחה: {st.Queued}" : ""));
            header.Invalidate();
            bEmail.Visible = !cfg.Offline && !cfg.IsStation;
            bScan.Visible = !cfg.IsStation;
            if (!bRefresh.Spinning) bRefresh.Text = cfg.IsStation ? "קרא מדפסות USB" : "רענן מדפסות";
            bool upd = !cfg.Offline && Updater.IsNewer(st.LatestVersion) && st.UpdateUrl != "";
            if (upd) { var t = "עדכן עכשיו לגרסה " + st.LatestVersion; if (bUpdate.Text != t && (st.Busy ?? "") != "update") bUpdate.Text = t; }
            bUpdate.Visible = upd || (st.Busy ?? "") == "update";
            bool qrOn = QrForm.Available() && !cfg.IsStation, diagOn = !cfg.Offline && !cfg.IsStation;
            if (iQr.Hidden == qrOn || iDiag.Hidden == diagOn) { iQr.Hidden = !qrOn; iDiag.Hidden = !diagOn; header.PerformLayout(); }

            var json = JsonConvert.SerializeObject(st.Devices) + string.Join(",", cfg.Excluded ?? new List<string>());
            if (json == lastJson) return;
            lastJson = json;
            var excluded = new HashSet<string>(cfg.Excluded ?? new List<string>(), StringComparer.OrdinalIgnoreCase);
            devices = st.Devices.OrderBy(d => excluded.Contains(d.serial ?? "")).ThenBy(d => d.ip).ToList();
            loading = true;
            list.BeginUpdate();
            list.Items.Clear();
            foreach (var d in devices)
            {
                bool off = excluded.Contains(d.serial ?? "");
                var (stText, stColor) = off ? ("פרטית", Color.Gray) : DetailPanel.StatusOf(d);
                var it = new ListViewItem(new[] { $"{d.manufacturer} {d.model}".Trim(), stText }) { Tag = d.serial, Checked = !off, UseItemStyleForSubItems = false };
                it.ForeColor = off ? Color.Gray : Ui.Ink;
                it.SubItems[1].ForeColor = stColor;
                var why = off ? "" : DetailPanel.Problems(d);
                it.ToolTipText = d.ip + " · " + d.serial + (why != "" ? "\n" + why : "");
                list.Items.Add(it);
            }
            if (devices.Count == 0)
                list.Items.Add(new ListViewItem(new[] { st.LastScan == 0 ? "מחפש מדפסות ברשת…" : "לא נמצאו מדפסות", "" }) { ForeColor = Color.Gray });
            var sel = list.Items.Cast<ListViewItem>().FirstOrDefault(i => (i.Tag as string) != null && (i.Tag as string) == selectedSerial)
                      ?? list.Items.Cast<ListViewItem>().FirstOrDefault(i => i.Tag != null);
            if (sel != null) { sel.Selected = true; selectedSerial = sel.Tag as string; }
            list.EndUpdate();
            loading = false;
            ShowDetail();
        }

        void ShowDetail()
        {
            var cfg = AgentConfig.Load();
            detail.Device = devices.FirstOrDefault(d => d.serial == selectedSerial);
            detail.Excluded = detail.Device != null && (cfg.Excluded ?? new List<string>()).Contains(detail.Device.serial, StringComparer.OrdinalIgnoreCase);
            detail.Invalidate();
        }

        void OnItemChecked(object sender, ItemCheckedEventArgs e)
        {
            if (loading || !(e.Item.Tag is string serial)) return;
            try
            {
                var cfg = AgentConfig.Load();
                if (cfg.Excluded == null) cfg.Excluded = new List<string>();
                cfg.Excluded.RemoveAll(x => string.Equals(x, serial, StringComparison.OrdinalIgnoreCase));
                if (!e.Item.Checked) cfg.Excluded.Add(serial);
                cfg.Save();
                Ui.SendCommand("upload");
                e.Item.ForeColor = e.Item.Checked ? Ui.Ink : Color.Gray;
                e.Item.SubItems[1].Text = e.Item.Checked ? "מתעדכן…" : "פרטית";
                e.Item.SubItems[1].ForeColor = Color.Gray;
                if (serial == selectedSerial) ShowDetail();
            }
            catch (Exception ex) { Ui.Info(this, "שמירה נכשלה: " + ex.Message, MessageBoxIcon.Error); }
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
                else if (MessageBox.Show(this, "לא ניתן לשלוח כרגע (אין חיבור לאינטרנט?).\nלהפיק קובץ דוח ולשלוח אותו ידנית?", "OmniPrint", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button1, MessageBoxOptions.RtlReading | MessageBoxOptions.RightAlign) == DialogResult.Yes)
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
                InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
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

    /// <summary>Navy header band: logo, wordmark, status pill and two info lines.</summary>
    public class HeaderPanel : Panel
    {
        public Light Light = Light.Gray;
        public string StatusText = "", Error = "", Line1 = "", Line2 = "", Busy = "";
        public int Angle;
        static readonly Font Small = new Font("Segoe UI", 9.5f);
        static readonly Font Pill = new Font("Segoe UI Semibold", 10f);
        public HeaderPanel() { DoubleBuffered = true; ResizeRedraw = true; BackColor = Ui.Navy; }
        readonly List<IconButton> icons = new List<IconButton>();
        int iconsRight = 0;

        public IconButton AddIcon(IconButton.Glyph glyph, string tipText, ToolTip tip, EventHandler click)
        {
            var b = new IconButton { G = glyph, Size = new Size(38, 38) };
            b.AccessibleName = tipText;
            tip.SetToolTip(b, tipText);
            b.Click += click;
            icons.Add(b); Controls.Add(b);
            PerformLayout();
            return b;
        }
        protected override void OnLayout(LayoutEventArgs e)
        {
            base.OnLayout(e);
            int x = 18;
            foreach (var b in icons) { b.Visible = !b.Hidden; if (b.Hidden) continue; b.Location = new Point(x, 66); x += 44; }
            iconsRight = x;
            Invalidate();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias; g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
            using (var lg = new LinearGradientBrush(ClientRectangle, Ui.Navy, Color.FromArgb(31, 64, 112), 0f)) g.FillRectangle(lg, ClientRectangle);
            using (var amber = new SolidBrush(Ui.Amber)) g.FillRectangle(amber, 0, Height - 4, Width, 4);
            int W = Width;
            // logo + wordmark at the right (RTL)
            Ui.DrawLogo(g, new Rectangle(W - 70, 18, 48, 48));
            float ww = Ui.DrawWordmark(g, 0, 0, 30, true, false);
            float x = W - 84 - ww;
            Ui.DrawWordmark(g, x, 18, 30, true);
            using (var byF = new Font("Segoe UI", 8.5f)) using (var byB = new SolidBrush(Color.FromArgb(150, 170, 200))) g.DrawString("by mirotech", byF, byB, x + 1, 52);
            var rtl = new StringFormat(StringFormatFlags.DirectionRightToLeft);
            using (var soft = new SolidBrush(Color.FromArgb(200, 214, 235)))
            {
                float lx = iconsRight + 12;
                g.DrawString(Line1, Small, soft, new RectangleF(lx, 74, W - 16 - lx, 18), rtl);
                g.DrawString(Line2, Small, soft, new RectangleF(lx, 91, W - 16 - lx, 18), rtl);
            }
            // status pill at the left (spinner while scanning)
            var txt = Busy != "" ? Busy : StatusText + (Error != "" ? " · " + Error : "");
            if (txt.Length > 70) txt = txt.Substring(0, 70) + "…";
            var ts = g.MeasureString(txt, Pill);
            var pill = new Rectangle(18, 16, (int)ts.Width + 46, 34);
            var c = Ui.ColorOf(Light);
            using (var p = Ui.Round(pill, 17))
            using (var b = new SolidBrush(Color.FromArgb(40, 255, 255, 255)))
            using (var pen = new Pen(Color.FromArgb(90, 255, 255, 255))) { g.FillPath(b, p); g.DrawPath(pen, p); }
            if (Busy != "") Ui.Spinner(g, new Rectangle(pill.Right - 31, pill.Y + 8, 18, 18), Angle, Ui.Amber, Color.FromArgb(60, 255, 255, 255));
            else
            {
                using (var glow = new SolidBrush(Color.FromArgb(70, c))) g.FillEllipse(glow, pill.Right - 31, pill.Y + 8, 18, 18);
                using (var dot = new SolidBrush(c)) g.FillEllipse(dot, pill.Right - 27, pill.Y + 12, 10, 10);
            }
            using (var white = new SolidBrush(Color.White)) g.DrawString(txt, Pill, white, new RectangleF(pill.X + 10, pill.Y + 7, pill.Width - 42, 22), rtl);
        }
    }

    /// <summary>Owner-drawn rounded button.</summary>
    public class RoundButton : Button
    {
        public enum Kind { Primary, Accent, Secondary }
        public Kind Style;
        public bool Spinning; public int Angle;
        bool hover, down;
        public static RoundButton Make(string text, Kind k)
        {
            var b = new RoundButton { Text = text, Style = k, Height = 40, AutoSize = false, Margin = new Padding(0, 0, 8, 0), Cursor = Cursors.Hand };
            using (var g = b.CreateGraphics()) b.Width = (int)g.MeasureString(text, b.Font).Width + 56;
            return b;
        }
        public RoundButton()
        {
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.SupportsTransparentBackColor, true);
            FlatStyle = FlatStyle.Flat; FlatAppearance.BorderSize = 0; BackColor = Color.Transparent;
            Font = new Font("Segoe UI Semibold", 9.75f);
        }
        protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hover = false; down = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { down = true; Invalidate(); base.OnMouseDown(e); }
        protected override void OnMouseUp(MouseEventArgs e) { down = false; Invalidate(); base.OnMouseUp(e); }
        protected override void OnEnabledChanged(EventArgs e) { Invalidate(); base.OnEnabledChanged(e); }
        protected override void OnTextChanged(EventArgs e) { Invalidate(); base.OnTextChanged(e); }
        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Parent?.BackColor ?? Color.White);
            Color fill, fore, border;
            switch (Style)
            {
                case Kind.Primary: fill = Ui.Navy; fore = Color.White; border = Ui.Navy; break;
                case Kind.Accent: fill = Ui.Amber; fore = Ui.Navy; border = Ui.Amber; break;
                default: fill = Color.White; fore = Ui.Navy; border = Color.FromArgb(203, 213, 228); break;
            }
            if (!Enabled && Spinning) { fore = Style == Kind.Secondary ? Ui.Navy : fore; }
            else if (!Enabled) { fill = Color.FromArgb(226, 231, 238); fore = Color.FromArgb(140, 150, 165); border = fill; }
            else if (down) fill = ControlPaint.Dark(fill, 0.08f);
            else if (hover) fill = Style == Kind.Secondary ? Color.FromArgb(238, 243, 251) : ControlPaint.Light(fill, 0.15f);
            var r = new Rectangle(0, 0, Width - 1, Height - 1);
            using (var p = Ui.Round(r, 10))
            using (var b = new SolidBrush(fill))
            using (var pen = new Pen(hover && Style == Kind.Secondary && Enabled ? Ui.Navy : border)) { g.FillPath(b, p); g.DrawPath(pen, p); }
            var tr = r;
            if (Spinning)
            {
                Ui.Spinner(g, new Rectangle(r.Right - 30, r.Y + (r.Height - 16) / 2, 16, 16), Angle, Style == Kind.Primary ? Ui.Amber : Ui.Navy, Color.FromArgb(50, fore));
                tr = new Rectangle(r.X, r.Y, r.Width - 22, r.Height);
            }
            TextRenderer.DrawText(g, Text, Font, tr, fore, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.RightToLeft);
            if (Focused && ShowFocusCues) using (var p = Ui.Round(Rectangle.Inflate(r, -3, -3), 8)) using (var pen = new Pen(Color.FromArgb(120, Ui.Amber), 2)) g.DrawPath(pen, p);
        }
    }

    /// <summary>Round header icon button with a drawn glyph and a tooltip.</summary>
    public class IconButton : Control
    {
        public enum Glyph { Export, Qr, Add, Diag, Settings, About }
        public Glyph G;
        public bool Hidden;
        bool hover, down;
        public IconButton()
        {
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.SupportsTransparentBackColor | ControlStyles.ResizeRedraw, true);
            BackColor = Color.Transparent; Cursor = Cursors.Hand; TabStop = true;
        }
        protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hover = down = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { down = true; Invalidate(); base.OnMouseDown(e); }
        protected override void OnMouseUp(MouseEventArgs e) { down = false; Invalidate(); base.OnMouseUp(e); }
        protected override void OnKeyDown(KeyEventArgs e) { if (e.KeyCode == Keys.Enter || e.KeyCode == Keys.Space) OnClick(EventArgs.Empty); base.OnKeyDown(e); }
        protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
        protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias;
            var r = new Rectangle(1, 1, Width - 3, Height - 3);
            using (var b = new SolidBrush(down ? Color.FromArgb(70, 255, 255, 255) : hover ? Ui.Amber : Color.FromArgb(32, 255, 255, 255)))
                g.FillEllipse(b, r);
            using (var pen = new Pen(Focused ? Ui.Amber : Color.FromArgb(70, 255, 255, 255), Focused ? 2f : 1f)) g.DrawEllipse(pen, r);
            var ink = hover ? Ui.Navy : Color.White;
            float cx = Width / 2f, cy = Height / 2f;
            using (var pen = new Pen(ink, 1.8f) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round })
            using (var br = new SolidBrush(ink))
            {
                switch (G)
                {
                    case Glyph.Export: // tray + arrow down
                        g.DrawLine(pen, cx, cy - 8, cx, cy + 3);
                        g.DrawLines(pen, new[] { new PointF(cx - 4, cy - 1), new PointF(cx, cy + 3), new PointF(cx + 4, cy - 1) });
                        g.DrawLines(pen, new[] { new PointF(cx - 8, cy + 2), new PointF(cx - 8, cy + 8), new PointF(cx + 8, cy + 8), new PointF(cx + 8, cy + 2) });
                        break;
                    case Glyph.Qr:
                        foreach (var (x, y) in new[] { (-8f, -8f), (2f, -8f), (-8f, 2f) })
                        { g.DrawRectangle(pen, cx + x, cy + y, 6, 6); g.FillRectangle(br, cx + x + 2, cy + y + 2, 2.4f, 2.4f); }
                        g.FillRectangle(br, cx + 2, cy + 2, 2.5f, 2.5f); g.FillRectangle(br, cx + 5.5f, cy + 5.5f, 2.5f, 2.5f);
                        g.FillRectangle(br, cx + 5.5f, cy + 2, 2.5f, 2.5f); g.FillRectangle(br, cx + 2, cy + 5.5f, 2.5f, 2.5f);
                        break;
                    case Glyph.Add: // printer + plus
                        g.DrawRectangle(pen, cx - 6, cy - 9, 9, 4);
                        g.DrawRectangle(pen, cx - 9, cy - 5, 15, 8);
                        g.DrawRectangle(pen, cx - 6, cy + 1, 9, 5);
                        g.FillEllipse(br, cx + 3, cy + 1, 9, 9);
                        using (var p2 = new Pen(hover ? Ui.Amber : Ui.Navy, 1.6f)) { g.DrawLine(p2, cx + 7.5f, cy + 3, cx + 7.5f, cy + 8); g.DrawLine(p2, cx + 5, cy + 5.5f, cx + 10, cy + 5.5f); }
                        break;
                    case Glyph.Diag: // pulse line
                        g.DrawLines(pen, new[] { new PointF(cx - 9, cy), new PointF(cx - 4, cy), new PointF(cx - 2, cy - 6), new PointF(cx + 1, cy + 7), new PointF(cx + 4, cy - 2), new PointF(cx + 5.5f, cy), new PointF(cx + 9, cy) });
                        break;
                    case Glyph.Settings: // gear
                        for (int i = 0; i < 8; i++)
                        {
                            double a = i * Math.PI / 4;
                            g.DrawLine(pen, cx + (float)Math.Cos(a) * 6.5f, cy + (float)Math.Sin(a) * 6.5f, cx + (float)Math.Cos(a) * 9f, cy + (float)Math.Sin(a) * 9f);
                        }
                        g.DrawEllipse(pen, cx - 6.5f, cy - 6.5f, 13, 13);
                        g.DrawEllipse(pen, cx - 2.5f, cy - 2.5f, 5, 5);
                        break;
                    case Glyph.About: // i
                        g.FillEllipse(br, cx - 1.4f, cy - 8, 2.8f, 2.8f);
                        g.DrawLine(pen, cx, cy - 2, cx, cy + 7);
                        g.DrawLine(pen, cx - 2.5f, cy - 2, cx, cy - 2);
                        g.DrawLine(pen, cx - 3, cy + 7, cx + 3, cy + 7);
                        break;
                }
            }
        }
    }

    /// <summary>White rounded card container.</summary>
    public class CardPanel : Panel
    {
        public CardPanel() { DoubleBuffered = true; ResizeRedraw = true; BackColor = Color.White; }
        protected override void OnPaintBackground(PaintEventArgs e)
        {
            var g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Parent?.BackColor ?? Ui.Bg);
            using (var p = Ui.Round(new Rectangle(0, 0, Width - 1, Height - 1), 14))
            using (var b = new SolidBrush(Color.White)) using (var pen = new Pen(Ui.Line)) { g.FillPath(b, p); g.DrawPath(pen, p); }
        }
    }

    /// <summary>Left side: drawn printer, status pill, toner cartridges, counters and other supplies.</summary>
    public class DetailPanel : Panel
    {
        public DeviceData Device;
        public bool Excluded;
        static readonly Font Title = new Font("Segoe UI", 15f, FontStyle.Bold);
        static readonly Font Sub = new Font("Segoe UI", 9.5f);
        static readonly Font Lbl = new Font("Segoe UI Semibold", 9.5f);
        static readonly Font NumF = new Font("Segoe UI", 15f, FontStyle.Bold);
        static readonly Font Sec = new Font("Segoe UI Semibold", 10.5f);
        static readonly Color Green = Color.FromArgb(22, 163, 74), Red = Color.FromArgb(220, 38, 38), Orange = Color.FromArgb(217, 119, 6), Gray = Color.FromArgb(120, 130, 145);

        public DetailPanel() { DoubleBuffered = true; ResizeRedraw = true; BackColor = Ui.Bg; }

        public static (string, Color) StatusOf(DeviceData d)
        {
            if (d == null) return ("", Gray);
            if (!d.reachable) return ("לא מגיב", Gray);
            var e = d.errors ?? new List<string>();
            if (e.Contains("jammed")) return ("תקיעת נייר", Red);
            if (e.Contains("doorOpen")) return ("דלת פתוחה", Red);
            if (e.Contains("noToner")) return ("נגמר טונר", Red);
            if (RealService(d)) return ("נדרש שירות", Red);
            if (e.Contains("lowToner") || Toners(d).Any(s => s.pct.HasValue && s.pct <= 10)) return ("טונר נמוך", Orange);
            if (e.Contains("offline")) return ("לא מקוונת", Gray);
            return ("תקינה", Green);   // paper empty / low is the customer's business – not shown as a fault
        }

        // paper tray empty / low (Printer-MIB alert codes 807/808, or "other" in the input group)
        static bool IsPaper(AlertRow a) => a.code == 807 || a.code == 808 || (a.group == 8 && a.code == 13);
        static List<AlertRow> RealAlerts(DeviceData d) =>
            (d.alerts ?? new List<AlertRow>()).Where(a => !IsPaper(a) && a.sev >= 3).ToList();
        // many copiers (e.g. Konica Minolta) raise "service requested" just because a tray is empty
        static bool RealService(DeviceData d)
        {
            if (!(d.errors ?? new List<string>()).Contains("serviceRequested")) return false;
            var all = d.alerts ?? new List<AlertRow>();
            return all.Count == 0 || RealAlerts(d).Count > 0;
        }
        /// <summary>Plain-Hebrew description of what is actually wrong (empty when nothing).</summary>
        public static string Problems(DeviceData d)
        {
            if (d == null || !d.reachable) return "";
            var list = new List<string>();
            foreach (var a in RealAlerts(d))
            {
                string t;
                switch (a.code)
                {
                    case 8: t = "תקיעת נייר"; break;
                    case 3: case 5: case 501: t = "דלת / מכסה פתוחים"; break;
                    case 1101: case 1102: t = "טונר נגמר"; break;
                    case 1104: case 1105: t = "טונר נמוך"; break;
                    case 1115: t = "מחסנית טונר חסרה"; break;
                    case 1107: case 1108: t = "מיכל פסולת כמעט מלא"; break;
                    case 1109: case 1110: t = "מיכל פסולת מלא"; break;
                    case 1111: t = "תוף קרוב לסוף חיים"; break;
                    case 1112: t = "תוף בסוף חיים"; break;
                    case 903: t = "מגש היציאה מלא"; break;
                    default: t = string.IsNullOrWhiteSpace(a.desc) ? "קוד " + a.code : a.desc.Trim(); break;
                }
                if (!list.Contains(t)) list.Add(t);
            }
            var e = d.errors ?? new List<string>();
            if (e.Contains("jammed") && !list.Contains("תקיעת נייר")) list.Add("תקיעת נייר");
            if (e.Contains("doorOpen") && !list.Contains("דלת / מכסה פתוחים")) list.Add("דלת / מכסה פתוחים");
            if (list.Count == 0 && RealService(d)) list.Add("המכונה מבקשת טכנאי (ללא פירוט)");
            return string.Join(" · ", list.Take(4));
        }

        static bool IsToner(Supply s) => s.type == 3 || s.type == 5 || s.type == 6 || s.type == 21
            || ((s.type == 1 || s.type == 2) && (s.name ?? "").ToLower().Contains("toner") && !Regex.IsMatch((s.name ?? "").ToLower(), "waste|filter|box"));
        static List<Supply> Toners(DeviceData d) => (d.supplies ?? new List<Supply>()).Where(IsToner).ToList();

        static (Color, string) Tint(Supply s)
        {
            var n = ((s.color ?? "") + " " + (s.name ?? "")).ToLower();
            if (n.Contains("cyan")) return (Color.FromArgb(6, 182, 212), "ציאן");
            if (n.Contains("magenta")) return (Color.FromArgb(214, 36, 159), "מג'נטה");
            if (n.Contains("yellow")) return (Color.FromArgb(234, 179, 8), "צהוב");
            return (Color.FromArgb(34, 34, 34), "שחור");
        }
        static string PartName(Supply s)
        {
            var n = (s.name ?? "").ToLower();
            string baseName = s.type == 4 || n.Contains("waste") ? "מיכל טונר פסולת"
                : s.type == 9 || n.Contains("drum") || n.Contains("opc") || n.Contains("photoconductor") ? "תוף"
                : s.type == 10 || n.Contains("developer") ? "דבלופר"
                : s.type == 15 || n.Contains("fuser") ? "יחידת קיבוע (Fuser)"
                : s.type == 20 || n.Contains("transfer") || n.Contains("belt") ? "יחידת העברה"
                : s.type == 18 || n.Contains("clean") ? "יחידת ניקוי"
                : s.name;
            if (s.type == 4 || baseName == s.name) return baseName;
            var c = ((s.color ?? "") + " " + n).ToLower();
            return baseName + (c.Contains("cyan") ? " ציאן" : c.Contains("magenta") ? " מג'נטה" : c.Contains("yellow") ? " צהוב" : c.Contains("black") ? " שחור" : "");
        }
        static int Order(Supply s) { var n = ((s.color ?? "") + " " + (s.name ?? "")).ToLower(); return n.Contains("cyan") ? 1 : n.Contains("magenta") ? 2 : n.Contains("yellow") ? 3 : 0; }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias; g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
            var card = new Rectangle(0, 0, Width - 1, Height - 1);
            using (var p = Ui.Round(card, 14)) using (var b = new SolidBrush(Color.White)) using (var pen = new Pen(Ui.Line)) { g.FillPath(b, p); g.DrawPath(pen, p); }
            var rtl = new StringFormat(StringFormatFlags.DirectionRightToLeft);
            var d = Device;
            if (d == null)
            {
                using (var b = new SolidBrush(Ui.Muted)) g.DrawString("בחרו מדפסת מהרשימה כדי לראות טונרים, מונים ומצב.", Sec, b, new RectangleF(24, Height / 2 - 12, Width - 48, 30), new StringFormat { Alignment = StringAlignment.Center });
                return;
            }
            int W = Width, pad = 24;
            var (stText, stColor) = Excluded ? ("פרטית", Gray) : StatusOf(d);

            // header texts (right side)
            using (var ink = new SolidBrush(Ui.Ink)) g.DrawString($"{d.manufacturer} {d.model}".Trim(), Title, ink, new RectangleF(pad, 18, W - 2 * pad, 32), rtl);
            using (var mu = new SolidBrush(Ui.Muted)) g.DrawString($"IP {d.ip}   ·   מס' סידורי {d.serial}" + (string.IsNullOrEmpty(d.location) ? "" : "   ·   " + d.location), Sub, mu, new RectangleF(pad, 52, W - 2 * pad, 20), rtl);

            // status pill under the name line (right), with the actual problem written next to it
            var sz = g.MeasureString(stText, Lbl);
            var pill = new Rectangle(W - pad - ((int)sz.Width + 36), 78, (int)sz.Width + 36, 28);
            using (var p = Ui.Round(pill, 14)) using (var b = new SolidBrush(Color.FromArgb(30, stColor))) g.FillPath(b, p);
            using (var b = new SolidBrush(stColor)) { g.FillEllipse(b, pill.Right - 20, pill.Y + 9, 10, 10); g.DrawString(stText, Lbl, b, new RectangleF(pill.X + 6, pill.Y + 4, pill.Width - 28, 22), rtl); }
            var why = Excluded ? "" : Problems(d);
            if (why != "")
                using (var b = new SolidBrush(stColor)) g.DrawString(why, Sub, b, new RectangleF(pad, pill.Y + 5, pill.X - pad - 10, 20), new StringFormat(StringFormatFlags.DirectionRightToLeft | StringFormatFlags.NoWrap) { Trimming = StringTrimming.EllipsisCharacter });

            int top = 118;
            // printer illustration (right) + toner cartridges (left of it)
            var pr = new Rectangle(W - pad - 170, top + 6, 170, 150);
            DrawPrinter(g, pr, stColor, d.is_color);

            var toners = Toners(d).OrderBy(Order).ToList();
            int area = W - 2 * pad - 200;
            using (var b = new SolidBrush(Ui.Ink)) g.DrawString("רמות טונר", Sec, b, new RectangleF(pad, top, area, 22), rtl);
            if (toners.Count == 0)
                using (var b = new SolidBrush(Ui.Muted)) g.DrawString("המדפסת לא מדווחת רמות טונר.", Sub, b, new RectangleF(pad, top + 40, area, 22), rtl);
            int cw = 54, gap = 26, ch = 120;
            int startX = pad + area - cw;          // first (black) cartridge rightmost
            for (int i = 0; i < toners.Count && i < 6; i++)
            {
                var s = toners[i]; var (col, heb) = Tint(s);
                int x = startX - i * (cw + gap), y = top + 30;
                if (x < pad) break;
                var outer = new Rectangle(x, y, cw, ch);
                using (var p = Ui.Round(outer, 10)) using (var b = new SolidBrush(Color.FromArgb(241, 244, 248))) using (var pen = new Pen(Ui.Line)) { g.FillPath(b, p); g.DrawPath(pen, p); }
                int pct = s.pct ?? -1;
                if (pct >= 0)
                {
                    int fh = (int)Math.Round((ch - 8) * Math.Min(100, pct) / 100.0);
                    if (fh > 0)
                    {
                        var fr = new Rectangle(x + 4, y + ch - 4 - fh, cw - 8, fh);
                        using (var p = Ui.Round(fr, 7)) using (var lg = new LinearGradientBrush(new Rectangle(fr.X - 1, fr.Y - 1, fr.Width + 2, fr.Height + 2), ControlPaint.Light(col, 0.35f), col, 0f)) g.FillPath(lg, p);
                    }
                }
                var pctText = pct >= 0 ? pct + "%" : "?";
                var pctColor = pct >= 0 && pct <= 10 ? Red : Ui.Ink;
                using (var b = new SolidBrush(pctColor)) g.DrawString(pctText, Lbl, b, new RectangleF(x - 10, y + ch + 4, cw + 20, 20), new StringFormat { Alignment = StringAlignment.Center });
                using (var b = new SolidBrush(Ui.Muted)) g.DrawString(heb, Sub, b, new RectangleF(x - 10, y + ch + 22, cw + 20, 20), new StringFormat { Alignment = StringAlignment.Center });
                if (pct >= 0 && pct <= 10) using (var b = new SolidBrush(Red)) g.FillEllipse(b, x + cw - 12, y - 4, 14, 14);
            }

            // counters
            int cy = top + 200;
            using (var b = new SolidBrush(Ui.Ink)) g.DrawString("מונים", Sec, b, new RectangleF(pad, cy, W - 2 * pad, 22), rtl);
            var tiles = new List<(string, long?, Color)> { ("מונה כולל", d.counters?.total, Ui.Navy), ("שחור-לבן", d.counters?.bw, Color.FromArgb(55, 65, 81)) };
            if (d.is_color || (d.counters?.color ?? 0) > 0) tiles.Add(("צבע", d.counters?.color, Color.FromArgb(214, 36, 159)));
            if ((d.counters?.large ?? 0) > 0) tiles.Add(("A3", d.counters?.large, Color.FromArgb(37, 99, 235)));
            int tw = Math.Min(190, (W - 2 * pad - (tiles.Count - 1) * 12) / tiles.Count), th = 66;
            for (int i = 0; i < tiles.Count; i++)
            {
                var (name, val, col) = tiles[i];
                var r = new Rectangle(W - pad - (i + 1) * tw - i * 12, cy + 28, tw, th);
                using (var p = Ui.Round(r, 10)) using (var b = new SolidBrush(Color.FromArgb(246, 248, 251))) using (var pen = new Pen(Ui.Line)) { g.FillPath(b, p); g.DrawPath(pen, p); }
                using (var b = new SolidBrush(col)) g.FillRectangle(b, r.Right - 5, r.Y + 12, 4, r.Height - 24);
                using (var b = new SolidBrush(Ui.Muted)) g.DrawString(name, Sub, b, new RectangleF(r.X + 8, r.Y + 8, r.Width - 20, 20), rtl);
                using (var b = new SolidBrush(Ui.Ink)) g.DrawString(val.HasValue ? val.Value.ToString("N0") : "—", NumF, b, new RectangleF(r.X + 8, r.Y + 28, r.Width - 20, 32), rtl);
            }

            // other supplies
            var others = (d.supplies ?? new List<Supply>()).Where(s => !IsToner(s) && (s.pct.HasValue || (s.type == 4 && s.level == -3))).OrderBy(s => s.type).ThenBy(Order).Take(6).ToList();
            int oy = cy + 28 + th + 18;
            if (others.Count > 0 && oy + 40 < Height)
            {
                using (var b = new SolidBrush(Ui.Ink)) g.DrawString("תופים, יחידות ומיכל פסולת", Sec, b, new RectangleF(pad, oy, W - 2 * pad, 22), rtl);
                oy += 28;
                foreach (var s in others)
                {
                    if (oy + 20 > Height - 10) break;
                    var n = (s.name ?? "").ToLower();
                    bool waste = s.type == 4 || n.Contains("waste");
                    string heb = PartName(s);
                    bool unknownOk = !s.pct.HasValue;   // waste box that only says "not full" (level -3)
                    int pct = unknownOk ? 100 : Math.Max(0, Math.Min(100, s.pct.Value));
                    // Printer-MIB: parts report life left; the waste box reports free space left – low is bad for both
                    var col = pct <= 10 ? Red : pct <= 25 ? Orange : Color.FromArgb(59, 111, 182);
                    int labelW = 170, barW = W - 2 * pad - labelW - 110;
                    using (var b = new SolidBrush(Ui.Ink)) g.DrawString(heb, Sub, b, new RectangleF(W - pad - labelW, oy, labelW, 20), rtl);
                    var bar = new Rectangle(pad + 100, oy + 5, barW, 10);
                    using (var p = Ui.Round(bar, 5)) using (var b = new SolidBrush(Color.FromArgb(234, 238, 244))) g.FillPath(b, p);
                    int fw = (int)(barW * pct / 100.0);
                    if (fw > 6 && !unknownOk) using (var p = Ui.Round(new Rectangle(bar.Right - fw, bar.Y, fw, bar.Height), 5)) using (var b = new SolidBrush(col)) g.FillPath(b, p);
                    using (var b = new SolidBrush(pct <= 10 ? Red : Ui.Muted)) g.DrawString(unknownOk ? "לא מלא" : waste ? pct + "% פנוי" : pct + "%", Sub, b, new RectangleF(pad, oy, 95, 20), rtl);
                    oy += 26;
                }
            }

            if (Excluded)
            {
                using (var veil = new SolidBrush(Color.FromArgb(200, 255, 255, 255))) using (var p = Ui.Round(new Rectangle(1, 80, W - 3, Height - 82), 14)) g.FillPath(veil, p);
                var box = new Rectangle(W / 2 - 210, Height / 2 - 40, 420, 80);
                using (var p = Ui.Round(box, 14)) using (var b = new SolidBrush(Ui.Navy)) g.FillPath(b, p);
                using (var b = new SolidBrush(Color.White))
                    g.DrawString("מדפסת פרטית – לא נקראת ולא נשלחת\nסמנו אותה ברשימה כדי לחזור לקרוא אותה", Lbl, b, box, new StringFormat(StringFormatFlags.DirectionRightToLeft) { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center });
            }
        }

        static void DrawPrinter(Graphics g, Rectangle r, Color led, bool color)
        {
            float s = r.Width / 170f;
            Rectangle R(float x, float y, float w, float h) => new Rectangle((int)(r.X + x * s), (int)(r.Y + y * s), (int)(w * s), (int)(h * s));
            // shadow
            using (var b = new SolidBrush(Color.FromArgb(25, 0, 0, 0))) g.FillEllipse(b, R(12, 134, 146, 14));
            // paper in
            using (var b = new SolidBrush(Color.White)) using (var pen = new Pen(Ui.Line)) { var p0 = R(44, 0, 82, 40); g.FillRectangle(b, p0); g.DrawRectangle(pen, p0); }
            // body
            using (var p = Ui.Round(R(10, 30, 150, 78), 14)) using (var lg = new LinearGradientBrush(R(10, 30, 150, 78), Color.FromArgb(58, 88, 135), Ui.Navy, 90f)) g.FillPath(lg, p);
            // panel strip
            using (var p = Ui.Round(R(22, 42, 70, 16), 5)) using (var b = new SolidBrush(Color.FromArgb(18, 30, 52))) g.FillPath(b, p);
            if (color)
            {
                Color[] cs = { Color.FromArgb(34, 34, 34), Color.FromArgb(6, 182, 212), Color.FromArgb(214, 36, 159), Color.FromArgb(234, 179, 8) };
                for (int i = 0; i < 4; i++) using (var b = new SolidBrush(cs[i])) g.FillRectangle(b, R(28 + i * 15, 47, 10, 6));
            }
            // LED
            using (var glow = new SolidBrush(Color.FromArgb(80, led))) g.FillEllipse(glow, R(128, 40, 22, 22));
            using (var b = new SolidBrush(led)) g.FillEllipse(b, R(133, 45, 12, 12));
            // output slot + tray
            using (var b = new SolidBrush(Color.FromArgb(14, 24, 42))) g.FillRectangle(b, R(30, 84, 110, 6));
            using (var p = Ui.Round(R(18, 104, 134, 30), 8)) using (var b = new SolidBrush(Color.FromArgb(226, 232, 241))) using (var pen = new Pen(Color.FromArgb(203, 213, 228))) { g.FillPath(b, p); g.DrawPath(pen, p); }
            using (var b = new SolidBrush(Color.White)) using (var pen = new Pen(Ui.Line)) { var p1 = R(40, 92, 90, 22); g.FillRectangle(b, p1); g.DrawRectangle(pen, p1); }
            using (var pen = new Pen(Color.FromArgb(203, 213, 228), 2)) { g.DrawLine(pen, R(52, 99, 0, 0).Location, R(116, 99, 0, 0).Location); g.DrawLine(pen, R(52, 106, 0, 0).Location, R(100, 106, 0, 0).Location); }
            using (var b = new SolidBrush(Color.FromArgb(160, 172, 190))) g.FillRectangle(b, R(70, 124, 30, 4));
        }
    }

    public class SettingsForm : Form
    {
        public SettingsForm()
        {
            var cfg = AgentConfig.Load();
            Text = "הגדרות"; RightToLeft = RightToLeft.Yes; RightToLeftLayout = true; Font = Ui.Body;
            FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = MinimizeBox = false; StartPosition = FormStartPosition.CenterParent;
            ClientSize = new Size(520, 424);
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
            var chkUpd = new CheckBox { Text = "עדכון גרסה אוטומטי בחצות (00:00)", AutoSize = true, Checked = cfg.AutoUpdate, Location = new Point(16, y), Visible = !cfg.Offline }; Controls.Add(chkUpd); y += 30;
            var chkStation = new CheckBox { Text = "תחנת USB – מעבירה רק מדפסות USB של המחשב הזה לתוכנה הראשית ברשת", AutoSize = true, Checked = cfg.IsStation, Location = new Point(16, y) }; Controls.Add(chkStation); y += 28;
            var lMain = new Label { Text = "כתובת התוכנה הראשית (ריק = איתור אוטומטי):", AutoSize = true, Location = new Point(36, y), Enabled = cfg.IsStation }; Controls.Add(lMain);
            var tMain = new TextBox { Text = cfg.MainHost, Width = 150, Location = new Point(346, y - 3), RightToLeft = RightToLeft.No, Enabled = cfg.IsStation }; Controls.Add(tMain); y += 32;
            chkStation.CheckedChanged += (s, e) => { lMain.Enabled = tMain.Enabled = chkStation.Checked; };
            var info = new Label { Text = $"שרת: {cfg.Server}\nקוד: {(cfg.Token.Length > 6 ? cfg.Token.Substring(0, 6) + "…" : "—")}", AutoSize = true, ForeColor = Color.Gray, Location = new Point(16, y) }; Controls.Add(info);
            var ok = new Button { Text = "שמירה", Width = 100, Height = 32, Location = new Point(396, 380), DialogResult = DialogResult.OK };
            var cancel = new Button { Text = "ביטול", Width = 100, Height = 32, Location = new Point(286, 380), DialogResult = DialogResult.Cancel };
            Controls.Add(ok); Controls.Add(cancel); AcceptButton = ok; CancelButton = cancel;
            ok.Click += (s, e) =>
            {
                try
                {
                    var c = AgentConfig.Load();
                    c.Proxy = rNone.Checked ? "none" : rMan.Checked ? tProxy.Text.Trim() : "";
                    c.ProxyUser = tUser.Text.Trim(); c.ProxyPass = tPass.Text;
                    c.AutoUpdate = chkUpd.Checked;
                    c.Role = chkStation.Checked ? "usb" : "main";
                    c.MainHost = tMain.Text.Trim();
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

            Text = "פתיחת קריאה"; RightToLeft = RightToLeft.Yes; RightToLeftLayout = true; Font = Ui.Body;
            FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = MinimizeBox = false; StartPosition = FormStartPosition.CenterParent;
            BackColor = Color.White; ClientSize = new Size(420, 610);
            try { Icon = Ui.MakeIcon(Light.Green); } catch { }
            var title = new Label { Text = "תקלה במכונה?", Font = new Font("Segoe UI", 18f, FontStyle.Bold), ForeColor = Ui.Navy, AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, Bounds = new Rectangle(10, 14, 400, 40) };
            var sub = new Label { Text = "סרקו את הקוד לפתיחת קריאת שירות", AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, Bounds = new Rectangle(10, 54, 400, 24) };
            var pic = new PictureBox { Image = qr, SizeMode = PictureBoxSizeMode.Zoom, Bounds = new Rectangle(85, 86, 250, 250) };
            var who = new Label { Text = customer + (dealer != "" ? "\n" + dealer + (phone != "" ? " · " + phone : "") : ""), AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, ForeColor = Color.FromArgb(91, 107, 130), Bounds = new Rectangle(10, 342, 400, 44) };
            var info = new Label { Text = "סרקו בטלפון, או לחצו \"פתיחת קריאה ידנית\" לפתיחה כאן במחשב. אפשר גם להדפיס מדבקה ולהדביק על המכונה.", AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, ForeColor = Color.Gray, Bounds = new Rectangle(20, 392, 380, 44) };
            // open the same service-call page here on this computer (no phone needed)
            var bOpen = RoundButton.Make("פתיחת קריאה ידנית", RoundButton.Kind.Accent);
            bOpen.Bounds = new Rectangle(20, 444, 380, 44);
            bOpen.Click += (s, e) =>
            {
                try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url) { UseShellExecute = true }); Close(); }
                catch (Exception ex) { Ui.Info(this, "לא ניתן לפתוח את הדפדפן: " + ex.Message, MessageBoxIcon.Warning); }
            };
            var bPrint = new Button { Text = "הדפסת מדבקה", Bounds = new Rectangle(220, 500, 180, 40), FlatStyle = FlatStyle.Flat, BackColor = Ui.Navy, ForeColor = Color.White };
            var bSave = new Button { Text = "שמירה כתמונה", Bounds = new Rectangle(20, 500, 180, 40), FlatStyle = FlatStyle.Flat, BackColor = Color.White };
            var bClose = new Button { Text = "סגירה", Bounds = new Rectangle(150, 556, 120, 34), FlatStyle = FlatStyle.Flat, DialogResult = DialogResult.Cancel };
            bPrint.FlatAppearance.BorderColor = Ui.Navy;
            bPrint.Click += (s, e) => Print();
            bSave.Click += (s, e) => Save();
            Controls.AddRange(new Control[] { title, sub, pic, who, info, bOpen, bPrint, bSave, bClose });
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
                g.DrawString("OmniPrint · by mirotech", fSmall, navy, new RectangleF(20, 900, 760, 44), new StringFormat { Alignment = StringAlignment.Center });
            }
            return bmp;
        }

        void Print()
        {
            try
            {
                using (var sticker = Sticker())
                using (var doc = new System.Drawing.Printing.PrintDocument { DocumentName = "OmniPrint QR" })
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
            using (var dlg = new SaveFileDialog { Filter = "תמונה (*.png)|*.png", FileName = "OmniPrint-QR.png", InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory) })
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
        const string Key = @"Software\OmniPrint";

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
                icon.ShowBalloonTip(10000, "OmniPrint פועלת", "כדי שהאייקון יופיע תמיד ליד השעון: לחצו על החץ ^ בשורת המשימות וגררו את האייקון החוצה.", ToolTipIcon.Info);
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
            Text = "אודות OmniPrint"; RightToLeft = RightToLeft.Yes; RightToLeftLayout = true; Font = Ui.Body;
            FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = MinimizeBox = false; StartPosition = FormStartPosition.CenterParent;
            BackColor = Color.White; ClientSize = new Size(380, 330);
            try { Icon = Ui.MakeIcon(Light.Green); } catch { }
            var logo = new PictureBox { Bounds = new Rectangle(158, 18, 64, 64), SizeMode = PictureBoxSizeMode.Zoom };
            try { logo.Image = Ui.MakeIcon(Light.Green).ToBitmap(); } catch { }
            var name = new Panel { Bounds = new Rectangle(10, 86, 360, 38) };
            name.Paint += (s, e) => { e.Graphics.SmoothingMode = SmoothingMode.AntiAlias; float w = Ui.DrawWordmark(e.Graphics, 0, 0, 32, false, false); Ui.DrawWordmark(e.Graphics, (name.Width - w) / 2, 0, 32, false); };
            var by = new Label { Text = "by mirotech", ForeColor = Color.Gray, AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, Bounds = new Rectangle(10, 124, 360, 20), RightToLeft = RightToLeft.No };
            var ver = new Label { Text = "גרסה " + Util.Version + (cfg.Offline ? " · לא מקוונת" : Updater.IsNewer(st.LatestVersion) ? " · זמינה גרסה " + st.LatestVersion : " · מעודכנת"), Font = new Font("Segoe UI", 11f, FontStyle.Bold), AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, Bounds = new Rectangle(10, 152, 360, 26) };
            var info = new Label
            {
                Text = (st.Customer != "" ? "לקוח: " + st.Customer + "\n" : "") + (st.Dealer != "" ? "משכיר: " + st.Dealer + (st.DealerPhone != "" ? " · " + st.DealerPhone : "") + "\n" : "")
                    + "קוד התקנה: " + (cfg.Token.Length > 6 ? cfg.Token.Substring(0, 6) + "…" : "—"),
                ForeColor = Color.FromArgb(91, 107, 130), AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, Bounds = new Rectangle(10, 182, 360, 64),
            };
            var copy = new Label { Text = "© " + DateTime.Now.Year + " mirotech · מירוטק פתרונות", ForeColor = Color.Gray, AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, Bounds = new Rectangle(10, 250, 360, 22) };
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
