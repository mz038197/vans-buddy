# Wake key source for Vans Buddy. Started by src/main/wake-key.ts. See the line protocol there.
# Keep this file ASCII only: Windows PowerShell 5.1 reads a UTF-8 file without a BOM as ANSI.
# A low-level keyboard hook (WH_KEYBOARD_LL) swallows two keys, the wake key and the dictation key,
# and reports the down and up of each one with its virtual-key code.
# In detect mode it also reports other keys (it does not swallow them).
# The helper exits when stdin closes. Windows removes the hook when the process ends.
$ErrorActionPreference = "Stop"
$src = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public static class WakeKeyHook {
  delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)] struct KB { public uint vk; public uint scan; public uint flags; public uint time; public IntPtr extra; }
  [DllImport("user32.dll", SetLastError=true)] static extern IntPtr SetWindowsHookEx(int id, HookProc fn, IntPtr mod, uint tid);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int n, IntPtr w, IntPtr l);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);

  static HookProc proc;
  static IntPtr hook = IntPtr.Zero;
  static volatile int wakeKey = 0;
  static volatile int dictationKey = 0;
  static volatile bool detecting = false;
  static readonly object outLock = new object();

  static void Emit(string s) { lock (outLock) { Console.Out.WriteLine(s); Console.Out.Flush(); } }

  static IntPtr Hook(int n, IntPtr w, IntPtr l) {
    if (n >= 0) {
      var k = (KB)Marshal.PtrToStructure(l, typeof(KB));
      int msg = w.ToInt32();
      bool down = msg == 0x100 || msg == 0x104, up = msg == 0x101 || msg == 0x105;
      bool injected = (k.flags & 0x10) != 0;
      if (!injected) {
        int vk = (int)k.vk;
        if ((wakeKey != 0 && vk == wakeKey) || (dictationKey != 0 && vk == dictationKey)) {
          if (down) Emit("DOWN " + k.vk); else if (up) Emit("UP " + k.vk);
          return (IntPtr)1; // swallow: other programs never see the wake key or the dictation key
        }
        if (detecting && down) Emit("SEEN " + k.vk);
      }
    }
    return CallNextHookEx(IntPtr.Zero, n, w, l);
  }

  public static void Run() {
    Console.OutputEncoding = new UTF8Encoding(false);
    var t = new Thread(() => {
      proc = Hook;
      hook = SetWindowsHookEx(13, proc, GetModuleHandle(null), 0); // WH_KEYBOARD_LL
      if (hook == IntPtr.Zero) { Console.Error.WriteLine("SetWindowsHookEx failed: " + Marshal.GetLastWin32Error()); Environment.Exit(2); }
      Emit("READY");
      Application.Run();
    });
    t.IsBackground = true; t.SetApartmentState(ApartmentState.STA); t.Start();
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      var p = line.Trim().Split(' ');
      int w, d;
      if (p.Length == 3 && p[0] == "keys" && int.TryParse(p[1], out w) && int.TryParse(p[2], out d)) { wakeKey = w; dictationKey = d; }
      else if (p.Length == 2 && p[0] == "detect") detecting = p[1] == "1";
    }
    if (hook != IntPtr.Zero) UnhookWindowsHookEx(hook);
    Environment.Exit(0);
  }
}
'@
Add-Type -TypeDefinition $src -ReferencedAssemblies System.Windows.Forms
[WakeKeyHook]::Run()
