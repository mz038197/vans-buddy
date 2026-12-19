# Trial A of VC-329: turn the pages of a running slide show without taking the foreground window.
# Started by src/trial/page-turns.ts. THROWAWAY code. It does not go to main.
# Keep this file ASCII only: Windows PowerShell 5.1 reads a UTF-8 file without a BOM as ANSI.
#
# It has three stages. compare: each way to turn a page, once forward and once back. full: -Plan with the first way that
# works. other: the short -OtherPlan on the other display, when there is one and when there is time.
#
# Arguments: -Plan "NNP..." (N = next page, P = previous page), -OtherPlan, -Window <handle of the trial window>,
# -TextBase64, -ProbeBase64, -OtherBase64 <UTF-8 text to type in the stage full, compare, other>.
# -CompileOnly: compile the C# and exit. -DryRun: the same steps with a fake slide show and no typing,
# so a test touches no window, no key and no PowerPoint. -FakeWorks <ways>: the ways that turn a page in a dry run
# (with -FakeDisplay only for com: the other ways send real messages to the fake slide show).
# -FakeDisplay <n>: with -DryRun, the fake slide show is an invisible window that covers display n, and it asks for
# the click. The line "click" on stdin stands for that click.
# -FrontOnly: bring -Window to the foreground, say if it worked, and exit.
#
# Output, one JSON object per line:
#   {"event":"input-method","layout":"0404","open":1,"mode":1}   the input method of the trial window before the typing
#   {"event":"show-open","x":960,"y":540}       a slide show runs, with its middle there (real pixels); the trial window
#                                               takes the foreground now
#   {"event":"target","focus":"...","children":"..."}   the windows inside the slide show
#   {"event":"focus-needed"}                    the trial window did not get the foreground: the teacher must click it
#   {"event":"stage","name":"full"}             the trial window has the foreground; waits for the line "go"
#   {"event":"try","method":"com","key":"N","from":3,"to":4,"target":"...","error":"","stolen":""}
#   {"event":"chosen","method":"com"}
#   {"event":"turn","stage":"full","n":1,"key":"N","from":3,"to":4,"error":""}
#   {"event":"foreground","process":"..."}      another window took the foreground
#   {"event":"stage-end","name":"full"}         all keys are sent; waits for the line "go"
#   {"event":"other-skipped","reason":"..."}    one-display, time, or not-moved
#   {"event":"stopped","reason":"..."}          the teacher stopped it, or it could not go on
#   {"event":"done"}
#   {"event":"presenter","was":0,"now":0,"registryWas":"0","registryNow":"0"}   the Presenter View setting before and after
# It stops when stdin closes.
param(
  [string]$Plan = "",
  [string]$TextBase64 = "",
  [long]$Window = 0,
  [int]$TurnEveryMs = 1500,
  [string]$OtherPlan = "",
  [string]$ProbeBase64 = "",
  [string]$OtherBase64 = "",
  [int]$OtherBeforeSeconds = 600,
  [string]$FakeWorks = "com",
  [int]$FakeDisplay = 0,
  [switch]$FrontOnly,
  [switch]$CompileOnly,
  [switch]$DryRun
)
$ErrorActionPreference = "Stop"
$startedAt = Get-Date
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$src = @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public static class PageTurnDesk {
  delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int obj, int child, uint thread, uint time);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc fn, uint pid, uint tid, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", SetLastError=true)] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint data; public uint flags; public uint time; public IntPtr extra; }
  // The mouse member gives the union its real size.
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }

  static readonly object outLock = new object();
  static IntPtr trialWindow;
  static WinEventProc proc; // keep a reference, so the hook stays alive
  static volatile bool watching = false;
  static volatile bool typingDone = false;
  public static volatile bool Stop = false;
  public static volatile bool Clicked = false;
  public static volatile bool Go = false;

  public static void Emit(string json) { lock (outLock) { Console.Out.WriteLine(json); Console.Out.Flush(); } }

  public static void WatchStdin() {
    var t = new Thread(() => { string line; while ((line = Console.In.ReadLine()) != null) { if (line == "click") Clicked = true; if (line == "go") Go = true; } Stop = true; });
    t.IsBackground = true;
    t.Start();
  }

  // The hook needs a thread with a message loop.
  public static void UseWindow(long handle) {
    trialWindow = (IntPtr)handle;
    var hooked = new ManualResetEvent(false);
    var t = new Thread(() => {
      proc = OnForeground;
      SetWinEventHook(3, 3, IntPtr.Zero, proc, 0, 0, 0); // EVENT_SYSTEM_FOREGROUND
      hooked.Set();
      Application.Run();
    });
    t.IsBackground = true;
    t.SetApartmentState(ApartmentState.STA);
    t.Start();
    hooked.WaitOne();
  }

  [StructLayout(LayoutKind.Sequential)] struct RECT { public int left; public int top; public int right; public int bottom; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  static readonly IntPtr PER_MONITOR = (IntPtr)(-4);

  // The middle in real pixels. powershell.exe does not know about scaled displays: without PER_MONITOR, Windows
  // says that a 2880x1800 display at 200% is 1440x900.
  public static int[] Middle(long hwnd) {
    IntPtr before = SetThreadDpiAwarenessContext(PER_MONITOR);
    try {
      RECT r;
      if (!GetWindowRect((IntPtr)hwnd, out r)) return null;
      return new int[] { (r.left + r.right) / 2, (r.top + r.bottom) / 2 };
    } finally { SetThreadDpiAwarenessContext(before); }
  }

  delegate bool MonitorProc(IntPtr monitor, IntPtr dc, ref RECT r, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorProc fn, IntPtr data);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateWindowEx(int ex, string cls, string name, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
  // An invisible window (no WS_VISIBLE) with the size of display n (1 = the first).
  // It has a window inside, like PowerPoint: that one turns the page for an arrow key and ignores the wheel.
  // So a rehearsal really sends the messages, on a thread that reads them.
  delegate IntPtr WndProc(IntPtr h, uint m, IntPtr w, IntPtr l);
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct WNDCLASS { public uint style; public WndProc proc; public int a, b; public IntPtr instance, icon, cursor, brush; public string menu, name; }
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern ushort RegisterClass(ref WNDCLASS c);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr DefWindowProc(IntPtr h, uint m, IntPtr w, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr w, l; public uint time; public int x, y; }
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetMessage(out MSG m, IntPtr h, uint min, uint max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr DispatchMessage(ref MSG m);
  public static volatile int FakePage = 0;
  static readonly WndProc fakePane = delegate(IntPtr h, uint m, IntPtr w, IntPtr l) {
    if (m == 0x100 && (int)w == 0x27) FakePage++;
    if (m == 0x100 && (int)w == 0x25) FakePage--;
    return DefWindowProc(h, m, w, l);
  };
  public static long FakeShow(int n) {
    long made = 0;
    var ready = new ManualResetEvent(false);
    var t = new Thread(delegate() {
      SetThreadDpiAwarenessContext(PER_MONITOR);
      var c = new WNDCLASS(); c.proc = fakePane; c.name = "paneClassDC"; RegisterClass(ref c);
      var all = new System.Collections.Generic.List<RECT>();
      EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr m, IntPtr dc, ref RECT r, IntPtr d) { all.Add(r); return true; }, IntPtr.Zero);
      RECT on = all[n - 1];
      IntPtr show = CreateWindowEx(0, "STATIC", "VC-329 fake show", 0x80000000, on.left, on.top, on.right - on.left, on.bottom - on.top, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
      CreateWindowEx(0, "paneClassDC", "Slide Show", 0x40000000, 0, 0, 100, 100, show, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
      made = (long)show;
      ready.Set();
      // Not Application.Run: it takes the arrow keys for itself.
      MSG msg; while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) DispatchMessage(ref msg);
    });
    t.IsBackground = true; t.Start(); ready.WaitOne();
    return made;
  }
  // Only the thread that made a window can destroy it. WM_CLOSE makes it do that.
  public static void EndFakeShow(long show) { IntPtr result; SendMessageTimeout((IntPtr)show, 0x10, IntPtr.Zero, IntPtr.Zero, 2, 1000, out result); }

  // Move the slide show to the first other display, without giving it the foreground. "ok", "one-display" or "not-moved".
  public static string MoveToOther(long show) {
    IntPtr before = SetThreadDpiAwarenessContext(PER_MONITOR);
    try {
      var all = new System.Collections.Generic.List<RECT>();
      EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr m, IntPtr dc, ref RECT r, IntPtr d) { all.Add(r); return true; }, IntPtr.Zero);
      if (all.Count < 2) return "one-display";
      int[] at = Middle(show);
      RECT to = all.Find(delegate(RECT r) { return !Holds(r, at); });
      for (int i = 0; i < 3; i++) {
        SetWindowPos((IntPtr)show, IntPtr.Zero, to.left, to.top, to.right - to.left, to.bottom - to.top, 0x14); // NOZORDER, NOACTIVATE
        Thread.Sleep(300);
        RECT now; GetWindowRect((IntPtr)show, out now);
        if (Math.Abs(now.left - to.left) < 4 && Math.Abs(now.top - to.top) < 4 && Math.Abs(now.right - to.right) < 4 && Math.Abs(now.bottom - to.bottom) < 4) return "ok";
      }
      return "not-moved";
    } finally { SetThreadDpiAwarenessContext(before); }
  }
  static bool Holds(RECT r, int[] p) { return p[0] >= r.left && p[0] < r.right && p[1] >= r.top && p[1] < r.bottom; }
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int height, uint flags);

  // The window inside the slide show that gets the keys when the slide show is in front.
  [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO { public int size; public int flags; public IntPtr active; public IntPtr focus; public IntPtr capture; public IntPtr menu; public IntPtr move; public IntPtr caret; public RECT caretRect; }
  delegate bool WindowProc(IntPtr h, IntPtr data);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, WindowProc fn, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", SetLastError=true)] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
  static IntPtr keyTarget;
  public static string Describe(IntPtr h) {
    if (h == IntPtr.Zero) return "";
    var s = new StringBuilder(200); GetClassName(h, s, 200);
    return s.ToString() + " 0x" + h.ToString("X");
  }
  // The input method of the trial window. "mode" bit 1: Chinese. -1: no answer.
  [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
  [DllImport("imm32.dll")] static extern IntPtr ImmGetDefaultIMEWnd(IntPtr h);
  static long AskInputMethod(long what) { IntPtr result; return SendMessageTimeout(ImmGetDefaultIMEWnd(GetForegroundWindow()), 0x283, (IntPtr)what, IntPtr.Zero, 2, 300, out result) == IntPtr.Zero ? -1 : (long)result; }
  public static string InputMethod() {
    uint pid; long layout = (long)GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), out pid));
    return "{\"event\":\"input-method\",\"layout\":\"" + (layout & 0xFFFF).ToString("X4") + "\",\"open\":" + AskInputMethod(5) + ",\"mode\":" + AskInputMethod(1) + "}";
  }
  // Call it while the slide show still has the foreground: the focus of its thread is gone later.
  public static string[] FindTarget(long show) {
    uint pid; var info = new GUITHREADINFO(); info.size = Marshal.SizeOf(typeof(GUITHREADINFO));
    GetGUIThreadInfo(GetWindowThreadProcessId((IntPtr)show, out pid), ref info);
    var children = new System.Collections.Generic.List<IntPtr>();
    EnumChildWindows((IntPtr)show, delegate(IntPtr h, IntPtr d) { children.Add(h); return true; }, IntPtr.Zero);
    keyTarget = IsChild((IntPtr)show, info.focus) ? info.focus : children.Find(delegate(IntPtr h) { return Describe(h).StartsWith("paneClassDC"); });
    return new string[] { Describe(info.focus), string.Join(", ", children.ConvertAll<string>(Describe).ToArray()) };
  }
  public static string KeyTarget() { return Describe(keyTarget); }

  // One page with a message to the window inside the slide show. It throws when Windows reports an error.
  public static void TurnByMessage(string method, bool next, long show) {
    if (keyTarget == IntPtr.Zero) throw new Exception("no window inside the slide show");
    if (method == "wheel") {
      int[] at = Middle(show);
      long where = (at[1] & 0xFFFFL) * 65536 + (at[0] & 0xFFFFL);
      if (!PostMessage(keyTarget, 0x20A, (IntPtr)((next ? -120L : 120L) << 16), (IntPtr)where)) throw new Exception("PostMessage failed: " + Marshal.GetLastWin32Error());
      return;
    }
    // An arrow key: down and up.
    int vk = next ? 0x27 : 0x25, scan = next ? 0x4D : 0x4B;
    long down = 1L + scan * 65536L + (1L << 24), up = down + (1L << 30) + (1L << 31);
    bool post = method == "key-post";
    foreach (long l in new long[] { down, up }) {
      uint msg = l == down ? 0x100u : 0x101u;
      IntPtr result;
      bool ok = post ? PostMessage(keyTarget, msg, (IntPtr)vk, (IntPtr)l) : SendMessageTimeout(keyTarget, msg, (IntPtr)vk, (IntPtr)l, 2, 1000, out result) != IntPtr.Zero;
      if (!ok) throw new Exception((post ? "PostMessage" : "SendMessageTimeout") + " failed: " + Marshal.GetLastWin32Error());
    }
  }

  // Windows lets a thread change the foreground when it shares the input of the foreground thread.
  public static void TakeForeground() {
    uint pid, me = GetCurrentThreadId(), other = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    bool attached = other != 0 && other != me && AttachThreadInput(me, other, true);
    BringWindowToTop(trialWindow);
    SetForegroundWindow(trialWindow);
    if (attached) AttachThreadInput(me, other, false);
  }

  static void OnForeground(IntPtr hook, uint ev, IntPtr hwnd, int obj, int child, uint thread, uint time) {
    if (!watching || hwnd == trialWindow) return;
    uint pid;
    GetWindowThreadProcessId(hwnd, out pid);
    Emit("{\"event\":\"foreground\",\"process\":\"" + NameOf(pid) + "\"}");
  }
  static string NameOf(uint pid) { try { return Process.GetProcessById((int)pid).ProcessName.Replace("\\", "").Replace("\"", ""); } catch (Exception) { return "unknown"; } }
  // "" when the trial window has the foreground, else the program that has it.
  public static string Thief() { if (HasForeground()) return ""; uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid); return NameOf(pid); }

  public static bool HasForeground() { return GetForegroundWindow() == trialWindow; }
  public static void StartWatching() { watching = true; }
  public static void StopWatching() { watching = false; }

  // Type with the real input queue. It never types into another window: it stops when it loses the foreground.
  public static void StartTyping(string text, int everyMs) {
    typingDone = false;
    var t = new Thread(() => {
      foreach (char c in text) {
        if (Stop || !HasForeground()) break;
        var down = new INPUT(); down.type = 1; down.u.ki.scan = c; down.u.ki.flags = 4; // KEYEVENTF_UNICODE
        var up = down; up.u.ki.flags = 4 | 2;
        SendInput(2, new INPUT[] { down, up }, Marshal.SizeOf(typeof(INPUT)));
        Thread.Sleep(everyMs);
      }
      typingDone = true;
    });
    t.IsBackground = true;
    t.Start();
  }

  public static bool TypingDone() { return typingDone; }
}
'@
Add-Type -TypeDefinition $src -ReferencedAssemblies System.Windows.Forms
if ($CompileOnly) { [PageTurnDesk]::Emit('{"event":"compiled"}'); exit 0 }

if ($FrontOnly) {
  [PageTurnDesk]::UseWindow($Window)
  for ($try = 0; $try -lt 5 -and -not [PageTurnDesk]::HasForeground(); $try++) {
    [PageTurnDesk]::TakeForeground()
    Start-Sleep -Milliseconds 300
  }
  [PageTurnDesk]::Emit((@{ event = "front"; tries = $try; otherInFront = [PageTurnDesk]::Thief() } | ConvertTo-Json -Compress))
  exit 0
}

function Send-Event($data) { [PageTurnDesk]::Emit(($data | ConvertTo-Json -Compress)) }

# PowerPoint answers "busy" (RPC_E_CALL_REJECTED) for a moment now and then. Try again.
# $call sees the variables of this function too, so do not name one like a variable of a caller ($i).
function Invoke-Office([scriptblock]$call) {
  for ($officeTry = 0; ; $officeTry++) {
    try { return & $call } catch {
      if ($officeTry -ge 20) { throw }
      Start-Sleep -Milliseconds 100
    }
  }
}

$script:app = $null; $script:deck = $null; $script:show = $null; $script:page = 0; $script:showWindow = [long]0

function Add-Slides($deck, [int]$slides) {
  for ($i = 1; $i -le $slides; $i++) {
    if ([PageTurnDesk]::Stop -and -not $DryRun) { throw "stopped" }
    $slide = Invoke-Office { $deck.Slides.Add($i, 11) } # ppLayoutTitleOnly
    Invoke-Office { $slide.Shapes.Item(1).TextFrame.TextRange.Text = "$([char]0x7B2C) $i $([char]0x9801)" } | Out-Null
  }
}

# The part of a deck that Add-Slides uses. Add accepts only the next index, so a wrong index shows.
function New-FakeDeck {
  $script:fakeRanges = New-Object System.Collections.ArrayList
  $all = New-Object PSObject
  $all | Add-Member ScriptMethod Add {
    param($index, $layout)
    if ($index -ne $script:fakeRanges.Count + 1) { throw "bad slide index $index" }
    $range = New-Object PSObject -Property @{ Text = "" }
    [void]$script:fakeRanges.Add($range)
    $shape = New-Object PSObject -Property @{ TextFrame = (New-Object PSObject -Property @{ TextRange = $range }) }
    $shapes = New-Object PSObject -Property @{ Shape = $shape }
    $shapes | Add-Member ScriptMethod Item { param($n) $this.Shape }
    New-Object PSObject -Property @{ Shapes = $shapes }
  }
  New-Object PSObject -Property @{ Slides = $all }
}

$script:settings = $null
$script:presenterWas = $null # not known yet

# The Presenter View setting can belong to the teacher and not only to this deck. So it is off only while a show opens.
function Set-Presenter([int]$to) { Invoke-Office { if ([int]$script:settings.ShowPresenterView -ne $to) { $script:settings.ShowPresenterView = $to } } }
function Read-PresenterRegistry { [string](Get-ItemProperty "HKCU:\Software\Microsoft\Office\16.0\PowerPoint\Options" -ErrorAction SilentlyContinue).UseMonMgr }

function Open-Deck([int]$slides) {
  if ($DryRun) {
    Add-Slides (New-FakeDeck) $slides
    Send-Event @{ event = "slides"; titles = @($script:fakeRanges | ForEach-Object { $_.Text }) }
    return
  }
  $script:registryWas = Read-PresenterRegistry
  $script:app = New-Object -ComObject PowerPoint.Application
  $script:deck = Invoke-Office { $script:app.Presentations.Add(-1) }
  Add-Slides $script:deck $slides
  $script:settings = Invoke-Office { $script:deck.SlideShowSettings }
  $script:presenterWas = [int](Invoke-Office { $script:settings.ShowPresenterView })
}

# One page. Returns each error, also when a later try worked. COM can be busy: try again, but only while the page is the same.
function Invoke-Turn([string]$method, [bool]$next, [int]$from) {
  $problems = @()
  for ($try = 0; $try -lt 3; $try++) {
    try { Send-Page $method $next | Out-Null; break } catch { $problems += $_.Exception.Message }
    if ($method -ne "com") { break }
    Start-Sleep -Milliseconds 100
    if ((Get-Page) -ne $from) { break }
  }
  return ($problems -join " / ")
}
function Set-FakePage([int]$to) { $script:page = $to; [PageTurnDesk]::FakePage = $to }

# Run the slide show. $other: on the display where it does not open by itself. Returns "ok" or why it did not work.
function Start-Show([int]$first, [bool]$other) {
  if ($DryRun) {
    Set-FakePage $first
    if (-not $FakeDisplay) { return $(if ($other) { "one-display" } else { "ok" }) }
    if ($script:showWindow) { [PageTurnDesk]::EndFakeShow($script:showWindow) }
    $script:showWindow = [PageTurnDesk]::FakeShow($FakeDisplay)
  } else {
    if ($script:show) { Invoke-Office { $script:show.View.Exit() } | Out-Null; Start-Sleep -Milliseconds 500 }
    Set-Presenter 0
    try { $script:show = Invoke-Office { $script:settings.Run() } } finally {
      # The show is open, so an error here must not end it. Close-Show tries again.
      try { Set-Presenter $script:presenterWas } catch { [Console]::Error.WriteLine($_.Exception.Message) }
    }
    Invoke-Office { $script:show.View.GotoSlide($first) } | Out-Null
    $script:showWindow = [long](Invoke-Office { $script:show.HWND })
    Start-Sleep -Milliseconds 300
  }
  $found = [PageTurnDesk]::FindTarget($script:showWindow)
  Send-Event @{ event = "target"; focus = $found[0]; children = $found[1] }
  if ($other) { return [PageTurnDesk]::MoveToOther($script:showWindow) }
  return "ok"
}
function Get-Page { if ($FakeDisplay) { return [PageTurnDesk]::FakePage }; if ($DryRun) { return $script:page }; return [int](Invoke-Office { $script:show.View.CurrentShowPosition }) }

# One page with one of the ways. An error goes to Invoke-Turn.
function Send-Page([string]$method, [bool]$next) {
  if ($DryRun -and ($method -eq "com" -or -not $FakeDisplay)) {
    if ($method -in $FakeWorks.Split(",")) { Set-FakePage ((Get-Page) + $(if ($next) { 1 } else { -1 })) }
    return
  }
  if ($method -eq "com") { if ($next) { $script:show.View.Next() } else { $script:show.View.Previous() } }
  else { [PageTurnDesk]::TurnByMessage($method, $next, $script:showWindow) }
}

function Close-Show {
  if ($DryRun -or -not $script:app) { return }
  $now = "unknown"
  try { if ($null -ne $script:presenterWas) { Set-Presenter $script:presenterWas; $now = [int](Invoke-Office { $script:settings.ShowPresenterView }) } } catch { [Console]::Error.WriteLine($_.Exception.Message) }
  # Only the trial deck. The script refuses to start when PowerPoint already runs, so Quit closes nothing else.
  try { if ($script:deck) { $script:deck.Saved = -1; $script:deck.Close() } } catch { }
  try { if ($script:app.Presentations.Count -eq 0) { $script:app.Quit() } } catch { }
  # PowerPoint can write its settings when it ends. It ends when nothing here holds it.
  $script:show = $null; $script:settings = $null; $script:deck = $null; $script:app = $null
  [GC]::Collect(); [GC]::WaitForPendingFinalizers()
  $limit = (Get-Date).AddSeconds(4)
  while ((Get-Process POWERPNT -ErrorAction SilentlyContinue) -and (Get-Date) -lt $limit) { Start-Sleep -Milliseconds 100 }
  Send-Event @{ event = "presenter"; was = $script:presenterWas; now = $now; registryWas = $script:registryWas; registryNow = (Read-PresenterRegistry) }
}

function Test-Stop { if ([PageTurnDesk]::Stop) { throw "stopped" } }

# The trial window reads its box and shows the next screen. Then it says "go".
function Wait-Go {
  if ($DryRun -and -not $FakeDisplay) { return }
  $limit = (Get-Date).AddSeconds(5)
  while (-not [PageTurnDesk]::Go -and -not [PageTurnDesk]::Stop -and (Get-Date) -lt $limit) { Start-Sleep -Milliseconds 30 }
  [PageTurnDesk]::Go = $false
}

# Tell the trial window where the slide show is, and wait until the trial window has the foreground.
function Wait-Front {
  $opened = @{ event = "show-open" }
  if ($script:showWindow) {
    $middle = [PageTurnDesk]::Middle($script:showWindow)
    if ($middle) { $opened.x = $middle[0]; $opened.y = $middle[1] }
  }
  [PageTurnDesk]::Clicked = $false
  Send-Event $opened
  if ($FakeDisplay) {
    Start-Sleep -Milliseconds 1000
    Send-Event @{ event = "focus-needed" }
    while (-not [PageTurnDesk]::Clicked -and -not [PageTurnDesk]::Stop) { Start-Sleep -Milliseconds 50 }
  }
  if ($DryRun) { Test-Stop; return }
  # First the trial window takes the foreground by itself. Then this helper tries. Then the teacher clicks.
  Start-Sleep -Milliseconds 1200
  for ($try = 0; $try -lt 5 -and -not [PageTurnDesk]::HasForeground(); $try++) {
    [PageTurnDesk]::TakeForeground()
    Start-Sleep -Milliseconds 400
  }
  $limit = (Get-Date).AddSeconds(180); $asked = $false
  while (-not [PageTurnDesk]::HasForeground() -and (Get-Date) -lt $limit) {
    Test-Stop
    if (-not $asked) { Send-Event @{ event = "focus-needed" }; $asked = $true }
    Start-Sleep -Milliseconds 200
  }
  if (-not [PageTurnDesk]::HasForeground()) { throw "no-focus" }
  # After a click, let the hand leave the mouse.
  if ($asked) { Start-Sleep -Milliseconds 1000 }
}

function Start-Stage([string]$name, [string]$text, [int]$seconds) {
  Test-Stop
  Send-Event @{ event = "stage"; name = $name }
  Wait-Go
  Test-Stop
  # It only reads. A rehearsal does it too, for the window that is in front then.
  if ($name -eq "compare" -and ($FakeDisplay -or -not $DryRun)) { try { [PageTurnDesk]::Emit([PageTurnDesk]::InputMethod()) } catch { [Console]::Error.WriteLine($_.Exception.Message) } }
  if ($DryRun) { return }
  # In the stage compare, each try looks for a thief itself.
  if ($name -ne "compare") { [PageTurnDesk]::StartWatching() }
  # The text takes as long as the page turns, so every turn happens while keys arrive.
  [PageTurnDesk]::StartTyping($text, [int]($seconds * 1000 / [Math]::Max(1, $text.Length)))
}
function Stop-Stage([string]$name) {
  if (-not $DryRun) {
    $limit = (Get-Date).AddSeconds(15)
    while (-not [PageTurnDesk]::TypingDone() -and (Get-Date) -lt $limit) { Start-Sleep -Milliseconds 100 }
    Start-Sleep -Milliseconds 500
    [PageTurnDesk]::StopWatching()
  }
  Test-Stop
  Send-Event @{ event = "stage-end"; name = $name }
  Wait-Go
}

# Try each way one page forward and one page back. Returns the first one that works, or "".
function Compare-Methods([int]$first, [int]$waitMs) {
  $chosen = ""
  foreach ($method in "com", "key-post", "key-send", "wheel") {
    $good = $true
    foreach ($next in $true, $false) {
      Test-Stop
      $from = Get-Page
      $problem = Invoke-Turn $method $next $from
      Start-Sleep -Milliseconds $waitMs
      $to = Get-Page
      $thief = $(if ($DryRun) { "" } else { [PageTurnDesk]::Thief() })
      $target = $(if ($method -eq "com") { "SlideShowView" } elseif ($DryRun -and -not $FakeDisplay) { "fake" } else { [PageTurnDesk]::KeyTarget() })
      Send-Event @{ event = "try"; method = $method; key = $(if ($next) { "N" } else { "P" }); from = $from; to = $to; target = $target; error = $problem; stolen = $thief }
      if ($thief -or $to -ne $from + $(if ($next) { 1 } else { -1 })) { $good = $false }
      if ($thief) { [PageTurnDesk]::TakeForeground(); Start-Sleep -Milliseconds 400 }
    }
    if ($good -and -not $chosen) { $chosen = $method }
    # The next way starts on the same page.
    if ((Get-Page) -ne $first) { if ($DryRun) { Set-FakePage $first } else { Invoke-Office { $script:show.View.GotoSlide($first) } | Out-Null; Start-Sleep -Milliseconds 300 } }
  }
  return $chosen
}

function Invoke-Plan([string]$stage, [string]$plan, [string]$method, [int]$waitMs) {
  $n = 0
  foreach ($key in $plan.ToCharArray()) {
    Test-Stop
    $n++
    $from = Get-Page
    # A way that worked in the stage compare can still fail now. Then the page stays, and that is the result.
    $problem = Invoke-Turn $method ($key -eq 'N') $from
    Start-Sleep -Milliseconds $waitMs
    Send-Event @{ event = "turn"; stage = $stage; n = $n; key = [string]$key; from = $from; to = (Get-Page); error = $problem }
  }
}

function Read-Text([string]$base64) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($base64)) }
$running = $false
[PageTurnDesk]::WatchStdin()
if (-not $DryRun -and (Get-Process POWERPNT -ErrorAction SilentlyContinue)) {
  Send-Event @{ event = "stopped"; reason = "powerpoint-open" }
  exit 0
}
$compareMs = 900; $otherMs = 1000
if ($DryRun) { $compareMs = $otherMs = $TurnEveryMs = $(if ($FakeDisplay) { 250 } else { 0 }) }
try {
  $depth = 0; $low = 0; $high = 0
  foreach ($key in $Plan.ToCharArray()) {
    if ($key -eq 'N') { $depth++ } else { $depth-- }
    $low = [Math]::Min($low, $depth); $high = [Math]::Max($high, $depth)
  }
  # One spare page on each side, so a wrong extra turn shows up as a wrong page.
  $first = 2 - $low
  Open-Deck ($first + $high + 1)
  [void](Start-Show $first $false)
  if (-not $DryRun) { [PageTurnDesk]::UseWindow($Window) }
  Wait-Front
  $running = $true

  Start-Stage "compare" (Read-Text $ProbeBase64) 6
  $method = Compare-Methods $first $compareMs
  Stop-Stage "compare"
  Send-Event @{ event = "chosen"; method = $method }
  if (-not $method) { throw "no-method" }

  if (-not $DryRun -and -not [PageTurnDesk]::HasForeground()) { Wait-Front }
  Start-Stage "full" (Read-Text $TextBase64) ($Plan.Length * $TurnEveryMs / 1000)
  Invoke-Plan "full" $Plan $method $TurnEveryMs
  Stop-Stage "full"

  if ($OtherPlan) {
    $moved = "time"
    if (((Get-Date) - $startedAt).TotalSeconds -lt $OtherBeforeSeconds) { $moved = Start-Show $first -other $true }
    if ($moved -ne "ok") { Send-Event @{ event = "other-skipped"; reason = $moved } }
    else {
      Wait-Front
      Start-Stage "other" (Read-Text $OtherBase64) ($OtherPlan.Length * $otherMs / 1000)
      Invoke-Plan "other" $OtherPlan $method $otherMs
      Stop-Stage "other"
    }
  }
  Send-Event @{ event = "done" }
} catch {
  $why = $_.Exception.Message
  [Console]::Error.WriteLine($why)
  Send-Event @{ event = "stopped"; reason = $(if ([PageTurnDesk]::Stop) { "teacher" } elseif ($why -in "no-focus", "no-method") { $why } elseif ($running) { "show-ended" } else { "error" }) }
} finally {
  [PageTurnDesk]::StopWatching()
  Close-Show
}
exit 0
