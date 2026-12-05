using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace MirotechMeter
{
    public static class Paths
    {
        public static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "MirotechMeter");
        public static string Config => Path.Combine(Root, "config.json");
        public static string State => Path.Combine(Root, "status.json");
        public static string LastPayload => Path.Combine(Root, "last-report.json");
        public static string Profiles => Path.Combine(Root, "profiles.json");
        public static string Queue => Path.Combine(Root, "queue");
        public static string Commands => Path.Combine(Root, "commands");
        public static string Logs => Path.Combine(Root, "logs");
        public static void Ensure()
        {
            foreach (var d in new[] { Root, Queue, Commands, Logs }) Directory.CreateDirectory(d);
        }
    }

    public class AgentConfig
    {
        public string Server = "";
        public string Token = "";
        public string Proxy = "";          // empty = system proxy; "none" = direct; otherwise http://host:port
        public string ProxyUser = "";
        public string ProxyPass = "";
        public List<string> ManualIps = new List<string>();
        public List<string> Communities = new List<string> { "public" };
        public int PollMinutes = 15;
        public List<string> AltServers = new List<string>();
        /// <summary>Serial numbers the customer marked as private – not read and not sent.</summary>
        public List<string> Excluded = new List<string>();
        /// <summary>Install new versions automatically at 00:00.</summary>
        public bool AutoUpdate = true;
        /// <summary>"main" = normal install (network printers + its own USB printers, receives USB stations);
        /// "usb" = USB station: reads only the USB printers on this PC and hands them to the main PC on the LAN.</summary>
        public string Role = "main";
        /// <summary>Optional fixed address of the main PC (when broadcast discovery is blocked).</summary>
        public string MainHost = "";
        /// <summary>USB station: send straight to the cloud if the main PC was not reachable for 6 hours.</summary>
        public bool CloudFallback = true;
        [JsonIgnore] public bool IsStation => Role == "usb";

        [JsonIgnore] public bool Offline => Token.StartsWith("O");
        [JsonIgnore] public bool Valid => Token.Length == 25 && (Token[0] == 'C' || Token[0] == 'O');

        public static AgentConfig Load()
        {
            try { return JsonConvert.DeserializeObject<AgentConfig>(Util.ReadShared(Paths.Config)) ?? new AgentConfig(); }
            catch { return new AgentConfig(); }
        }
        public void Save() => Util.WriteAtomic(Paths.Config, JsonConvert.SerializeObject(this, Formatting.Indented));
    }

    public class AgentState
    {
        public string Version = Util.Version;
        public string Mode = "cloud";
        public bool CloudOk;
        public long LastCloudContact;
        public long LastScan;
        public long LastDiscovery;
        public string Customer = "";
        public string Dealer = "";
        public string DealerPhone = "";
        public string DealerEmail = "";
        public string ReportUrl = "";
        public string Error = "";
        public string LatestVersion = "";
        public string UpdateUrl = "";
        public string UpdateStatus = "";
        public long LastUpdateTry;
        public string MainName = "";
        public string MainIp = "";
        public long LastMainContact;
        public List<StationReport> Stations = new List<StationReport>();
        public string Busy = "";   // "discover" | "poll" | "" – shown as a spinner in the window
        public long BusySince;
        public int Queued;
        public bool Revoked;
        public List<DeviceData> Devices = new List<DeviceData>();
        public List<string> KnownIps = new List<string>();
        public List<string> Walked = new List<string>();
        public string ActiveServer = "";
        public ConnIssue ConnIssue;

        public static AgentState Load()
        {
            try { return JsonConvert.DeserializeObject<AgentState>(Util.ReadShared(Paths.State)) ?? new AgentState(); }
            catch { return new AgentState(); }
        }
        public void Save() => Util.WriteAtomic(Paths.State, JsonConvert.SerializeObject(this, Formatting.Indented));
    }

    public class ConnIssue
    {
        public string Category = "", Filter = "", Summary = "", Detail = "", Server = "";
        public long Since, LastAt;
        public int Count;
    }

    public class Supply
    {
        public string name; public int type; public string color; public int? pct; public int level; public int max;
    }
    public class AlertRow
    {
        public int code; public int group; public int gidx; public int sev; public string desc;
    }
    public class Counters
    {
        public long? total; public long? bw; public long? color; public long? large;
    }
    public class DeviceData
    {
        public string ip; public string mac; public string serial; public string manufacturer; public string model;
        public string sys_name; public string location; public bool is_color; public bool reachable = true;
        public string profile = "generic";
        public Counters counters = new Counters();
        public List<Supply> supplies = new List<Supply>();
        public List<AlertRow> alerts = new List<AlertRow>();
        public List<string> errors = new List<string>();
        public int? printer_status;
        public long seen;
        public bool excluded;
        public string conn;    // "usb" for printers read over a USB cable
        public string host;    // PC the USB printer is connected to
        [JsonIgnore] public string SysObjectId;
    }
    public class ReportPayload
    {
        public long ts; public string hostname; public string version; public string mode;
        public List<DeviceData> devices = new List<DeviceData>();
        public List<string> excluded = new List<string>();
        public bool station;   // sent by a USB station (cloud fallback) – not the main install
    }

    public static class Util
    {
        public static string Version => typeof(Util).Assembly.GetName().Version.ToString(3);
        public static long Now() => DateTimeOffset.UtcNow.ToUnixTimeSeconds();

        public static string ReadShared(string path)
        {
            for (int i = 0; ; i++)
            {
                try
                {
                    using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                    using (var sr = new StreamReader(fs, Encoding.UTF8)) return sr.ReadToEnd();
                }
                catch (IOException) when (i < 5 && File.Exists(path)) { System.Threading.Thread.Sleep(80); }
            }
        }
        public static void WriteAtomic(string path, string content)
        {
            var tmp = path + "." + Guid.NewGuid().ToString("N").Substring(0, 6) + ".tmp";
            File.WriteAllText(tmp, content, new UTF8Encoding(false));
            for (int i = 0; ; i++)
            {
                try { File.Copy(tmp, path, true); break; }
                catch (IOException) when (i < 10) { System.Threading.Thread.Sleep(100); }
            }
            try { File.Delete(tmp); } catch { }
        }
    }

    public static class Log
    {
        static readonly object L = new object();
        public static void Write(string msg)
        {
            try
            {
                lock (L)
                {
                    Directory.CreateDirectory(Paths.Logs);
                    var f = Path.Combine(Paths.Logs, "agent.log");
                    if (File.Exists(f) && new FileInfo(f).Length > 1_000_000)
                    {
                        var old = Path.Combine(Paths.Logs, "agent.old.log");
                        if (File.Exists(old)) File.Delete(old);
                        File.Move(f, old);
                    }
                    File.AppendAllText(f, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + msg + Environment.NewLine, Encoding.UTF8);
                }
            }
            catch { }
        }
    }

    /// <summary>Encrypted report file for offline (air-gapped) sites. AES-256-CBC + HMAC-SHA256, keys derived from the agent token.</summary>
    public static class ReportFile
    {
        static byte[] Sha(string s) { using (var h = SHA256.Create()) return h.ComputeHash(Encoding.UTF8.GetBytes(s)); }
        public static string Build(string token, ReportPayload payload)
        {
            var plain = Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(payload));
            byte[] iv, ct;
            using (var aes = Aes.Create())
            {
                aes.KeySize = 256; aes.Mode = CipherMode.CBC; aes.Padding = PaddingMode.PKCS7;
                aes.Key = Sha("enc:" + token);
                aes.GenerateIV();
                iv = aes.IV;
                using (var enc = aes.CreateEncryptor()) ct = enc.TransformFinalBlock(plain, 0, plain.Length);
            }
            var signed = new byte[iv.Length + ct.Length];
            Buffer.BlockCopy(iv, 0, signed, 0, iv.Length);
            Buffer.BlockCopy(ct, 0, signed, iv.Length, ct.Length);
            byte[] mac;
            using (var h = new HMACSHA256(Sha("mac:" + token))) mac = h.ComputeHash(signed);
            var th = BitConverter.ToString(Sha(token)).Replace("-", "").ToLowerInvariant().Substring(0, 32);
            var o = new JObject
            {
                ["fmt"] = "mirotech-meter", ["v"] = 1, ["th"] = th,
                ["created"] = DateTime.Now.ToString("yyyy-MM-dd HH:mm"),
                ["devices"] = payload.devices.Count,
                ["iv"] = Convert.ToBase64String(iv), ["ct"] = Convert.ToBase64String(ct), ["mac"] = Convert.ToBase64String(mac),
            };
            return o.ToString(Formatting.None);
        }
    }
}
