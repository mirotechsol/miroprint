using System;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;

namespace MirotechMeter
{
    /// <summary>
    /// In-place updates without uninstalling: the service downloads the new installer from our server
    /// (same address and proxy as the rest of the traffic) and runs it silently. The installer keeps the
    /// existing licence/config, replaces the files and restarts the service. The new service then reopens
    /// the tray icon in every logged-on user session.
    /// </summary>
    public static class Updater
    {
        static string Dir => Path.Combine(Paths.Root, "update");
        static string Marker => Path.Combine(Paths.Root, "update", "relaunch-tray");

        public static bool IsNewer(string latest) =>
            Version.TryParse(latest ?? "", out var l) && Version.TryParse(Util.Version, out var c) && l > c;

        public static void Start(AgentConfig cfg, AgentState state)
        {
            Directory.CreateDirectory(Dir);
            var file = Path.Combine(Dir, "OmniPrint_Setup.exe");
            try { if (File.Exists(file)) File.Delete(file); } catch { }

            using (var http = new HttpClient(Cloud.MakeHandler(cfg)) { Timeout = TimeSpan.FromMinutes(10) })
            {
                http.DefaultRequestHeaders.Add("X-Agent-Token", cfg.Token);
                http.DefaultRequestHeaders.UserAgent.ParseAdd("OmniPrint/" + Util.Version);
                using (var r = http.GetAsync(state.UpdateUrl, HttpCompletionOption.ResponseHeadersRead).GetAwaiter().GetResult())
                {
                    if (!r.IsSuccessStatusCode) throw new Exception("הורדת העדכון נכשלה (HTTP " + (int)r.StatusCode + ")");
                    using (var src = r.Content.ReadAsStreamAsync().GetAwaiter().GetResult())
                    using (var dst = File.Create(file)) src.CopyTo(dst);
                }
            }
            // sanity: a Windows executable of a reasonable size (filters sometimes return an HTML block page)
            var info = new FileInfo(file);
            var head = new byte[2];
            using (var fs = File.OpenRead(file)) fs.Read(head, 0, 2);
            if (info.Length < 300_000 || head[0] != 'M' || head[1] != 'Z') { try { File.Delete(file); } catch { } throw new Exception("הקובץ שהתקבל אינו קובץ התקנה (אולי נחסם ע\"י סינון)"); }

            File.WriteAllText(Marker, Util.Version);
            Log.Write($"update: starting installer {state.LatestVersion}");
            Process.Start(new ProcessStartInfo(file, $"/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP- /LOG=\"{Path.Combine(Dir, "setup.log")}\"")
            { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Dir });
        }

        /// <summary>Called when the service starts. Returns true right after an update.</summary>
        public static bool AfterStart()
        {
            try
            {
                if (!File.Exists(Marker)) return false;
                var from = File.ReadAllText(Marker).Trim();
                File.Delete(Marker);
                if (from == Util.Version) return false;      // installer did not replace the files
                Log.Write($"update: {from} → {Util.Version}");
                LaunchTrayInUserSessions();
                return true;
            }
            catch (Exception ex) { Log.Write("after update: " + ex.Message); return false; }
        }

        // ---------- start the tray app in each active user session (the service runs in session 0) ----------
        static void LaunchTrayInUserSessions()
        {
            var exe = Process.GetCurrentProcess().MainModule.FileName;
            IntPtr list = IntPtr.Zero;
            try
            {
                if (!WTSEnumerateSessions(IntPtr.Zero, 0, 1, out list, out int count)) return;
                int size = Marshal.SizeOf(typeof(WTS_SESSION_INFO));
                for (int i = 0; i < count; i++)
                {
                    var si = (WTS_SESSION_INFO)Marshal.PtrToStructure(new IntPtr(list.ToInt64() + i * size), typeof(WTS_SESSION_INFO));
                    if (si.State != 0 /* WTSActive */) continue;
                    try { StartAsUser(si.SessionID, exe); } catch (Exception ex) { Log.Write("tray relaunch: " + ex.Message); }
                }
            }
            finally { if (list != IntPtr.Zero) WTSFreeMemory(list); }
        }

        static void StartAsUser(int session, string exe)
        {
            if (!WTSQueryUserToken(session, out IntPtr token)) return;
            IntPtr dup = IntPtr.Zero, env = IntPtr.Zero;
            try
            {
                if (!DuplicateTokenEx(token, 0x02000000 /* MAXIMUM_ALLOWED */, IntPtr.Zero, 2 /* Impersonation */, 1 /* Primary */, out dup)) return;
                CreateEnvironmentBlock(out env, dup, false);
                var si = new STARTUPINFO { cb = Marshal.SizeOf(typeof(STARTUPINFO)), lpDesktop = @"winsta0\default" };
                if (CreateProcessAsUser(dup, null, "\"" + exe + "\"", IntPtr.Zero, IntPtr.Zero, false, 0x00000400 /* UNICODE_ENVIRONMENT */,
                    env, Path.GetDirectoryName(exe), ref si, out PROCESS_INFORMATION pi))
                { CloseHandle(pi.hProcess); CloseHandle(pi.hThread); }
            }
            finally
            {
                if (env != IntPtr.Zero) DestroyEnvironmentBlock(env);
                if (dup != IntPtr.Zero) CloseHandle(dup);
                CloseHandle(token);
            }
        }

        [StructLayout(LayoutKind.Sequential)] struct WTS_SESSION_INFO { public int SessionID; [MarshalAs(UnmanagedType.LPStr)] public string pWinStationName; public int State; }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct STARTUPINFO
        {
            public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
            public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
            public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
        }
        [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

        [DllImport("wtsapi32.dll", SetLastError = true)] static extern bool WTSEnumerateSessions(IntPtr hServer, int reserved, int version, out IntPtr ppSessionInfo, out int count);
        [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr p);
        [DllImport("wtsapi32.dll", SetLastError = true)] static extern bool WTSQueryUserToken(int sessionId, out IntPtr token);
        [DllImport("advapi32.dll", SetLastError = true)] static extern bool DuplicateTokenEx(IntPtr tok, int access, IntPtr attrs, int impLevel, int tokenType, out IntPtr newTok);
        [DllImport("userenv.dll", SetLastError = true)] static extern bool CreateEnvironmentBlock(out IntPtr env, IntPtr token, bool inherit);
        [DllImport("userenv.dll", SetLastError = true)] static extern bool DestroyEnvironmentBlock(IntPtr env);
        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool CreateProcessAsUser(IntPtr token, string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, int flags, IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    }
}
