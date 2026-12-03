using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;

namespace MirotechMeter
{
    public class DiagStep
    {
        public string Name;
        public bool Ok;
        public string Detail;
    }

    public class DiagResult
    {
        public List<DiagStep> Steps = new List<DiagStep>();
        public bool Ok;
        public string Category = "";   // dns | tcp | tls | filter_tls | blocked | proxy | http | revoked | offline
        public string Filter = "";     // detected filtering provider, if any
        public string Summary = "";
        public string Advice = "";
        public string Server = "";
        public string FailedDetail => Steps.FirstOrDefault(s => !s.Ok)?.Detail ?? "";

        public string ToText()
        {
            var sb = new StringBuilder();
            sb.AppendLine("OmniPrint – בדיקת חיבור · " + DateTime.Now.ToString("dd/MM/yyyy HH:mm") + " · גרסה " + Util.Version);
            sb.AppendLine("מחשב: " + Environment.MachineName + " · שרת: " + Server);
            foreach (var s in Steps) sb.AppendLine((s.Ok ? "✔ " : "✖ ") + s.Name + (string.IsNullOrEmpty(s.Detail) ? "" : " – " + s.Detail));
            sb.AppendLine("תוצאה: " + Summary);
            if (Advice != "") sb.AppendLine("מה לעשות: " + Advice);
            return sb.ToString();
        }
    }

    /// <summary>Step-by-step connection check that names the exact reason a connection fails
    /// (no internet, DNS, blocked port, certificate replaced by a filter, filter block page, proxy, licence).</summary>
    public static class ConnDiag
    {
        static readonly string[][] Filters =
        {
            new[] { "netfree", "נטפרי" }, new[] { "נטפרי", "נטפרי" },
            new[] { "rimon", "רימון" }, new[] { "רימון", "רימון" },
            new[] { "etrog", "אתרוג" }, new[] { "אתרוג", "אתרוג" },
            new[] { "netspark", "Netspark" }, new[] { "נטספארק", "Netspark" },
            new[] { "yeshivanet", "ישיבה-נט" }, new[] { "kosher", "סינון כשר" },
            new[] { "fortinet", "Fortinet" }, new[] { "fortigate", "Fortinet" }, new[] { "sophos", "Sophos" },
            new[] { "check point", "Check Point" }, new[] { "palo alto", "Palo Alto" }, new[] { "zscaler", "Zscaler" },
        };

        public static string DetectFilter(string text)
        {
            if (string.IsNullOrEmpty(text)) return "";
            var t = text.ToLowerInvariant();
            foreach (var f in Filters) if (t.Contains(f[0])) return f[1];
            return "";
        }

        static bool LooksLikeBlockPage(string body)
        {
            if (string.IsNullOrEmpty(body)) return false;
            return Regex.IsMatch(body, "blocked|block page|access denied|האתר חסום|חסום|לא מאושר|הגישה נחסמה|filtered|not allowed", RegexOptions.IgnoreCase);
        }

        static string Cn(string dn)
        {
            var m = Regex.Match(dn ?? "", @"(?:^|,\s*)(?:CN|O)=([^,]+)");
            return m.Success ? m.Groups[1].Value.Trim() : (dn ?? "");
        }

        static Uri ResolveProxy(AgentConfig cfg, Uri target)
        {
            try
            {
                if (cfg.Proxy == "none") return null;
                if (!string.IsNullOrWhiteSpace(cfg.Proxy)) return new Uri(cfg.Proxy);
                var p = WebRequest.GetSystemWebProxy().GetProxy(target);
                return p == null || p == target || p.Host == target.Host ? null : p;
            }
            catch { return null; }
        }

        static void Fail(DiagResult r, string step, string detail, string category, string summary, string advice)
        {
            r.Steps.Add(new DiagStep { Name = step, Ok = false, Detail = detail });
            r.Ok = false; r.Category = category; r.Summary = summary; r.Advice = advice;
        }

        static bool TcpConnect(string host, int port, int timeoutMs, out string error)
        {
            error = "";
            using (var tcp = new TcpClient())
            {
                try
                {
                    var ar = tcp.BeginConnect(host, port, null, null);
                    if (!ar.AsyncWaitHandle.WaitOne(timeoutMs)) { error = "אין תשובה תוך " + timeoutMs / 1000 + " שניות"; return false; }
                    tcp.EndConnect(ar);
                    return true;
                }
                catch (Exception ex) { error = (ex.InnerException ?? ex).Message; return false; }
            }
        }

        /// <param name="full">also checks the licence (needs a working connection)</param>
        /// <param name="lastBody">a body the cloud call already got, used to recognise a filter page without another request</param>
        public static DiagResult Run(AgentConfig cfg, string server = null, bool full = true, string lastBody = null)
        {
            var r = new DiagResult { Ok = true };
            server = (server ?? cfg.Server ?? "").TrimEnd('/');
            r.Server = server;
            Uri uri;
            try { uri = new Uri(server); }
            catch { Fail(r, "כתובת השרת", server, "http", "כתובת השרת בהגדרות לא תקינה", "התקינו מחדש מהקישור שקיבלתם מהמשכיר"); return r; }

            var proxy = ResolveProxy(cfg, uri);
            string host = proxy?.Host ?? uri.Host;
            int port = proxy?.Port ?? (uri.IsDefaultPort ? 443 : uri.Port);
            if (proxy != null) r.Steps.Add(new DiagStep { Name = "פרוקסי", Ok = true, Detail = proxy.Host + ":" + proxy.Port });

            // 1. internet at all?
            bool internet = TcpConnect("1.1.1.1", 443, 4000, out _) || TcpConnect("8.8.8.8", 443, 4000, out _);
            r.Steps.Add(new DiagStep { Name = "חיבור לאינטרנט", Ok = internet || proxy != null, Detail = internet ? "" : (proxy != null ? "לא ישיר (דרך פרוקסי)" : "אין גישה לאינטרנט") });
            if (!internet && proxy == null)
            {
                r.Ok = false; r.Category = "offline"; r.Summary = "אין חיבור לאינטרנט במחשב";
                r.Advice = "בדקו כבל רשת / Wi-Fi / סטיק סלולרי. הנתונים נשמרים ויישלחו כשיחזור החיבור.";
                return r;
            }

            // 2. DNS
            try
            {
                var ips = Dns.GetHostAddresses(host);
                r.Steps.Add(new DiagStep { Name = "תרגום כתובת (DNS)", Ok = true, Detail = host + " → " + string.Join(", ", ips.Take(2).Select(i => i.ToString())) });
            }
            catch (Exception ex)
            {
                Fail(r, "תרגום כתובת (DNS)", host + ": " + ex.Message, "dns", "לא ניתן לתרגם את כתובת השרת – ייתכן שהסינון חוסם את הכתובת ברמת DNS",
                    "בקשו מספק הסינון לאשר את הכתובת " + uri.Host);
                return r;
            }

            // 3. TCP
            if (!TcpConnect(host, port, 6000, out var tcpErr))
            {
                if (proxy != null) Fail(r, "חיבור לפרוקסי", host + ":" + port + " – " + tcpErr, "proxy", "אין חיבור לשרת הפרוקסי", "בדקו את כתובת הפרוקסי בהגדרות החיבור");
                else Fail(r, "חיבור לשרת (פורט " + port + ")", tcpErr, "tcp", "החיבור לשרת חסום (חומת אש או סינון)", "בקשו לאשר יציאה ל-" + uri.Host + " בפורט 443");
                return r;
            }
            r.Steps.Add(new DiagStep { Name = proxy != null ? "חיבור לפרוקסי" : "חיבור לשרת (פורט " + port + ")", Ok = true });

            // 4. TLS certificate (direct connections only)
            if (proxy == null && uri.Scheme == "https")
            {
                X509Certificate2 seen = null;
                var errors = SslPolicyErrors.None;
                try
                {
                    using (var tcp = new TcpClient())
                    {
                        var ar = tcp.BeginConnect(host, port, null, null);
                        if (!ar.AsyncWaitHandle.WaitOne(6000)) throw new TimeoutException("אין תשובה");
                        tcp.EndConnect(ar);
                        using (var ssl = new SslStream(tcp.GetStream(), false, (s, cert, chain, e) => { if (cert != null) seen = new X509Certificate2(cert); errors = e; return true; }))
                        {
                            ssl.ReadTimeout = 8000; ssl.WriteTimeout = 8000;
                            ssl.AuthenticateAsClient(uri.Host, null, SslProtocols.Tls12, false);
                        }
                    }
                    var issuer = seen?.Issuer ?? "";
                    var f = DetectFilter(issuer);
                    if (f != "") r.Filter = f;
                    if (errors != SslPolicyErrors.None)
                    {
                        Fail(r, "תעודת אבטחה", "הונפקה ע\"י: " + Cn(issuer) + " (" + errors + ")", f != "" ? "filter_tls" : "tls",
                            f != "" ? "הסינון (" + f + ") מחליף את תעודת האבטחה, והתעודה שלו לא מותקנת במחשב" : "תעודת האבטחה לא מאומתת – כנראה סינון או אנטי-וירוס שבודק HTTPS",
                            f != "" ? "התקינו את תעודת " + f + " במחשב (לפי הוראות הספק), או בקשו להחריג את " + uri.Host + " מבדיקת HTTPS" : "בקשו להחריג את " + uri.Host + " מבדיקת HTTPS");
                        return r;
                    }
                    r.Steps.Add(new DiagStep { Name = "תעודת אבטחה", Ok = true, Detail = Cn(issuer) + (f != "" ? " – הסינון " + f + " בודק את התעבורה (תקין)" : "") });
                }
                catch (Exception ex)
                {
                    Fail(r, "תעודת אבטחה", (ex.InnerException ?? ex).Message, "tls", "החיבור המאובטח נכשל (ייתכן שהסינון חוסם או ש-TLS 1.2 כבוי)",
                        "ודאו ש-Windows מעודכן ו-TLS 1.2 פעיל; אחרת בקשו להחריג את " + uri.Host);
                    return r;
                }
            }

            // 5. HTTP – is it really our server answering?
            string body = lastBody;
            try
            {
                using (var h = Cloud.MakeHandler(cfg))
                using (var http = new HttpClient(h) { Timeout = TimeSpan.FromSeconds(15) })
                {
                    var resp = http.GetAsync(server + "/api/agent/ping").GetAwaiter().GetResult();
                    body = resp.Content.ReadAsStringAsync().GetAwaiter().GetResult();
                    JObject j = null;
                    try { j = JObject.Parse(body); } catch { }
                    if ((int)resp.StatusCode == 407)
                    {
                        Fail(r, "תשובת השרת", "HTTP 407", "proxy", "הפרוקסי דורש שם משתמש וסיסמה", "הזינו משתמש וסיסמה בהגדרות החיבור");
                        return r;
                    }
                    if (!resp.IsSuccessStatusCode || (string)j?["service"] != "miroprint")
                    {
                        var f = DetectFilter(body);
                        if (f == "") f = r.Filter;
                        var title = Regex.Match(body ?? "", @"<title[^>]*>([^<]{1,120})</title>", RegexOptions.IgnoreCase).Groups[1].Value.Trim();
                        bool block = f != "" || LooksLikeBlockPage(body);
                        if (f != "") r.Filter = f;
                        Fail(r, "תשובת השרת", "HTTP " + (int)resp.StatusCode + (title != "" ? " · \"" + title + "\"" : ""), block ? "blocked" : "http",
                            block ? "הכתובת חסומה ע\"י הסינון" + (f != "" ? " (" + f + ")" : "") : "השרת החזיר תשובה לא צפויה (HTTP " + (int)resp.StatusCode + ")",
                            block ? "בקשו מ" + (f != "" ? f : "ספק הסינון") + " לאשר את הכתובת " + uri.Host : "נסו שוב מאוחר יותר; אם חוזר – פנו למשכיר");
                        return r;
                    }
                    r.Steps.Add(new DiagStep { Name = "תשובת השרת", Ok = true, Detail = "OmniPrint עונה" });
                }
            }
            catch (Exception ex)
            {
                var msg = (ex.InnerException?.InnerException ?? ex.InnerException ?? ex).Message;
                var cert = Regex.IsMatch(msg, "trust|certificate|SSL|TLS", RegexOptions.IgnoreCase);
                Fail(r, "תשובת השרת", msg, cert ? "tls" : "http", cert ? "החיבור המאובטח נכשל (תעודה לא מאומתת)" : "אין תשובה מהשרת",
                    cert ? "כנראה סינון/אנטי-וירוס שבודק HTTPS – בקשו להחריג את " + uri.Host : "נסו שוב מאוחר יותר");
                return r;
            }

            // 6. licence
            if (full)
            {
                try
                {
                    using (var c = new Cloud(cfg, server)) c.Post("api/agent/heartbeat", new { version = Util.Version });
                    r.Steps.Add(new DiagStep { Name = "רישיון התוכנה", Ok = true });
                }
                catch (CloudException ex) when (ex.FromServer && (ex.Status == 401 || ex.Status == 403))
                {
                    Fail(r, "רישיון התוכנה", ex.Message, "revoked", "הרישיון של התוכנה בוטל או לא קיים", "פנו למשכיר לקבלת קישור התקנה חדש");
                    return r;
                }
                catch (Exception ex)
                {
                    Fail(r, "רישיון התוכנה", ex.Message, "http", "בדיקת הרישיון נכשלה", "נסו שוב בעוד דקה");
                    return r;
                }
            }
            r.Ok = true;
            r.Summary = "החיבור לענן תקין";
            return r;
        }
    }
}
