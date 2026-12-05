using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace MirotechMeter
{
    /// <summary>What a USB station sends to the main OmniPrint on the LAN.</summary>
    public class StationReport
    {
        public string host; public string version; public long ts;
        public List<DeviceData> devices = new List<DeviceData>();
        public string ip;
    }

    /// <summary>
    /// LAN link between USB stations and the main OmniPrint of the same customer.
    /// Discovery: UDP broadcast on 47781 ("who is the main OmniPrint for this licence?").
    /// Data: one JSON line over TCP 47782, signed with HMAC-SHA256 keyed from the licence code –
    /// only installs from the same customer link can talk to each other. Stations never accept commands.
    /// </summary>
    public static class Lan
    {
        public const int UdpPort = 47781, TcpPort = 47782;
        const int MaxLine = 2_000_000;

        static byte[] Key(string token) { using (var sha = SHA256.Create()) return sha.ComputeHash(Encoding.UTF8.GetBytes(token + "|omniprint-lan-v1")); }
        /// <summary>Short public tag of the licence (no secret) so a station finds the right main PC.</summary>
        public static string Tag(string token) { using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes("tag|" + token))).Replace("-", "").Substring(0, 16); }
        public static string Sign(string token, string body) { using (var h = new HMACSHA256(Key(token))) return Convert.ToBase64String(h.ComputeHash(Encoding.UTF8.GetBytes(body))); }
        static bool Same(string a, string b)
        {
            if (a == null || b == null || a.Length != b.Length) return false;
            int r = 0; for (int i = 0; i < a.Length; i++) r |= a[i] ^ b[i]; return r == 0;
        }

        // ---------- main PC side ----------
        public class Server : IDisposable
        {
            readonly Func<string> token;
            readonly Func<JObject> ackExtra;
            public readonly ConcurrentQueue<StationReport> Inbox = new ConcurrentQueue<StationReport>();
            UdpClient udp; TcpListener tcp; volatile bool running;

            public Server(Func<string> token, Func<JObject> ackExtra) { this.token = token; this.ackExtra = ackExtra; }

            public void Start()
            {
                running = true;
                try
                {
                    udp = new UdpClient(new IPEndPoint(IPAddress.Any, UdpPort)) { EnableBroadcast = true };
                    new Thread(UdpLoop) { IsBackground = true, Name = "lan-udp" }.Start();
                }
                catch (Exception ex) { Log.Write("lan udp: " + ex.Message); }
                try
                {
                    tcp = new TcpListener(IPAddress.Any, TcpPort); tcp.Start();
                    new Thread(TcpLoop) { IsBackground = true, Name = "lan-tcp" }.Start();
                }
                catch (Exception ex) { Log.Write("lan tcp: " + ex.Message); }
                Log.Write("lan: listening for USB stations");
            }

            void UdpLoop()
            {
                while (running)
                {
                    try
                    {
                        var from = new IPEndPoint(IPAddress.Any, 0);
                        var msg = Encoding.ASCII.GetString(udp.Receive(ref from));
                        if (msg == "OMNIPRINT?" + Tag(token()))
                        {
                            var ans = Encoding.UTF8.GetBytes("OMNIPRINT!" + Environment.MachineName);
                            udp.Send(ans, ans.Length, from);
                        }
                    }
                    catch (Exception ex) { if (running) { Log.Write("lan udp loop: " + ex.Message); Thread.Sleep(1000); } }
                }
            }

            void TcpLoop()
            {
                while (running)
                {
                    try
                    {
                        var c = tcp.AcceptTcpClient();
                        ThreadPool.QueueUserWorkItem(_ => Handle(c));
                    }
                    catch (Exception ex) { if (running) { Log.Write("lan tcp loop: " + ex.Message); Thread.Sleep(1000); } }
                }
            }

            void Handle(TcpClient c)
            {
                using (c)
                {
                    try
                    {
                        c.ReceiveTimeout = c.SendTimeout = 8000;
                        var s = c.GetStream();
                        var line = ReadLine(s);
                        var env = JObject.Parse(line);
                        var body = (string)env["body"]; var sig = (string)env["sig"];
                        string reply;
                        if (body == null || !Same(Sign(token(), body), sig)) reply = "{\"ok\":false,\"error\":\"bad signature\"}";
                        else
                        {
                            var r = JsonConvert.DeserializeObject<StationReport>(body);
                            if (r == null || Math.Abs(Util.Now() - r.ts) > 900) reply = "{\"ok\":false,\"error\":\"clock\"}";   // also blocks replays
                            else
                            {
                                r.ip = ((IPEndPoint)c.Client.RemoteEndPoint).Address.ToString();
                                r.devices = (r.devices ?? new List<DeviceData>()).Take(20).ToList();
                                foreach (var d in r.devices) { d.conn = "usb"; d.host = r.host; d.ip = "USB · " + r.host; }
                                Inbox.Enqueue(r);
                                var ack = ackExtra?.Invoke() ?? new JObject();
                                ack["ok"] = true; ack["host"] = Environment.MachineName;
                                reply = ack.ToString(Formatting.None);
                            }
                        }
                        var b = Encoding.UTF8.GetBytes(reply + "\n");
                        s.Write(b, 0, b.Length);
                    }
                    catch (Exception ex) { Log.Write("lan station: " + ex.Message); }
                }
            }

            public void Dispose()
            {
                running = false;
                try { udp?.Close(); } catch { }
                try { tcp?.Stop(); } catch { }
            }
        }

        // ---------- USB station side ----------
        /// <summary>Finds the main OmniPrint of the same licence on the LAN. Returns (ip, name) or null.</summary>
        public static Tuple<string, string> Discover(string token, int waitMs = 2500)
        {
            using (var u = new UdpClient(0) { EnableBroadcast = true })
            {
                var q = Encoding.ASCII.GetBytes("OMNIPRINT?" + Tag(token));
                foreach (var addr in BroadcastAddresses())
                    try { u.Send(q, q.Length, new IPEndPoint(addr, UdpPort)); } catch { }
                u.Client.ReceiveTimeout = waitMs;
                try
                {
                    var from = new IPEndPoint(IPAddress.Any, 0);
                    var ans = Encoding.UTF8.GetString(u.Receive(ref from));
                    if (ans.StartsWith("OMNIPRINT!")) return Tuple.Create(from.Address.ToString(), ans.Substring(10));
                }
                catch (SocketException) { }
            }
            return null;
        }

        static IEnumerable<IPAddress> BroadcastAddresses()
        {
            var list = new List<IPAddress> { IPAddress.Broadcast };
            foreach (var ni in NetworkInterface.GetAllNetworkInterfaces().Where(n => n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType != NetworkInterfaceType.Loopback))
                foreach (var ua in ni.GetIPProperties().UnicastAddresses.Where(a => a.Address.AddressFamily == AddressFamily.InterNetwork && a.IPv4Mask != null))
                {
                    var ip = ua.Address.GetAddressBytes(); var mask = ua.IPv4Mask.GetAddressBytes();
                    var b = new byte[4]; for (int i = 0; i < 4; i++) b[i] = (byte)(ip[i] | ~mask[i]);
                    list.Add(new IPAddress(b));
                }
            return list.Distinct();
        }

        /// <summary>Sends one signed report to the main PC and returns its answer.</summary>
        public static JObject Send(string ip, string token, StationReport r)
        {
            var body = JsonConvert.SerializeObject(r);
            var line = new JObject { ["body"] = body, ["sig"] = Sign(token, body) }.ToString(Formatting.None) + "\n";
            using (var c = new TcpClient())
            {
                var ar = c.BeginConnect(ip, TcpPort, null, null);
                if (!ar.AsyncWaitHandle.WaitOne(4000)) throw new IOException("התוכנה הראשית לא עונה");
                c.EndConnect(ar);
                c.ReceiveTimeout = c.SendTimeout = 10000;
                var s = c.GetStream();
                var b = Encoding.UTF8.GetBytes(line);
                s.Write(b, 0, b.Length);
                var ans = JObject.Parse(ReadLine(s));
                if ((bool?)ans["ok"] != true) throw new IOException("התוכנה הראשית דחתה את הנתונים: " + (string)ans["error"]);
                return ans;
            }
        }

        static string ReadLine(Stream s)
        {
            var ms = new MemoryStream();
            var buf = new byte[8192];
            while (ms.Length < MaxLine)
            {
                int n = s.Read(buf, 0, buf.Length);
                if (n <= 0) break;
                int nl = Array.IndexOf(buf, (byte)'\n', 0, n);
                if (nl >= 0) { ms.Write(buf, 0, nl); break; }
                ms.Write(buf, 0, n);
            }
            return Encoding.UTF8.GetString(ms.ToArray());
        }
    }
}
