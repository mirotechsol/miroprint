using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.ServiceProcess;
using System.Threading;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace MirotechMeter
{
    public class MeterService : ServiceBase
    {
        public const string Name = "OmniPrint";
        Thread worker;
        readonly ManualResetEvent stop = new ManualResetEvent(false);

        public MeterService() { ServiceName = Name; CanStop = true; CanShutdown = true; }

        protected override void OnStart(string[] args)
        {
            worker = new Thread(() => new Engine(stop).Run()) { IsBackground = true, Name = "engine" };
            worker.Start();
        }
        protected override void OnStop() { stop.Set(); worker?.Join(15000); }
        protected override void OnShutdown() => OnStop();
    }

    /// <summary>Main loop: discovery, polling, cloud sync, commands from the tray UI.</summary>
    public class Engine
    {
        readonly WaitHandle stop;
        AgentState state;
        AgentConfig cfg;
        List<Profile> profiles = new List<Profile>();
        string profilesVersion = "";
        long nextPoll, nextDiscovery, nextHeartbeat, nextProfiles, nextHello;

        public Engine(WaitHandle stop) { this.stop = stop; }

        public void Run()
        {
            Paths.Ensure();
            Log.Write($"engine start v{Util.Version}");
            state = AgentState.Load();
            state.Version = Util.Version;
            state.Error = "";
            state.Revoked = false; // retry once per service start
            if (Updater.AfterStart()) { state.UpdateStatus = "עודכן לגרסה " + Util.Version; state.Busy = ""; state.Save(); }
            LoadProfiles();
            while (!stop.WaitOne(0))
            {
                try { Tick(); }
                catch (Exception ex) { Log.Write("tick: " + ex); }
                stop.WaitOne(2000);
            }
            Log.Write("engine stop");
        }

        void LoadProfiles()
        {
            string json = null;
            try { if (File.Exists(Paths.Profiles)) json = File.ReadAllText(Paths.Profiles); } catch { }
            if (json == null)
            {
                using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("default-profiles.json"))
                using (var r = new StreamReader(s)) json = r.ReadToEnd();
            }
            profiles = SnmpCollector.LoadProfiles(json);
            try { profilesVersion = (string)JObject.Parse(json)["version"] ?? ""; } catch { profilesVersion = ""; }
        }

        void Tick()
        {
            cfg = AgentConfig.Load();
            if (!cfg.Valid)
            {
                if (state.Error == "") { state.Error = "חסר קוד רישוי – יש להתקין מחדש מהקישור שקיבלת"; state.Save(); }
                return;
            }
            state.Mode = cfg.Offline ? "offline" : "cloud";
            long now = Util.Now();
            var cmds = ReadCommands();

            if (!cfg.Offline && !state.Revoked && now >= nextHello)
            {
                nextHello = now + 6 * 3600;
                CloudCall(c =>
                {
                    var r = c.Post("api/agent/hello", new { hostname = Environment.MachineName, version = Util.Version, os = Environment.OSVersion.ToString() });
                    state.Customer = (string)r["customer"] ?? ""; state.Dealer = (string)r["dealer"] ?? "";
                    state.DealerPhone = (string)r["dealer_phone"] ?? ""; state.DealerEmail = (string)r["dealer_email"] ?? "";
                    state.ReportUrl = (string)r["report_url"] ?? "";
                    ApplyServerConfig(r);
                });
                if (!state.CloudOk) nextHello = now + 300;
            }
            if (!cfg.Offline && !state.Revoked && now >= nextProfiles)
            {
                nextProfiles = now + 12 * 3600;
                CloudCall(c =>
                {
                    var r = c.GetJson("api/agent/profiles");
                    File.WriteAllText(Paths.Profiles, r.ToString());
                    LoadProfiles();
                });
                if (!state.CloudOk) nextProfiles = now + 600;
            }

            if (cmds.Contains("scan")) { nextDiscovery = 0; nextPoll = 0; }
            if (now >= nextDiscovery)
            {
                SetBusy("discover");
                try { Discover(); } catch { state.Busy = ""; throw; }
                nextDiscovery = now + 6 * 3600;
                nextPoll = 0;
            }
            if (now >= nextPoll || cmds.Contains("upload"))
            {
                if (state.Busy == "") SetBusy("poll");
                ReportPayload payload;
                try { payload = PollAll(); } finally { state.Busy = ""; state.Save(); }
                nextPoll = now + Math.Max(5, cfg.PollMinutes) * 60;
                if (!cfg.Offline && !state.Revoked) { Cloud.Enqueue(payload); FlushQueue(); }
                // if a known printer stopped answering, look for it again sooner (DHCP may have moved it)
                if (payload.devices.Any(d => !d.reachable)) nextDiscovery = Math.Min(nextDiscovery, now + 1800);
            }
            else if (!cfg.Offline && !state.Revoked && (now >= nextHeartbeat || (Cloud.QueueCount() > 0 && now >= nextHeartbeat - 240)))
            {
                if (Cloud.QueueCount() > 0) FlushQueue();
                else CloudCall(c => ApplyServerConfig(c.Post("api/agent/heartbeat", new { version = Util.Version })));
                nextHeartbeat = now + 300;
            }
            // updates: "update now" from the window, or automatically at 00:00 (local time)
            if (!cfg.Offline && !state.Revoked && Updater.IsNewer(state.LatestVersion) && state.UpdateUrl != "")
            {
                bool manual = cmds.Contains("update");
                bool nightly = cfg.AutoUpdate && DateTime.Now.Hour == 0 && now - state.LastUpdateTry > 20 * 3600;
                if (manual || nightly)
                {
                    state.LastUpdateTry = now;
                    SetBusy("update");
                    try { Updater.Start(cfg, state); state.UpdateStatus = "מתקין גרסה " + state.LatestVersion + "…"; state.Save(); }
                    catch (Exception ex) { state.Busy = ""; state.UpdateStatus = "העדכון נכשל: " + ex.Message; Log.Write("update: " + ex); state.Save(); }
                }
            }
            if (cmds.Contains("email") && !cfg.Offline)
            {
                CloudCall(c =>
                {
                    var p = File.Exists(Paths.LastPayload) ? File.ReadAllText(Paths.LastPayload) : "{}";
                    var r = c.Post("api/agent/email-report", p);
                    WriteResult("email", "ok:" + (string)r["to"]);
                }, err => WriteResult("email", "error:" + err));
            }
            state.Queued = cfg.Offline ? 0 : Cloud.QueueCount();
            SaveIfChanged();
        }

        void SetBusy(string what)
        {
            state.Busy = what; state.BusySince = Util.Now();
            try { state.Save(); } catch { }
        }

        string lastSaved = "";
        long lastSaveAt;
        void SaveIfChanged()
        {
            var json = JsonConvert.SerializeObject(state);
            if (json == lastSaved && Util.Now() - lastSaveAt < 60) return;
            state.Save();
            lastSaved = json;
            lastSaveAt = Util.Now();
        }

        void ApplyServerConfig(JObject r)
        {
            if (r == null) return;
            bool changed = false;
            if (r["alt_urls"] is JArray alts)
            {
                var list = alts.Select(x => (string)x).Where(x => !string.IsNullOrWhiteSpace(x) && x.StartsWith("https://")).ToList();
                if (!list.SequenceEqual(cfg.AltServers ?? new List<string>())) { cfg.AltServers = list; changed = true; }
            }
            var pm = (int?)r["poll_minutes"];
            if (pm.HasValue && pm.Value >= 5 && pm.Value != cfg.PollMinutes) { cfg.PollMinutes = pm.Value; changed = true; }
            if (r["communities"] is JArray arr)
            {
                var list = arr.Select(x => (string)x).Where(x => !string.IsNullOrWhiteSpace(x)).ToList();
                if (list.Count > 0 && !list.SequenceEqual(cfg.Communities)) { cfg.Communities = list; changed = true; }
            }
            if (changed) cfg.Save();
            if (r["latest_version"] != null) { state.LatestVersion = (string)r["latest_version"] ?? ""; state.UpdateUrl = (string)r["update_url"] ?? ""; }
            var pv = (string)r["profiles_version"];
            if (!string.IsNullOrEmpty(pv) && pv != profilesVersion) nextProfiles = 0;
        }

        List<string> Servers()
        {
            var list = new List<string> { state.ActiveServer, cfg.Server };
            if (cfg.AltServers != null) list.AddRange(cfg.AltServers);
            return list.Where(x => !string.IsNullOrWhiteSpace(x)).Select(x => x.TrimEnd('/')).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        }

        /// <summary>Calls the cloud, trying the primary address and then the fallback addresses.
        /// Network problems and filter block pages move on to the next address; answers from our own server do not.</summary>
        void CloudCall(Action<Cloud> fn, Action<string> onError = null)
        {
            Exception last = null;
            foreach (var srv in Servers())
            {
                try
                {
                    using (var c = new Cloud(cfg, srv))
                    {
                        fn(c);
                        if (state.ConnIssue != null)
                        {
                            try { c.Post("api/agent/heartbeat", new { version = Util.Version, issue = state.ConnIssue }); state.ConnIssue = null; }
                            catch (Exception ex) { Log.Write("issue report: " + ex.Message); }
                        }
                    }
                    if (!string.Equals(state.ActiveServer, srv, StringComparison.OrdinalIgnoreCase)) Log.Write("cloud: using " + srv);
                    state.ActiveServer = srv;
                    state.CloudOk = true;
                    state.LastCloudContact = Util.Now();
                    state.Error = "";
                    return;
                }
                catch (CloudException ex) when (ex.FromServer && (ex.Status == 401 || ex.Status == 403))
                {
                    state.CloudOk = false;
                    state.Revoked = true;
                    state.Error = "הרישיון של התוכנה בוטל או לא קיים – פנה למשכיר";
                    Log.Write("cloud rejected: " + ex.Message);
                    onError?.Invoke(state.Error);
                    return;
                }
                catch (CloudException ex) when (ex.FromServer)
                {
                    state.CloudOk = false;
                    state.Error = "שגיאת שרת: " + ex.Message;
                    Log.Write("cloud error: " + ex.Message);
                    onError?.Invoke(ex.Message);
                    return;
                }
                catch (Exception ex)
                {
                    last = ex;
                    Log.Write($"cloud {srv}: {(ex.InnerException ?? ex).Message}");
                }
            }
            state.CloudOk = false;
            var msg = last == null ? "אין כתובת שרת" : (last.InnerException ?? last).Message;
            RecordIssue(last);
            state.Error = state.ConnIssue != null && state.ConnIssue.Summary != "" ? state.ConnIssue.Summary : "אין חיבור לענן: " + msg;
            onError?.Invoke(state.Error);
        }

        long lastDiag;
        /// <summary>Classify why the cloud is unreachable (at most every 30 minutes) and remember it until we can report it.</summary>
        void RecordIssue(Exception ex)
        {
            long now = Util.Now();
            if (state.ConnIssue == null) state.ConnIssue = new ConnIssue { Since = now };
            state.ConnIssue.LastAt = now;
            state.ConnIssue.Count++;
            if (now - lastDiag < 1800 && state.ConnIssue.Category != "") return;
            lastDiag = now;
            try
            {
                var d = ConnDiag.Run(cfg, cfg.Server, false, (ex as CloudException)?.Body);
                state.ConnIssue.Category = d.Category; state.ConnIssue.Filter = d.Filter; state.ConnIssue.Summary = d.Summary;
                state.ConnIssue.Detail = d.FailedDetail; state.ConnIssue.Server = d.Server;
                Log.Write("diagnosis: " + d.ToText().Replace(Environment.NewLine, " | "));
            }
            catch (Exception e2) { Log.Write("diagnosis failed: " + e2.Message); }
        }

        void FlushQueue()
        {
            CloudCall(c =>
            {
                var r = c.Flush();
                if (r == null) return;
                ApplyServerConfig(r);
                if (r["walk"] is JArray walk && walk.Count > 0) DoWalks(c, walk.Select(x => (string)x).ToList());
            });
            nextHeartbeat = Util.Now() + 300;
        }

        void DoWalks(Cloud c, List<string> serials)
        {
            var col = new SnmpCollector(cfg.Communities, profiles);
            foreach (var raw in serials.Take(3))
            {
                bool force = raw.StartsWith("!");             // requested by the dealer from the panel
                var s = raw.TrimStart('!');
                if (!force && state.Walked.Contains(s)) continue;
                var d = state.Devices.FirstOrDefault(x => x.serial == s);
                if (d == null) continue;
                try
                {
                    Log.Write($"snmp walk for {d.model} {d.ip}");
                    var oid = new SnmpCollector(cfg.Communities, new List<Profile>()).Poll(d.ip)?.SysObjectId;
                    var dump = col.WalkDump(d.ip, oid);
                    c.Post("api/agent/walk", new { serial = d.serial, mac = d.mac, ip = d.ip, manufacturer = d.manufacturer, model = d.model, data = dump });
                    if (!state.Walked.Contains(s)) state.Walked.Add(s);
                }
                catch (Exception ex) { Log.Write("walk: " + ex.Message); }
            }
        }

        void Discover()
        {
            var col = new SnmpCollector(cfg.Communities, profiles);
            var cand = SnmpCollector.LocalCandidates();
            foreach (var m in cfg.ManualIps) if (IPAddress.TryParse(m, out var ip) && !cand.Contains(ip)) cand.Add(ip);
            Log.Write($"discovery: scanning {cand.Count} addresses");
            var found = col.Discover(cand);
            foreach (var ip in found) if (!state.KnownIps.Contains(ip)) state.KnownIps.Add(ip);
            foreach (var m in cfg.ManualIps) if (!state.KnownIps.Contains(m)) state.KnownIps.Add(m);
            state.LastDiscovery = Util.Now();
            Log.Write($"discovery: {found.Count} printers ({string.Join(", ", found)})");
        }

        ReportPayload PollAll()
        {
            var col = new SnmpCollector(cfg.Communities, profiles);
            var results = new List<DeviceData>();
            var excluded = new HashSet<string>(cfg.Excluded ?? new List<string>(), StringComparer.OrdinalIgnoreCase);
            // private printers are not polled at all; we keep their last known details for the local list only
            var privateDevs = state.Devices.Where(d => d.serial != null && excluded.Contains(d.serial)).ToList();
            var skipIps = new HashSet<string>(privateDevs.Select(d => d.ip));
            var ips = state.KnownIps.Distinct().Where(ip => !skipIps.Contains(ip)).ToList();
            var bag = new System.Collections.Concurrent.ConcurrentBag<DeviceData>();
            System.Threading.Tasks.Parallel.ForEach(ips, new System.Threading.Tasks.ParallelOptions { MaxDegreeOfParallelism = 8 }, ip =>
            {
                var d = col.Poll(ip);
                if (d != null && !string.IsNullOrEmpty(d.serial)) bag.Add(d);
            });
            results.AddRange(bag);
            long now = Util.Now();
            // same printer seen on two IPs -> keep one
            results = results.GroupBy(d => d.serial).Select(g => g.First()).ToList();
            foreach (var d in results.Where(r => excluded.Contains(r.serial))) { d.excluded = true; privateDevs.Add(d); }
            results = results.Where(r => !excluded.Contains(r.serial)).ToList();
            privateDevs = privateDevs.GroupBy(d => d.serial).Select(g => g.Last()).ToList();
            foreach (var d in privateDevs) d.excluded = true;
            foreach (var d in results) { d.seen = now; d.excluded = false; }
            // known printers that did not answer this round (kept for 14 days)
            var offline = state.Devices.Where(o => !o.excluded && !excluded.Contains(o.serial ?? "") && !results.Any(r => r.serial == o.serial) && now - o.seen < 14 * 86400).ToList();
            foreach (var o in offline) o.reachable = false;
            state.Devices = results.Concat(offline).Concat(privateDevs).ToList();
            var ipsKeep = new HashSet<string>(state.Devices.Select(d => d.ip).Concat(cfg.ManualIps));
            state.KnownIps = state.KnownIps.Where(ipsKeep.Contains).ToList();
            foreach (var d in state.Devices) if (!state.KnownIps.Contains(d.ip)) state.KnownIps.Add(d.ip);
            results = results.Concat(offline.Select(o => new DeviceData { serial = o.serial, ip = o.ip, mac = o.mac, model = o.model, manufacturer = o.manufacturer, is_color = o.is_color, reachable = false })).ToList();
            state.LastScan = Util.Now();
            var payload = new ReportPayload { ts = Util.Now(), hostname = Environment.MachineName, version = Util.Version, mode = state.Mode, devices = results, excluded = excluded.ToList() };
            Util.WriteAtomic(Paths.LastPayload, JsonConvert.SerializeObject(payload));
            Log.Write($"poll: {results.Count(r => r.reachable)} ok, {results.Count(r => !r.reachable)} not answering");
            return payload;
        }

        HashSet<string> ReadCommands()
        {
            var set = new HashSet<string>();
            try
            {
                foreach (var f in Directory.GetFiles(Paths.Commands, "*.cmd"))
                {
                    try { set.Add(File.ReadAllText(f).Trim().ToLowerInvariant()); File.Delete(f); } catch { }
                }
            }
            catch { }
            return set;
        }
        static void WriteResult(string name, string value)
        {
            try { File.WriteAllText(Path.Combine(Paths.Commands, name + ".result"), value); } catch { }
        }
    }
}
