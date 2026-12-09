using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Lextm.SharpSnmpLib;
using Lextm.SharpSnmpLib.Messaging;
using Newtonsoft.Json.Linq;

namespace MirotechMeter
{
    public static class Oid
    {
        public const string SysDescr = "1.3.6.1.2.1.1.1.0";
        public const string SysObjectId = "1.3.6.1.2.1.1.2.0";
        public const string SysName = "1.3.6.1.2.1.1.5.0";
        public const string SysLocation = "1.3.6.1.2.1.1.6.0";
        public const string HrDeviceType = "1.3.6.1.2.1.25.3.2.1.2";
        public const string HrDeviceDescr = "1.3.6.1.2.1.25.3.2.1.3";
        public const string HrDeviceStatus = "1.3.6.1.2.1.25.3.2.1.5";
        public const string HrPrinterStatus = "1.3.6.1.2.1.25.3.5.1.1";
        public const string HrPrinterError = "1.3.6.1.2.1.25.3.5.1.2";
        public const string HrDevicePrinter = "1.3.6.1.2.1.25.3.1.5";
        public const string PrtSerial = "1.3.6.1.2.1.43.5.1.1.17";
        public const string PrtLifeCount = "1.3.6.1.2.1.43.10.2.1.4";
        public const string PrtSupplies = "1.3.6.1.2.1.43.11.1.1";
        public const string PrtColorant = "1.3.6.1.2.1.43.12.1.1.4";
        public const string PrtAlerts = "1.3.6.1.2.1.43.18.1.1";
        public const string IfPhysAddress = "1.3.6.1.2.1.2.2.1.6";
        public const string PrinterMib = "1.3.6.1.2.1.43";
    }

    public class Profile
    {
        public string Name;
        public Regex Vendor;
        public Regex Model;
        public JObject Oids;
    }

    public class SnmpCollector
    {
        readonly List<string> communities;
        readonly List<Profile> profiles;
        const int Timeout = 1500;

        static readonly Dictionary<int, string> Vendors = new Dictionary<int, string>
        {
            [11] = "HP", [367] = "Ricoh", [1347] = "Kyocera", [1602] = "Canon", [2435] = "Brother", [18334] = "Konica Minolta",
            [2385] = "Sharp", [253] = "Xerox", [1248] = "Epson", [1129] = "Toshiba", [641] = "Lexmark", [236] = "Samsung",
            [674] = "Dell", [10642] = "Oki", [2001] = "Oki", [26696] = "Pantum", [29464] = "Develop", [11086] = "Olivetti", [1552] = "Panasonic",
        };

        public SnmpCollector(List<string> communities, List<Profile> profiles)
        {
            this.communities = communities.Count > 0 ? communities : new List<string> { "public" };
            this.profiles = profiles;
        }

        // ---------- low level ----------
        static bool Missing(ISnmpData d) =>
            d == null || d.TypeCode == SnmpType.NoSuchObject || d.TypeCode == SnmpType.NoSuchInstance || d.TypeCode == SnmpType.EndOfMibView || d.TypeCode == SnmpType.Null;

        static long? AsLong(ISnmpData d)
        {
            if (Missing(d)) return null;
            switch (d.TypeCode)
            {
                case SnmpType.Integer32: return ((Integer32)d).ToInt32();
                case SnmpType.Counter32: return ((Counter32)d).ToUInt32();
                case SnmpType.Gauge32: return ((Gauge32)d).ToUInt32();
                case SnmpType.Counter64: return (long)((Counter64)d).ToUInt64();
                case SnmpType.OctetString:
                    var s = new string(d.ToString().Where(char.IsDigit).ToArray());
                    return s.Length > 0 && s.Length < 15 ? long.Parse(s) : (long?)null;
                default: return null;
            }
        }
        static string AsText(ISnmpData d)
        {
            if (Missing(d)) return null;
            if (d.TypeCode == SnmpType.OctetString)
            {
                var raw = ((OctetString)d).GetRaw();
                var s = Encoding.UTF8.GetString(raw);
                if (s.IndexOf('\uFFFD') >= 0) s = Encoding.GetEncoding(1252).GetString(raw);
                return s.Replace("\0", "").Trim();
            }
            return d.ToString().Trim();
        }

        IList<Variable> Get(IPEndPoint ep, string community, IEnumerable<string> oids, VersionCode v = VersionCode.V2)
        {
            var vars = oids.Select(o => new Variable(new ObjectIdentifier(o))).ToList();
            return Messenger.Get(v, ep, new OctetString(community), vars, Timeout);
        }
        List<Variable> Walk(IPEndPoint ep, string community, string root, int max = 400)
        {
            var list = new List<Variable>();
            try { Messenger.Walk(VersionCode.V2, ep, new OctetString(community), new ObjectIdentifier(root), list, Timeout, WalkMode.WithinSubtree); }
            catch (Exception ex) { if (list.Count == 0) Log.Write($"walk {root} @{ep.Address}: {ex.Message}"); }
            return list.Count > max ? list.Take(max).ToList() : list;
        }
        // GetNext walk that survives a slow / busy device: a timed-out step is retried (3x) from the last OID
        // instead of ending the walk – used for the profile-building dump, where a cut walk loses the vendor counters.
        List<Variable> WalkResilient(IPEndPoint ep, string community, string root, int max)
        {
            var list = new List<Variable>();
            var cur = new ObjectIdentifier(root); int fails = 0;
            while (list.Count < max)
            {
                Variable next;
                try
                {
                    var req = new GetNextRequestMessage(Messenger.NextRequestId, VersionCode.V2, new OctetString(community), new List<Variable> { new Variable(cur) });
                    var resp = req.GetResponse(Math.Max(Timeout, 3000), ep);
                    var pdu = resp.Pdu();
                    if (pdu.ErrorStatus.ToInt32() != 0 || pdu.Variables.Count == 0) break;
                    next = pdu.Variables[0];
                }
                catch (Exception ex)
                {
                    if (++fails > 3) { Log.Write($"walk {root} @{ep.Address}: stopped after {list.Count} values ({ex.Message})"); break; }
                    System.Threading.Thread.Sleep(500 * fails);
                    continue;
                }
                fails = 0;
                var t = next.Data.TypeCode;
                if (t == SnmpType.EndOfMibView || t == SnmpType.NoSuchObject || t == SnmpType.NoSuchInstance) break;
                var id = next.Id.ToString();
                if (!id.StartsWith(root + ".")) break;                       // left the subtree
                if (next.Id.CompareTo(cur) <= 0) break;                      // device looping – stop
                list.Add(next); cur = next.Id;
            }
            return list;
        }
        static int[] Suffix(Variable v, string root)
        {
            var id = v.Id.ToString();
            if (!id.StartsWith(root + ".")) return new int[0];
            return id.Substring(root.Length + 1).Split('.').Select(x => int.TryParse(x, out var n) ? n : -1).ToArray();
        }

        // ---------- discovery ----------
        public static List<IPAddress> LocalCandidates()
        {
            var result = new HashSet<string>();
            foreach (var ni in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (ni.OperationalStatus != OperationalStatus.Up) continue;
                var t = ni.NetworkInterfaceType;
                if (t != NetworkInterfaceType.Ethernet && t != NetworkInterfaceType.Wireless80211 && t != NetworkInterfaceType.GigabitEthernet && t != NetworkInterfaceType.FastEthernetT)
                    continue; // skips PPP / mobile broadband sticks / tunnels / loopback
                var desc = (ni.Description + " " + ni.Name).ToLowerInvariant();
                if (desc.Contains("virtual") || desc.Contains("vmware") || desc.Contains("hyper-v") || desc.Contains("vethernet") || desc.Contains("tap-") || desc.Contains("vpn"))
                    continue;
                foreach (var ua in ni.GetIPProperties().UnicastAddresses)
                {
                    if (ua.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                    var b = ua.Address.GetAddressBytes();
                    bool priv = b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) || (b[0] == 192 && b[1] == 168);
                    if (!priv) continue;
                    int prefix = ua.PrefixLength;
                    if (prefix < 22) prefix = 24; // big networks: scan only our own /24 (add other ranges manually)
                    uint ip = (uint)(b[0] << 24 | b[1] << 16 | b[2] << 8 | b[3]);
                    uint mask = prefix >= 32 ? 0xffffffff : ~(0xffffffffu >> prefix);
                    uint net = ip & mask, bc = net | ~mask;
                    for (uint a = net + 1; a < bc && a - net < 1024; a++)
                        if (a != ip) result.Add(new IPAddress(new[] { (byte)(a >> 24), (byte)(a >> 16), (byte)(a >> 8), (byte)a }).ToString());
                }
            }
            return result.Select(IPAddress.Parse).ToList();
        }

        public List<string> Discover(IEnumerable<IPAddress> candidates)
        {
            var found = new ConcurrentBag<string>();
            var probe = new[] { Oid.SysDescr, Oid.HrDeviceType + ".1", Oid.PrtSerial + ".1", Oid.PrtLifeCount + ".1.1" };
            Parallel.ForEach(candidates, new ParallelOptions { MaxDegreeOfParallelism = 48 }, ip =>
            {
                var ep = new IPEndPoint(ip, 161);
                foreach (var c in communities)
                {
                    try
                    {
                        var r = Get(ep, c, probe);
                        bool printer = !Missing(r[2].Data) || !Missing(r[3].Data) || (r[1].Data != null && r[1].Data.ToString() == Oid.HrDevicePrinter);
                        if (printer) found.Add(ip.ToString());
                        return;
                    }
                    catch (Lextm.SharpSnmpLib.Messaging.TimeoutException) { return; }
                    catch (SocketException) { return; }
                    catch
                    {
                        // v2c not supported? try v1 with a single object
                        try
                        {
                            var r = Get(ep, c, new[] { Oid.PrtLifeCount + ".1.1" }, VersionCode.V1);
                            if (!Missing(r[0].Data)) found.Add(ip.ToString());
                            return;
                        }
                        catch { }
                    }
                }
            });
            return found.Distinct().ToList();
        }

        // ---------- poll one device ----------
        public DeviceData Poll(string ipText)
        {
            var ep = new IPEndPoint(IPAddress.Parse(ipText), 161);
            foreach (var c in communities)
            {
                try { return PollWith(ep, c); }
                catch (Lextm.SharpSnmpLib.Messaging.TimeoutException) { }
                catch (Exception ex) { Log.Write($"poll {ipText}: {ex.Message}"); }
            }
            return null;
        }

        DeviceData PollWith(IPEndPoint ep, string c)
        {
            var d = new DeviceData { ip = ep.Address.ToString() };
            var basic = Get(ep, c, new[] { Oid.SysDescr, Oid.SysObjectId, Oid.SysName, Oid.SysLocation });
            var sysDescr = AsText(basic[0].Data) ?? "";
            d.SysObjectId = basic[1].Data?.ToString() ?? "";
            d.sys_name = AsText(basic[2].Data);
            d.location = AsText(basic[3].Data);

            // printer index in hrDeviceTable (usually 1)
            int idx = 1;
            var probe = Get(ep, c, new[] { Oid.HrDeviceDescr + ".1" });
            if (Missing(probe[0].Data))
            {
                foreach (var v in Walk(ep, c, Oid.HrDeviceType, 50))
                    if (v.Data.ToString() == Oid.HrDevicePrinter) { var s = Suffix(v, Oid.HrDeviceType); if (s.Length > 0) { idx = s[0]; break; } }
            }
            var info = Get(ep, c, new[] {
                Oid.HrDeviceDescr + "." + idx, Oid.PrtSerial + "." + idx, Oid.PrtLifeCount + "." + idx + ".1",
                Oid.HrPrinterStatus + "." + idx, Oid.HrPrinterError + "." + idx });
            d.model = Clean(AsText(info[0].Data)) ?? Clean(sysDescr.Split(';', ',')[0]);
            d.serial = AsText(info[1].Data);
            d.counters.total = AsLong(info[2].Data);
            var ps = AsLong(info[3].Data);
            d.printer_status = ps.HasValue ? (int?)ps.Value : null;
            d.errors = ParseErrorState(info[4].Data);
            d.manufacturer = VendorName(d.SysObjectId, sysDescr + " " + d.model);
            if (d.model != null && d.manufacturer != null && !d.model.ToLowerInvariant().Contains(d.manufacturer.ToLowerInvariant().Split(' ')[0]))
            { /* keep model as reported */ }

            // MAC
            foreach (var v in Walk(ep, c, Oid.IfPhysAddress, 20))
            {
                if (v.Data.TypeCode != SnmpType.OctetString) continue;
                var raw = ((OctetString)v.Data).GetRaw();
                if (raw.Length == 6 && raw.Any(x => x != 0)) { d.mac = string.Join(":", raw.Select(x => x.ToString("X2"))); break; }
            }

            // supplies + colorants
            var colorants = new Dictionary<int, string>();
            foreach (var v in Walk(ep, c, Oid.PrtColorant, 40))
            {
                var s = Suffix(v, Oid.PrtColorant);
                if (s.Length >= 2) colorants[s[1]] = AsText(v.Data);
            }
            var sup = new Dictionary<int, Dictionary<int, ISnmpData>>();
            foreach (var v in Walk(ep, c, Oid.PrtSupplies, 600))
            {
                var s = Suffix(v, Oid.PrtSupplies);   // col.dev.index
                if (s.Length < 3) continue;
                if (!sup.TryGetValue(s[2], out var row)) sup[s[2]] = row = new Dictionary<int, ISnmpData>();
                row[s[0]] = v.Data;
            }
            foreach (var kv in sup.OrderBy(k => k.Key))
            {
                var r = kv.Value;
                ISnmpData g(int col) => r.TryGetValue(col, out var x) ? x : null;
                var name = AsText(g(6)) ?? "";
                int type = (int)(AsLong(g(5)) ?? 1);
                int max = (int)(AsLong(g(8)) ?? -2);
                int level = (int)(AsLong(g(9)) ?? -2);
                int ci = (int)(AsLong(g(3)) ?? 0);
                string color = colorants.TryGetValue(ci, out var cn) ? cn : name;
                int? pct = null;
                if (level >= 0 && max > 0) pct = (int)Math.Max(0, Math.Min(100, Math.Round(level * 100.0 / max)));
                else if (level == 0) pct = 0;
                d.supplies.Add(new Supply { name = name, type = type, color = color, level = level, max = max, pct = pct });
            }
            d.is_color = colorants.Values.Concat(d.supplies.Select(x => x.color + " " + x.name))
                .Any(x => Regex.IsMatch(x ?? "", "cyan|magenta|yellow", RegexOptions.IgnoreCase));

            // alerts
            var al = new Dictionary<int, Dictionary<int, ISnmpData>>();
            foreach (var v in Walk(ep, c, Oid.PrtAlerts, 300))
            {
                var s = Suffix(v, Oid.PrtAlerts);   // col.dev.index
                if (s.Length < 3) continue;
                if (!al.TryGetValue(s[2], out var row)) al[s[2]] = row = new Dictionary<int, ISnmpData>();
                row[s[0]] = v.Data;
            }
            foreach (var r in al.Values)
            {
                ISnmpData g2(int col) => r.TryGetValue(col, out var x) ? x : null;
                d.alerts.Add(new AlertRow
                {
                    sev = (int)(AsLong(g2(2)) ?? 0), group = (int)(AsLong(g2(4)) ?? 0), gidx = (int)(AsLong(g2(5)) ?? 0),
                    code = (int)(AsLong(g2(7)) ?? 0), desc = AsText(g2(8)),
                });
            }

            ApplyProfile(ep, c, d, sysDescr);
            if (string.IsNullOrWhiteSpace(d.serial)) d.serial = d.mac != null ? "MAC-" + d.mac.Replace(":", "") : null;
            return d;
        }

        static string Clean(string s) => string.IsNullOrWhiteSpace(s) ? null : Regex.Replace(s, @"\s+", " ").Trim();

        static List<string> ParseErrorState(ISnmpData d)
        {
            var list = new List<string>();
            if (Missing(d) || d.TypeCode != SnmpType.OctetString) return list;
            var b = ((OctetString)d).GetRaw();
            string[] b0 = { "serviceRequested", "offline", "jammed", "doorOpen", "noToner", "lowToner", "noPaper", "lowPaper" };
            string[] b1 = { null, "overduePreventMaint", "inputTrayEmpty", "outputFull", "outputNearFull", "markerSupplyMissing", "outputTrayMissing", "inputTrayMissing" };
            if (b.Length > 0) for (int i = 0; i < 8; i++) if ((b[0] & (1 << i)) != 0) list.Add(b0[i]);
            if (b.Length > 1) for (int i = 1; i < 8; i++) if ((b[1] & (1 << i)) != 0) list.Add(b1[i]);
            return list;
        }

        static string VendorName(string sysObjectId, string text)
        {
            var m = Regex.Match(sysObjectId ?? "", @"^\.?1\.3\.6\.1\.4\.1\.(\d+)");
            if (m.Success && Vendors.TryGetValue(int.Parse(m.Groups[1].Value), out var v)) return v;
            foreach (var name in Vendors.Values.Distinct())
                if ((text ?? "").IndexOf(name, StringComparison.OrdinalIgnoreCase) >= 0) return name;
            if (Regex.IsMatch(text ?? "", "hewlett|laserjet", RegexOptions.IgnoreCase)) return "HP";
            return null;
        }

        void ApplyProfile(IPEndPoint ep, string c, DeviceData d, string sysDescr)
        {
            var hay = (d.manufacturer ?? "") + " " + sysDescr;
            var p = profiles.FirstOrDefault(x => (x.Vendor == null || x.Vendor.IsMatch(hay)) && (x.Model == null || x.Model.IsMatch(d.model ?? "")));
            if (p != null)
            {
                try
                {
                    var counters = p.Oids["counters"] as JObject;
                    if (counters != null)
                    {
                        var keys = counters.Properties().Where(x => !string.IsNullOrEmpty((string)x.Value)).ToList();
                        if (keys.Count > 0)
                        {
                            var r = Get(ep, c, keys.Select(x => (string)x.Value));
                            for (int i = 0; i < keys.Count; i++) SetCounter(d.counters, keys[i].Name, AsLong(r[i].Data), false);
                        }
                    }
                    var table = p.Oids["table"] as JObject;
                    if (table != null)
                    {
                        string nameCol = (string)table["name_col"], valCol = (string)table["value_col"];
                        var names = Walk(ep, c, nameCol, 400).ToDictionary(v => v.Id.ToString().Substring(nameCol.Length), v => AsText(v.Data) ?? "");
                        var vals = Walk(ep, c, valCol, 400).ToDictionary(v => v.Id.ToString().Substring(valCol.Length), v => AsLong(v.Data));
                        var rules = table["rules"] as JObject;
                        if (rules != null)
                            foreach (var rule in rules.Properties())
                            {
                                var rx = new Regex((string)rule.Value["match"], RegexOptions.IgnoreCase);
                                bool sum = (string)rule.Value["mode"] == "sum";
                                long? acc = null;
                                foreach (var kv in names.Where(n => rx.IsMatch(n.Value)))
                                {
                                    if (!vals.TryGetValue(kv.Key, out var val) || val == null || val < 0) continue;   // -1 = not applicable
                                    acc = (acc ?? 0) + val.Value;
                                    if (!sum) break;
                                }
                                if (acc != null) SetCounter(d.counters, rule.Name, acc, true);
                            }
                    }
                    d.profile = p.Name;
                }
                catch (Exception ex) { Log.Write($"profile {p.Name} @{d.ip}: {ex.Message}"); }
            }
            // no vendor split for a color printer → try the IPP standard counters (newer printers / AirPrint / IPP Everywhere)
            if (d.is_color && d.counters.bw == null && d.counters.color == null)
                try { Ipp.TryFill(d); } catch (Exception ex) { Log.Write($"ipp @{d.ip}: {ex.Message}"); }
            // profile gave total + B&W only (e.g. Konica Minolta) → color = total − B&W, same rule as the server, so the agent shows it too
            if (d.is_color && d.counters.color == null && d.counters.total != null && d.counters.bw != null && d.counters.total >= d.counters.bw)
                d.counters.color = d.counters.total - d.counters.bw;
            if (!d.is_color && d.counters.bw == null) d.counters.bw = d.counters.total;
            if (d.counters.total == null && d.counters.bw != null) d.counters.total = d.counters.bw + (d.counters.color ?? 0);
        }
        static void SetCounter(Counters c, string key, long? v, bool overwrite)
        {
            if (v == null || v < 0) return;
            switch (key)
            {
                case "total": if (overwrite || c.total == null) c.total = v; break;
                case "bw": c.bw = v; break;
                case "color": c.color = v; break;
                case "large": c.large = v; break;
            }
        }

        // ---------- full walk for building new vendor profiles ----------
        public string WalkDump(string ipText, string sysObjectId)
        {
            var ep = new IPEndPoint(IPAddress.Parse(ipText), 161);
            var sb = new StringBuilder();
            var roots = new List<string> { "1.3.6.1.2.1.1", Oid.PrinterMib, "1.3.6.1.2.1.25.3" };
            var m = Regex.Match(sysObjectId ?? "", @"^\.?1\.3\.6\.1\.4\.1\.(\d+)");
            if (m.Success) roots.Add("1.3.6.1.4.1." + m.Groups[1].Value);
            int total = 0;
            foreach (var root in roots)
            {
                foreach (var v in WalkResilient(ep, communities[0], root, 6000 - total))
                {
                    var txt = v.Data.TypeCode == SnmpType.OctetString ? AsText(v.Data) : v.Data.ToString();
                    sb.Append(v.Id).Append(" = ").Append(v.Data.TypeCode).Append(": ").AppendLine(txt);
                    total++;
                }
                if (total >= 6000) break;
            }
            return sb.ToString();
        }

        // ---------- profiles ----------
        public static List<Profile> LoadProfiles(string json)
        {
            var list = new List<Profile>();
            try
            {
                var root = JToken.Parse(json);
                var arr = root is JArray a ? a : (JArray)root["profiles"];
                foreach (var p in arr)
                {
                    var oids = p["oids"] is JObject o ? o : JObject.Parse((string)p["oids"]);
                    var v = (string)p["match_vendor"]; var md = (string)p["match_model"];
                    list.Add(new Profile
                    {
                        Name = (string)p["name"], Oids = oids,
                        Vendor = string.IsNullOrWhiteSpace(v) ? null : new Regex(v, RegexOptions.IgnoreCase),
                        Model = string.IsNullOrWhiteSpace(md) ? null : new Regex(md, RegexOptions.IgnoreCase),
                    });
                }
            }
            catch (Exception ex) { Log.Write("profiles parse: " + ex.Message); }
            return list;
        }
    }
}
