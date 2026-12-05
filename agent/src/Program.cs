using System;
using System.IO;
using System.Linq;
using System.ServiceProcess;
using System.Threading;
using System.Windows.Forms;

namespace MirotechMeter
{
    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            var a = args.Select(x => x.ToLowerInvariant()).ToArray();

            // run as Windows service (installed by setup with: OmniPrint.exe --service)
            if (a.Contains("--service"))
            {
                ServiceBase.Run(new MeterService());
                return 0;
            }
            // debug: run the engine in the foreground
            if (a.Contains("--console"))
            {
                var stop = new ManualResetEvent(false);
                Console.CancelKeyPress += (s, e) => { e.Cancel = true; stop.Set(); };
                new Engine(stop).Run();
                return 0;
            }
            // installer helper: make this PC a USB station
            var si = Array.IndexOf(a, "--set-role");
            if (si >= 0 && args.Length > si + 1)
            {
                Paths.Ensure();
                var cfg = AgentConfig.Load();
                cfg.Role = args[si + 1].Trim().ToLowerInvariant() == "usb" ? "usb" : "main";
                cfg.Save();
                return 0;
            }
            // installer helper: write config from token
            var ti = Array.IndexOf(a, "--configure");
            if (ti >= 0 && args.Length > ti + 2)
            {
                Paths.Ensure();
                var cfg = AgentConfig.Load();
                cfg.Token = args[ti + 1].Trim();
                cfg.Server = args[ti + 2].Trim();
                var ri = Array.IndexOf(a, "--role");
                if (ri >= 0 && args.Length > ri + 1) cfg.Role = args[ri + 1].Trim().ToLowerInvariant() == "usb" ? "usb" : "main";
                cfg.Save();
                return cfg.Valid ? 0 : 2;
            }

            // tray UI – one per user session
            using (var mutex = new Mutex(true, @"Local\MirotechMeterTray", out bool first))
            {
                if (!first)
                {
                    try { Paths.Ensure(); File.WriteAllText(Path.Combine(Paths.Commands, "show.ui"), "1"); } catch { }
                    return 0;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new TrayContext(a.Contains("--show")));
            }
            return 0;
        }
    }
}
