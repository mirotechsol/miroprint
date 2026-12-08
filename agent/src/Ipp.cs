using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Text;

namespace MirotechMeter
{
    /// <summary>
    /// IPP fallback for the B&W / color split (PWG 5100.13 "printer-impressions-completed-col").
    /// Used only when no vendor profile supplied the split. Plain HTTP on port 631, short timeout,
    /// and a printer that does not answer is not asked again for 6 hours.
    /// </summary>
    public static class Ipp
    {
        public class Result { public long? Total, Mono, Color, MonoDuplex, ColorDuplex; }

        static readonly ConcurrentDictionary<string, long> failedUntil = new ConcurrentDictionary<string, long>();
        static readonly ConcurrentDictionary<string, string> goodPath = new ConcurrentDictionary<string, string>();
        static readonly string[] Paths = { "/ipp/print", "/ipp", "/ipp/printer", "/" };

        /// <summary>Fills d.counters.bw / color from IPP when they are missing. Returns true if it did.</summary>
        public static bool TryFill(DeviceData d)
        {
            if (string.IsNullOrEmpty(d.ip) || d.conn == "usb") return false;
            if (failedUntil.TryGetValue(d.ip, out var until) && Util.Now() < until) return false;
            Result r = null;
            var paths = goodPath.TryGetValue(d.ip, out var gp) ? new[] { gp } : Paths;
            foreach (var p in paths)
            {
                try { r = Query(d.ip, p); } catch (Exception) { r = null; }
                if (r != null && (r.Mono != null || r.Color != null)) { goodPath[d.ip] = p; break; }
                r = null;
            }
            if (r == null) { failedUntil[d.ip] = Util.Now() + 6 * 3600; goodPath.TryRemove(d.ip, out _); return false; }

            long mono = r.Mono ?? 0, color = r.Color ?? 0;
            long total = d.counters.total ?? r.Total ?? 0;
            // Some printers report two-sided impressions as separate members; use whichever reading matches the total.
            if (total > 0 && !Near(mono + color, total))
            {
                long m2 = mono + (r.MonoDuplex ?? 0), c2 = color + (r.ColorDuplex ?? 0);
                if (Near(m2 + c2, total)) { mono = m2; color = c2; }
                else { Log.Write($"ipp @{d.ip}: split {mono}+{color} does not match total {total} – ignored"); return false; }
            }
            if (d.counters.bw == null) d.counters.bw = mono;
            if (d.counters.color == null) d.counters.color = color;
            if (d.counters.total == null) d.counters.total = mono + color;
            d.profile = "ipp";
            return true;
        }

        static bool Near(long a, long b) => Math.Abs(a - b) <= Math.Max(2, b / 100);   // within 1% (counters tick between reads)

        public static Result Query(string ip, string path)
        {
            var body = BuildRequest($"ipp://{ip}:631{path}");
            var req = (HttpWebRequest)WebRequest.Create($"http://{ip}:631{path}");
            req.Method = "POST"; req.ContentType = "application/ipp";
            req.Timeout = 3000; req.ReadWriteTimeout = 3000; req.Proxy = null; req.KeepAlive = false;
            req.ContentLength = body.Length;
            using (var s = req.GetRequestStream()) s.Write(body, 0, body.Length);
            using (var resp = (HttpWebResponse)req.GetResponse())
            using (var rs = resp.GetResponseStream())
            using (var ms = new MemoryStream())
            {
                var buf = new byte[8192]; int n;
                while ((n = rs.Read(buf, 0, buf.Length)) > 0 && ms.Length < 1 << 20) ms.Write(buf, 0, n);
                return Parse(ms.ToArray());
            }
        }

        static byte[] BuildRequest(string uri)
        {
            var ms = new MemoryStream();
            void B(int v) => ms.WriteByte((byte)v);
            void S(int v) { B(v >> 8); B(v & 0xFF); }
            void Attr(int tag, string name, string value)
            {
                var n = Encoding.UTF8.GetBytes(name); var v = Encoding.UTF8.GetBytes(value);
                B(tag); S(n.Length); ms.Write(n, 0, n.Length); S(v.Length); ms.Write(v, 0, v.Length);
            }
            B(1); B(1);          // IPP/1.1
            S(0x000B);           // Get-Printer-Attributes
            B(0); B(0); B(0); B(1);   // request-id
            B(0x01);             // operation-attributes-tag
            Attr(0x47, "attributes-charset", "utf-8");
            Attr(0x48, "attributes-natural-language", "en");
            Attr(0x45, "printer-uri", uri);
            Attr(0x44, "requested-attributes", "printer-impressions-completed-col");
            Attr(0x44, "", "printer-impressions-completed");
            B(0x03);             // end-of-attributes
            return ms.ToArray();
        }

        /// <summary>Minimal IPP response parser: reads the impressions counters (incl. one collection level).</summary>
        public static Result Parse(byte[] b)
        {
            if (b == null || b.Length < 8) return null;
            int status = (b[2] << 8) | b[3];
            if (status > 0x00FF) return null;   // not successful-ok*
            var r = new Result();
            int i = 8, depth = 0;
            string attr = null, member = null;
            while (i < b.Length)
            {
                int tag = b[i++];
                if (tag == 0x03) break;            // end-of-attributes
                if (tag < 0x10) continue;          // group delimiter
                if (i + 2 > b.Length) break;
                int nl = (b[i] << 8) | b[i + 1]; i += 2;
                if (i + nl + 2 > b.Length) break;
                string name = Encoding.UTF8.GetString(b, i, nl); i += nl;
                int vl = (b[i] << 8) | b[i + 1]; i += 2;
                if (i + vl > b.Length) break;
                int vs = i; i += vl;
                if (nl > 0 && depth == 0) { attr = name; member = null; }

                if (tag == 0x34) { depth++; continue; }               // begCollection
                if (tag == 0x37) { if (depth > 0) depth--; continue; } // endCollection
                if (tag == 0x4A) { member = Encoding.UTF8.GetString(b, vs, vl); continue; }   // memberAttrName
                if (tag != 0x21 || vl != 4) continue;                  // only integers matter here
                long val = (uint)((b[vs] << 24) | (b[vs + 1] << 16) | (b[vs + 2] << 8) | b[vs + 3]);
                if (attr == "printer-impressions-completed" && depth == 0) r.Total = val;
                else if (attr == "printer-impressions-completed-col" && depth == 1 && member != null)
                {
                    switch (member)
                    {
                        case "monochrome": r.Mono = (r.Mono ?? 0) + val; break;
                        case "full-color": case "highlight-color": r.Color = (r.Color ?? 0) + val; break;
                        case "monochrome-two-sided": r.MonoDuplex = (r.MonoDuplex ?? 0) + val; break;
                        case "full-color-two-sided": case "highlight-color-two-sided": r.ColorDuplex = (r.ColorDuplex ?? 0) + val; break;
                    }
                }
            }
            return r;
        }
    }
}
