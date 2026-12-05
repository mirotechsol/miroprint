using System;
using System.Collections.Generic;
using System.Linq;
using System.Management;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace MirotechMeter
{
    /// <summary>
    /// Reads printers connected to this PC by USB cable: IEEE-1284 Device ID + PJL (counter, model, status).
    /// Only printers that declare PJL in their Device ID are queried (GDI printers could print garbage).
    /// A printer that is busy printing is skipped this round and keeps its last values.
    /// </summary>
    public static class UsbCollector
    {
        public static List<DeviceData> Collect(IEnumerable<DeviceData> previous)
        {
            var prev = (previous ?? Enumerable.Empty<DeviceData>()).Where(d => d.conn == "usb" && d.host == Environment.MachineName).ToList();
            var result = new List<DeviceData>();
            List<UsbPrinterInfo> found;
            try { found = UsbPrinter.Enumerate(); }
            catch (Exception ex) { Log.Write("usb enumerate: " + ex.Message); return result; }
            if (found.Count == 0) return result;
            bool busy = UsbJobsWaiting();

            // one physical printer may expose the same device under two interfaces – keep one path per device
            foreach (var grp in found.GroupBy(f => Regex.Replace(f.DevicePath, @"#\{[0-9a-fA-F-]+\}$", "").ToLowerInvariant()))
            {
                var path = grp.OrderBy(f => f.DevicePath.IndexOf("f803a8c2", StringComparison.OrdinalIgnoreCase) >= 0 ? 0 : 1).First().DevicePath;
                try
                {
                    var d = ReadOne(path, grp.Key, busy, prev);
                    if (d != null) result.Add(d);
                }
                catch (Exception ex) { Log.Write("usb " + grp.Key + ": " + ex.Message); }
            }
            Log.Write($"usb: {result.Count} printer(s)");
            return result;
        }

        static DeviceData ReadOne(string path, string instance, bool busy, List<DeviceData> prev)
        {
            using (var u = new UsbPrinter(path))
            {
                var id = Parse1284(u.Get1284Id());
                id.TryGetValue("MFG", out var mfg); id.TryGetValue("MDL", out var mdl); id.TryGetValue("CMD", out var cmd);
                if (!id.TryGetValue("SN", out var sn)) id.TryGetValue("SERN", out sn);
                mfg = (mfg ?? "").Trim(); mdl = (mdl ?? "").Trim();
                if (mfg == "" && mdl == "") return null;
                // the same printer last time (by device instance) – used when it is busy now
                var key = Fingerprint(instance);
                var last = prev.FirstOrDefault(p => p.mac == key);
                bool pjl = (cmd ?? "").IndexOf("PJL", StringComparison.OrdinalIgnoreCase) >= 0;

                var d = new DeviceData
                {
                    conn = "usb", host = Environment.MachineName, ip = "USB · " + Environment.MachineName, mac = key,
                    manufacturer = Vendor(mfg), model = CleanModel(mdl, mfg), reachable = true, profile = pjl ? "usb-pjl" : "usb-nopjl",
                    is_color = Regex.IsMatch(mdl ?? "", @"color|colour|clr", RegexOptions.IgnoreCase),
                    serial = string.IsNullOrWhiteSpace(sn) ? null : sn.Trim(),
                };
                if (!pjl)
                {
                    d.serial = d.serial ?? last?.serial ?? "USB-" + key;
                    d.errors.Add("usbNoCounter");
                    return d;
                }
                if (busy && last != null) { last.reachable = true; return last; }   // printing now – keep last reading

                u.Drain();
                var count = Regex.Match(u.Pjl("@PJL INFO PAGECOUNT") ?? "", @"PAGECOUNT\s*(?:=\s*)?[\r\n]*\s*(\d+)", RegexOptions.IgnoreCase);
                if (!count.Success) count = Regex.Match(u.Pjl("@PJL INFO PAGECOUNT") ?? "", @"^\s*(\d{1,9})\s*$", RegexOptions.Multiline);
                if (count.Success && long.TryParse(count.Groups[1].Value, out var total)) d.counters.total = total;

                var st = u.Pjl("@PJL INFO STATUS") ?? "";
                var code = Regex.Match(st, @"CODE\s*=\s*(\d+)");
                if (code.Success) MapStatus(int.Parse(code.Groups[1].Value), d);

                // manufacturer specifics
                if (d.serial == null && d.manufacturer == "Brother")
                {
                    var m = Regex.Match(u.Pjl("@PJL INFO BRFIRMWARE") ?? "", "SERIAL\\s*=\\s*\"?([A-Za-z0-9-]+)");
                    if (m.Success) d.serial = m.Groups[1].Value;
                }
                if (d.serial == null && (d.manufacturer == "HP" || d.manufacturer == "Samsung"))
                {
                    foreach (var q in new[] { "@PJL INQUIRE SERIALNUMBER", "@PJL INFO SERIALNUMBER", "@PJL DINQUIRE SERIALNUMBER" })
                    {
                        var m = Regex.Match(u.Pjl(q, 1500) ?? "", "SERIALNUMBER\\s*=?\\s*\"?([A-Za-z0-9-]{5,})|\\n\\s*\"?([A-Z0-9]{8,})\"?\\s*", RegexOptions.IgnoreCase);
                        if (m.Success) { d.serial = m.Groups[1].Success ? m.Groups[1].Value : m.Groups[2].Value; break; }
                    }
                }
                d.serial = d.serial ?? last?.serial ?? "USB-" + key;   // stable per printer per PC when the printer hides its serial
                return d;
            }
        }

        /// <summary>PJL status codes (HP PJL reference; Brother/Samsung use the same ranges).</summary>
        static void MapStatus(int c, DeviceData d)
        {
            d.printer_status = c == 10023 ? 4 : 3;
            if (c == 10006 || c == 40038) d.errors.Add("lowToner");
            else if (c == 40021 || c == 40026 || c == 41101) d.errors.Add("doorOpen");
            else if (c == 40022 || (c >= 42000 && c < 43000) || (c >= 44000 && c < 45000)) d.errors.Add("jammed");
            else if (c >= 41000 && c < 42000) d.errors.Add("noPaper");
            else if (c == 40019 || c == 40079) d.errors.Add("offline");
            else if (c >= 50000 && c < 60000) d.errors.Add("serviceRequested");
        }

        /// <summary>True when a print job is waiting on any USB queue – reading then could disturb printing.</summary>
        static bool UsbJobsWaiting()
        {
            try
            {
                var queues = new List<string>();
                using (var s = new ManagementObjectSearcher("SELECT Name, PortName FROM Win32_Printer"))
                    foreach (ManagementObject p in s.Get())
                        if ((p["PortName"] ?? "").ToString().StartsWith("USB", StringComparison.OrdinalIgnoreCase)) queues.Add((p["Name"] ?? "").ToString());
                if (queues.Count == 0) return false;
                using (var j = new ManagementObjectSearcher("SELECT Name FROM Win32_PrintJob"))
                    foreach (ManagementObject job in j.Get())
                    {
                        var n = (job["Name"] ?? "").ToString();
                        if (queues.Any(q => n.StartsWith(q + ",", StringComparison.OrdinalIgnoreCase))) return true;
                    }
            }
            catch { }
            return false;
        }

        static string Fingerprint(string instance)
        {
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(Environment.MachineName + "|" + instance))).Replace("-", "").Substring(0, 12);
        }

        static string Vendor(string mfg)
        {
            var m = mfg.ToLowerInvariant();
            if (m.Contains("hewlett") || m == "hp") return "HP";
            if (m.Contains("brother")) return "Brother";
            if (m.Contains("samsung")) return "Samsung";
            if (m.Contains("kyocera")) return "Kyocera";
            if (m.Contains("canon")) return "Canon";
            if (m.Contains("epson")) return "Epson";
            if (m.Contains("ricoh")) return "Ricoh";
            if (m.Contains("lexmark")) return "Lexmark";
            if (m.Contains("xerox")) return "Xerox";
            if (m.Contains("oki")) return "OKI";
            return mfg;
        }

        static string CleanModel(string mdl, string mfg)
        {
            var s = (mdl ?? "").Trim();
            foreach (var p in new[] { mfg, "Hewlett-Packard", "HP" })
                if (!string.IsNullOrEmpty(p) && s.StartsWith(p + " ", StringComparison.OrdinalIgnoreCase)) s = s.Substring(p.Length + 1);
            return Regex.Replace(s, @"\s+series$", "", RegexOptions.IgnoreCase).Trim();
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
    }
}
