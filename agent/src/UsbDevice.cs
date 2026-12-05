using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

namespace MirotechMeter
{
    /// <summary>A USB printer as Windows exposes it (usbprint.sys device interface).</summary>
    public class UsbPrinterInfo
    {
        public string DevicePath, Description;
    }

    /// <summary>
    /// Direct, two-way access to a USB printer: IEEE-1284 Device ID, LPT status byte and PJL request/response.
    /// Uses the same device interface the Windows spooler uses (GUID_DEVINTERFACE_USBPRINT).
    /// </summary>
    public sealed class UsbPrinter : IDisposable
    {
        static readonly Guid GUID_DEVINTERFACE_USBPRINT = new Guid("28d78fad-5a12-11d1-ae5b-0000f803a8c2");
        const uint IOCTL_USBPRINT_GET_LPT_STATUS = 0x220030, IOCTL_USBPRINT_GET_1284_ID = 0x220034;
        readonly SafeFileHandle h;

        public static List<string> Diag = new List<string>();

        public static List<UsbPrinterInfo> Enumerate()
        {
            var list = new List<UsbPrinterInfo>();
            Diag.Clear();
            var g = GUID_DEVINTERFACE_USBPRINT;
            IntPtr set = SetupDiGetClassDevs(ref g, IntPtr.Zero, IntPtr.Zero, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
            if (set == IntPtr.Zero || set == new IntPtr(-1)) { Diag.Add("SetupDiGetClassDevs failed: " + Marshal.GetLastWin32Error()); return FromRegistry(list); }
            try
            {
                for (uint i = 0; ; i++)
                {
                    var did = new SP_DEVICE_INTERFACE_DATA { cbSize = Marshal.SizeOf(typeof(SP_DEVICE_INTERFACE_DATA)) };
                    if (!SetupDiEnumDeviceInterfaces(set, IntPtr.Zero, ref g, i, ref did)) { Diag.Add($"SetupAPI: {i} interface(s), stop code {Marshal.GetLastWin32Error()}"); break; }
                    SetupDiGetDeviceInterfaceDetail(set, ref did, IntPtr.Zero, 0, out int need, IntPtr.Zero);
                    IntPtr buf = Marshal.AllocHGlobal(need);
                    try
                    {
                        Marshal.WriteInt32(buf, IntPtr.Size == 8 ? 8 : 6);   // cbSize of SP_DEVICE_INTERFACE_DETAIL_DATA_W
                        var dev = new SP_DEVINFO_DATA { cbSize = Marshal.SizeOf(typeof(SP_DEVINFO_DATA)) };
                        if (!SetupDiGetDeviceInterfaceDetail(set, ref did, buf, need, out need, ref dev)) { Diag.Add($"detail #{i} failed: {Marshal.GetLastWin32Error()} (need={need}, ptr={IntPtr.Size})"); continue; }
                        var path = Marshal.PtrToStringUni(new IntPtr(buf.ToInt64() + 4));
                        list.Add(new UsbPrinterInfo { DevicePath = path, Description = Prop(set, ref dev, 0x0C /* FRIENDLYNAME */) ?? Prop(set, ref dev, 0x00 /* DEVICEDESC */) ?? "" });
                    }
                    finally { Marshal.FreeHGlobal(buf); }
                }
            }
            finally { SetupDiDestroyDeviceInfoList(set); }
            return FromRegistry(list);
        }

        /// <summary>Second way: the device-interface registry keys usbprint.sys creates (also lists unplugged ones).</summary>
        static List<UsbPrinterInfo> FromRegistry(List<UsbPrinterInfo> list)
        {
            try
            {
                using (var k = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\DeviceClasses\{28d78fad-5a12-11d1-ae5b-0000f803a8c2}"))
                {
                    if (k == null) { Diag.Add("registry: no USBPRINT interface class key"); return ScanAllClasses(list); }
                    foreach (var sub in k.GetSubKeyNames())
                    {
                        // "##?#USB#VID_04F9&PID_0123#SERIAL#{guid}" → "\\?\USB#VID_04F9&PID_0123#SERIAL#{guid}"
                        var path = @"\\?\" + sub.Substring(4);
                        string port = null, linked = null;
                        try
                        {
                            using (var dp = k.OpenSubKey(sub + @"\#\Device Parameters")) port = dp?.GetValue("Port Description") + " " + dp?.GetValue("Port Number");
                            using (var ctl = k.OpenSubKey(sub + @"\#\Control")) linked = ctl?.GetValue("Linked")?.ToString();
                        }
                        catch { }
                        Diag.Add($"registry: {sub}  port=[{port?.Trim()}]  linked(present)={linked ?? "no"}");
                        if (!list.Exists(x => string.Equals(x.DevicePath, path, StringComparison.OrdinalIgnoreCase)))
                            list.Add(new UsbPrinterInfo { DevicePath = path, Description = "(from registry) " + (port ?? "").Trim() });
                    }
                }
            }
            catch (Exception ex) { Diag.Add("registry error: " + ex.Message); }
            return ScanAllClasses(list);
        }

        /// <summary>
        /// Third way: find every device interface (any GUID) registered for devices served by usbprint.sys.
        /// Some Windows builds / drivers register the printer under a different interface class.
        /// </summary>
        static List<UsbPrinterInfo> ScanAllClasses(List<UsbPrinterInfo> list)
        {
            var ids = new List<string>();
            try
            {
                using (var q = new System.Management.ManagementObjectSearcher("SELECT DeviceID FROM Win32_PnPEntity WHERE Service='usbprint'"))
                    foreach (System.Management.ManagementObject o in q.Get()) ids.Add(o["DeviceID"].ToString().Replace('\\', '#'));
            }
            catch (Exception ex) { Diag.Add("wmi usbprint: " + ex.Message); }
            Diag.Add("usbprint devices: " + (ids.Count == 0 ? "none" : string.Join(" , ", ids)));
            if (ids.Count == 0) return list;
            try
            {
                using (var root = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\DeviceClasses"))
                    foreach (var guid in root.GetSubKeyNames())
                        using (var gk = root.OpenSubKey(guid))
                        {
                            if (gk == null) continue;
                            foreach (var sub in gk.GetSubKeyNames())
                            {
                                if (!ids.Exists(id => sub.IndexOf(id, StringComparison.OrdinalIgnoreCase) >= 0)) continue;
                                var path = @"\\?\" + sub.Substring(4);
                                Diag.Add($"interface {guid}: {path}");
                                if (!list.Exists(x => string.Equals(x.DevicePath, path, StringComparison.OrdinalIgnoreCase)))
                                    list.Add(new UsbPrinterInfo { DevicePath = path, Description = "(interface " + guid + ")" });
                            }
                        }
            }
            catch (Exception ex) { Diag.Add("class scan error: " + ex.Message); }
            return list;
        }

        static string Prop(IntPtr set, ref SP_DEVINFO_DATA dev, uint prop)
        {
            var b = new byte[1024];
            return SetupDiGetDeviceRegistryProperty(set, ref dev, prop, out _, b, b.Length, out int n) && n > 2
                ? Encoding.Unicode.GetString(b, 0, n).TrimEnd('\0') : null;
        }

        public UsbPrinter(string devicePath)
        {
            h = CreateFile(devicePath, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, IntPtr.Zero, OPEN_EXISTING, FILE_FLAG_OVERLAPPED, IntPtr.Zero);
            if (h.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
        }

        public string Get1284Id()
        {
            var b = Ioctl(IOCTL_USBPRINT_GET_1284_ID, 2048);
            if (b == null || b.Length < 2) return null;
            int len = (b[0] << 8) | b[1];                      // big-endian length, includes the 2 length bytes
            if (len < 2 || len > b.Length) len = b.Length;
            return Encoding.ASCII.GetString(b, 2, len - 2).Trim('\0', ' ');
        }

        public int? GetLptStatus()
        {
            var b = Ioctl(IOCTL_USBPRINT_GET_LPT_STATUS, 1);
            return b != null && b.Length >= 1 ? b[0] : (int?)null;
        }

        /// <summary>Sends one PJL command (wrapped in UEL) and returns what the printer answers within the timeout.</summary>
        public string Pjl(string command, int timeoutMs = 3000)
        {
            const string UEL = "\x1B%-12345X";
            Write(Encoding.ASCII.GetBytes(UEL + "@PJL\r\n" + command + "\r\n" + UEL));
            var sb = new StringBuilder();
            var end = Environment.TickCount + timeoutMs;
            while (Environment.TickCount < end)
            {
                var chunk = Read(4096, Math.Min(800, Math.Max(50, end - Environment.TickCount)));
                if (chunk == null || chunk.Length == 0) { if (sb.Length > 0) break; continue; }
                sb.Append(Encoding.ASCII.GetString(chunk));
                if (sb.ToString().IndexOf('\f') >= 0) break;     // PJL replies end with a form feed
            }
            return sb.ToString();
        }

        /// <summary>Reads and drops anything still waiting from a previous answer.</summary>
        public void Drain() { for (int i = 0; i < 5; i++) { var c = Read(4096, 150); if (c == null || c.Length == 0) break; } }

        // ---------- overlapped I/O with timeouts ----------
        void Write(byte[] data)
        {
            using (var ev = new ManualResetEvent(false))
            {
                var ov = new NativeOverlapped { EventHandle = ev.SafeWaitHandle.DangerousGetHandle() };
                var pin = GCHandle.Alloc(data, GCHandleType.Pinned);      // the buffer must not move while the write is in flight
                try
                {
                    if (!WriteFile(h, pin.AddrOfPinnedObject(), data.Length, IntPtr.Zero, ref ov))
                    {
                        int e = Marshal.GetLastWin32Error();
                        if (e != ERROR_IO_PENDING) throw new Win32Exception(e);
                        if (!ev.WaitOne(5000)) { CancelIo(h); GetOverlappedResult(h, ref ov, out _, true); throw new TimeoutException("המדפסת לא קיבלה את הפקודה (תפוסה או כבויה?)"); }
                    }
                    GetOverlappedResult(h, ref ov, out _, false);
                }
                finally { pin.Free(); }
            }
        }

        byte[] Read(int max, int timeoutMs)
        {
            var buf = new byte[max];
            using (var ev = new ManualResetEvent(false))
            {
                var ov = new NativeOverlapped { EventHandle = ev.SafeWaitHandle.DangerousGetHandle() };
                var pin = GCHandle.Alloc(buf, GCHandleType.Pinned);
                try
                {
                    if (!ReadFile(h, pin.AddrOfPinnedObject(), max, IntPtr.Zero, ref ov))
                    {
                        int e = Marshal.GetLastWin32Error();
                        if (e != ERROR_IO_PENDING) return null;
                        if (!ev.WaitOne(timeoutMs)) { CancelIo(h); GetOverlappedResult(h, ref ov, out _, true); return null; }
                    }
                    if (!GetOverlappedResult(h, ref ov, out int n, false) || n <= 0) return null;
                    var r = new byte[n]; Array.Copy(buf, r, n); return r;
                }
                finally { pin.Free(); }
            }
        }

        byte[] Ioctl(uint code, int outSize)
        {
            var buf = new byte[outSize];
            using (var ev = new ManualResetEvent(false))
            {
                var ov = new NativeOverlapped { EventHandle = ev.SafeWaitHandle.DangerousGetHandle() };
                var pin = GCHandle.Alloc(buf, GCHandleType.Pinned);
                try
                {
                    if (!DeviceIoControl(h, code, IntPtr.Zero, 0, pin.AddrOfPinnedObject(), outSize, IntPtr.Zero, ref ov))
                    {
                        int e = Marshal.GetLastWin32Error();
                        if (e != ERROR_IO_PENDING) return null;
                        if (!ev.WaitOne(3000)) { CancelIo(h); GetOverlappedResult(h, ref ov, out _, true); return null; }
                    }
                    if (!GetOverlappedResult(h, ref ov, out int n, false)) return null;
                    var r = new byte[n]; Array.Copy(buf, r, n); return r;
                }
                finally { pin.Free(); }
            }
        }

        public void Dispose() => h?.Dispose();

        // ---------- Win32 ----------
        const uint GENERIC_READ = 0x80000000, GENERIC_WRITE = 0x40000000, FILE_SHARE_READ = 1, FILE_SHARE_WRITE = 2, OPEN_EXISTING = 3, FILE_FLAG_OVERLAPPED = 0x40000000;
        const int DIGCF_PRESENT = 0x2, DIGCF_DEVICEINTERFACE = 0x10, ERROR_IO_PENDING = 997;

        [StructLayout(LayoutKind.Sequential)] struct SP_DEVICE_INTERFACE_DATA { public int cbSize; public Guid InterfaceClassGuid; public int Flags; public IntPtr Reserved; }
        [StructLayout(LayoutKind.Sequential)] struct SP_DEVINFO_DATA { public int cbSize; public Guid ClassGuid; public int DevInst; public IntPtr Reserved; }

        [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr SetupDiGetClassDevs(ref Guid g, IntPtr enumerator, IntPtr hwnd, int flags);
        [DllImport("setupapi.dll", SetLastError = true)] static extern bool SetupDiEnumDeviceInterfaces(IntPtr set, IntPtr devInfo, ref Guid g, uint index, ref SP_DEVICE_INTERFACE_DATA did);
        [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr set, ref SP_DEVICE_INTERFACE_DATA did, IntPtr detail, int size, out int need, IntPtr devInfo);
        [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr set, ref SP_DEVICE_INTERFACE_DATA did, IntPtr detail, int size, out int need, ref SP_DEVINFO_DATA dev);
        [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool SetupDiGetDeviceRegistryProperty(IntPtr set, ref SP_DEVINFO_DATA dev, uint prop, out uint type, byte[] buf, int size, out int need);
        [DllImport("setupapi.dll")] static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr sa, uint disp, uint flags, IntPtr tmpl);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool WriteFile(SafeFileHandle h, IntPtr buf, int n, IntPtr written, ref NativeOverlapped ov);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadFile(SafeFileHandle h, IntPtr buf, int n, IntPtr read, ref NativeOverlapped ov);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool DeviceIoControl(SafeFileHandle h, uint code, IntPtr inBuf, int inSize, IntPtr outBuf, int outSize, IntPtr ret, ref NativeOverlapped ov);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetOverlappedResult(SafeFileHandle h, ref NativeOverlapped ov, out int n, bool wait);
        [DllImport("kernel32.dll")] static extern bool CancelIo(SafeFileHandle h);
    }
}
