using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace MirotechMeter
{
    public class CloudException : Exception
    {
        public int Status;
        /// <summary>true when the answer came from our server (JSON); false for proxy / filter block pages.</summary>
        public bool FromServer;
        public string Body;
        public CloudException(int status, string msg, bool fromServer, string body = null) : base(msg) { Status = status; FromServer = fromServer; Body = body; }
    }

    public class Cloud : IDisposable
    {
        readonly HttpClient http;
        readonly AgentConfig cfg;

        static Cloud()
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        }

        public static HttpClientHandler MakeHandler(AgentConfig cfg)
        {
            var h = new HttpClientHandler();
            if (cfg.Proxy == "none") h.UseProxy = false;
            else if (!string.IsNullOrWhiteSpace(cfg.Proxy))
            {
                var p = new WebProxy(cfg.Proxy, true);
                if (!string.IsNullOrEmpty(cfg.ProxyUser)) p.Credentials = new NetworkCredential(cfg.ProxyUser, cfg.ProxyPass);
                h.Proxy = p; h.UseProxy = true;
            }
            else { h.Proxy = WebRequest.GetSystemWebProxy(); h.Proxy.Credentials = CredentialCache.DefaultCredentials; h.UseProxy = true; }
            return h;
        }

        public Cloud(AgentConfig cfg, string server = null)
        {
            this.cfg = cfg;
            var h = MakeHandler(cfg);
            http = new HttpClient(h) { Timeout = TimeSpan.FromSeconds(40), BaseAddress = new Uri((server ?? cfg.Server).TrimEnd('/') + "/") };
            http.DefaultRequestHeaders.Add("X-Agent-Token", cfg.Token);
            http.DefaultRequestHeaders.UserAgent.ParseAdd("MirotechMeter/" + Util.Version);
        }

        public JObject Post(string path, object body)
        {
            var json = body is string s ? s : JsonConvert.SerializeObject(body ?? new { });
            using (var content = new StringContent(json, Encoding.UTF8, "application/json"))
            {
                var r = http.PostAsync(path, content).GetAwaiter().GetResult();
                return Read(r);
            }
        }
        public JObject GetJson(string path) => Read(http.GetAsync(path).GetAwaiter().GetResult());

        static JObject Read(HttpResponseMessage r)
        {
            var text = r.Content.ReadAsStringAsync().GetAwaiter().GetResult();
            JObject j = null;
            try { j = JObject.Parse(text); } catch { }
            if (!r.IsSuccessStatusCode)
            {
                bool ours = j != null && j["error"] != null;
                throw new CloudException((int)r.StatusCode, ours ? (string)j["error"] : ("HTTP " + (int)r.StatusCode + " (לא מהשרת – אולי סינון/פרוקסי)"), ours, text.Length > 2000 ? text.Substring(0, 2000) : text);
            }
            if (j == null) throw new CloudException((int)r.StatusCode, "תשובה לא צפויה (לא מהשרת – אולי דף חסימה של סינון)", false, text.Length > 2000 ? text.Substring(0, 2000) : text);
            return j;
        }

        // ---------- offline queue (for USB-stick / intermittent internet) ----------
        public static void Enqueue(ReportPayload p)
        {
            Directory.CreateDirectory(Paths.Queue);
            var files = Directory.GetFiles(Paths.Queue, "*.json").OrderBy(x => x).ToList();
            // while offline keep at most one snapshot per hour
            if (files.Count > 0)
            {
                var last = files.Last();
                if (DateTime.UtcNow - File.GetLastWriteTimeUtc(last) < TimeSpan.FromMinutes(55))
                {
                    try { var prev = JsonConvert.DeserializeObject<ReportPayload>(File.ReadAllText(last)); if (prev != null && Util.Now() - prev.ts < 3300) { File.Delete(last); files.RemoveAt(files.Count - 1); } } catch { }
                }
            }
            while (files.Count >= 720) { try { File.Delete(files[0]); } catch { } files.RemoveAt(0); }
            File.WriteAllText(Path.Combine(Paths.Queue, DateTime.UtcNow.Ticks + ".json"), JsonConvert.SerializeObject(p), new UTF8Encoding(false));
        }
        public static int QueueCount() => Directory.Exists(Paths.Queue) ? Directory.GetFiles(Paths.Queue, "*.json").Length : 0;

        /// <summary>Sends queued reports oldest-first. Returns the last server response.</summary>
        public JObject Flush()
        {
            JObject last = null;
            foreach (var f in Directory.GetFiles(Paths.Queue, "*.json").OrderBy(x => x))
            {
                string body;
                try { body = File.ReadAllText(f); } catch { continue; }
                last = Post("api/agent/report", body);
                try { File.Delete(f); } catch { }
            }
            return last;
        }

        public void Dispose() => http.Dispose();
    }
}
