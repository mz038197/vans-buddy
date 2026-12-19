# Trial A of VC-329: turn the pages of a running slide show without taking the foreground window.
# Started by src/trial/page-turns.ts. THROWAWAY code. It does not go to main.
# Keep this file ASCII only: Windows PowerShell 5.1 reads a UTF-8 file without a BOM as ANSI.
#
# It turns the pages with the commands of PowerPoint itself (COM), so it works only with PowerPoint. It has two stages.
# full: -Plan on the main display. other: the short -OtherPlan on another display, when there is one and when there is time.
#
# Arguments: -Plan "NNP..." (N = next page, P = previous page), -OtherPlan, -Window <handle of the trial window>,
# -TextBase64, -OtherBase64 <UTF-8 text to type in the stage full, other>, -LimitSeconds <time for everything but the closing>.
# -CompileOnly: compile the C# and exit.
# -FrontOnly: bring -Window to the foreground, say if it worked, and exit.
# -DryRun: the same steps with no PowerPoint and no typing. The fake slide show is an invisible window on display
# -FakeDisplay. Like the real one, it gives no window handle. It asks for the click: the line "click" on stdin.
# -FakeCase no-window: no window exists. one-display: only one display. show-ends: the show closes in the stage full.
# not-main: the show does not go to the main display. covered: another window is in front when the typing starts.
# ends-early: the show closes before it goes to its display. stuck: the pages do not move. late: no time is left for the other display.
#
# Output, one JSON object per line:
#   {"event":"show-open","x":960,"y":540,"size":"1920x1080","main":true}   a slide show runs, with its middle there (real
#                                               pixels). The trial window takes the foreground now
#   {"event":"focus-needed"}                    the trial window did not get the foreground: the teacher must click it
#   {"event":"stage","name":"full"}             the trial window has the foreground; waits for the line "go"
#   {"event":"turn","stage":"full","n":1,"key":"N","from":3,"to":4,"error":""}
#   {"event":"foreground","process":"..."}      another window took the foreground
#   {"event":"stage-end","name":"full"}         all keys are sent; waits for the line "go"
#   {"event":"other-skipped","reason":"...","detail":""}   no run, or no complete run, on the other display
#   {"event":"stopped","reason":"...","detail":""}         it could not go on. src/trial/page-turns.ts lists the reasons
#   {"event":"done"}
#   {"event":"presenter","was":0,"now":0,"registryWas":"0","registryNow":"0"}   the Presenter View setting before and after
#   {"event":"still-open"}                      PowerPoint did not end
# It stops when stdin closes.
param(
  [string]$Plan = "",
  [string]$TextBase64 = "",
  [long]$Window = 0,
  [int]$TurnEveryMs = 1500,
  [string]$OtherPlan = "",
  [string]$OtherBase64 = "",
  [int]$LimitSeconds = 80,
  [int]$FakeDisplay = 1,
  [ValidateSet("", "no-window", "one-display", "show-ends", "stuck", "late", "not-main", "covered", "ends-early")][string]$FakeCase = "",
  [switch]$FrontOnly,
  [switch]$CompileOnly,
  [switch]$DryRun
)
$ErrorActionPreference = "Stop"
$startedAt = Get-Date
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$src = @'
using System;
using System.Collections.Generic;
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

  delegate bool MonitorProc(IntPtr monitor, IntPtr dc, ref RECT r, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorProc fn, IntPtr data);
  static List<RECT> Displays() {
    var all = new List<RECT>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr m, IntPtr dc, ref RECT r, IntPtr d) { all.Add(r); return true; }, IntPtr.Zero);
    return all;
  }
  public static int DisplayCount() { return Displays().Count; }
  static bool IsMain(RECT r) { return r.left == 0 && r.top == 0; } // Windows puts the main display at 0,0.

  // An invisible window (no WS_VISIBLE) with the size of display n (1 = the first) and the class of a real slide show.
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct WNDCLASS { public uint style; public IntPtr proc; public int a, b; public IntPtr instance, icon, cursor, brush; public string menu, name; }
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern ushort RegisterClass(ref WNDCLASS c);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
  [DllImport("kernel32.dll", CharSet=CharSet.Ansi)] static extern IntPtr GetProcAddress(IntPtr module, string name);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateWindowEx(int ex, string cls, string name, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
  [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr h);
  static IntPtr fakeShow;
  public static void OpenFakeShow(int n) {
    IntPtr before = SetThreadDpiAwarenessContext(PER_MONITOR);
    try {
      var c = new WNDCLASS(); c.proc = GetProcAddress(GetModuleHandle("user32.dll"), "DefWindowProcW"); c.name = "screenClass"; RegisterClass(ref c);
      RECT on = Displays()[n - 1];
      fakeShow = CreateWindowEx(0, "screenClass", "VC-329 fake show", 0x80000000, on.left, on.top, on.right - on.left, on.bottom - on.top, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    } finally { SetThreadDpiAwarenessContext(before); }
  }
  public static void CloseFakeShow() { DestroyWindow(fakeShow); }

  // The window of the slide show: the only window with this class that belongs to one of the programs.
  // SlideShowWindow.HWND is of no use: the type library marks it as restricted, so PowerShell gives an empty value
  // and no error. 0 when there is no such window. The caller must stop then.
  delegate bool WindowProc(IntPtr h, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(WindowProc fn, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  public static long FindShow(int[] programs, bool visible) {
    long found = 0;
    EnumWindows(delegate(IntPtr h, IntPtr d) {
      var name = new StringBuilder(200); GetClassName(h, name, 200);
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (name.ToString() != "screenClass" || Array.IndexOf(programs, (int)pid) < 0 || (visible && !IsWindowVisible(h))) return true;
      found = (long)h; return false;
    }, IntPtr.Zero);
    return found;
  }
  public static bool Exists(long show) { return show != 0 && IsWindow((IntPtr)show); }

  // In real pixels: the middle x and y, the width, the height, and 1 on the main display.
  // powershell.exe does not know about scaled displays: without PER_MONITOR, Windows says that a 2880x1800 display
  // at 200% is 1440x900.
  public static int[] Place(long show) {
    IntPtr before = SetThreadDpiAwarenessContext(PER_MONITOR);
    try {
      RECT r;
      if (show == 0 || !GetWindowRect((IntPtr)show, out r)) throw new Exception("no-show-window");
      int x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2;
      RECT main = Displays().Find(IsMain);
      return new int[] { x, y, r.right - r.left, r.bottom - r.top, Holds(main, x, y) ? 1 : 0 };
    } finally { SetThreadDpiAwarenessContext(before); }
  }
  static bool Holds(RECT r, int x, int y) { return x >= r.left && x < r.right && y >= r.top && y < r.bottom; }

  // Move the slide show without giving it the foreground. toMain: to the main display. Else to the first display that
  // does not hold the point x, y. False when the window does not go there.
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int height, uint flags);
  public static bool MoveShow(long show, bool toMain, int x, int y) {
    Place(show);
    IntPtr before = SetThreadDpiAwarenessContext(PER_MONITOR);
    try {
      var all = Displays();
      int n = all.FindIndex(delegate(RECT r) { return toMain ? IsMain(r) : !Holds(r, x, y); });
      if (n < 0) return false;
      RECT to = all[n];
      for (int i = 0; i < 4; i++) {
        RECT now;
        if (GetWindowRect((IntPtr)show, out now) && Near(now.left, to.left) && Near(now.top, to.top) && Near(now.right, to.right) && Near(now.bottom, to.bottom)) return true;
        SetWindowPos((IntPtr)show, IntPtr.Zero, to.left, to.top, to.right - to.left, to.bottom - to.top, 0x14); // NOZORDER, NOACTIVATE
        Thread.Sleep(300);
      }
      return false;
    } finally { SetThreadDpiAwarenessContext(before); }
  }
  static bool Near(int a, int b) { return Math.Abs(a - b) < 4; }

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

$script:app = $null; $script:deck = $null; $script:show = $null; $script:settings = $null
$script:showWindow = [long]0; $script:page = 0
$script:presenterWas = $null # not known yet
# What it does now. A message of PowerPoint alone does not say what went wrong.
$script:doing = "no-powerpoint"

function Test-Stop {
  if ([PageTurnDesk]::Stop) { throw "teacher" }
  if (((Get-Date) - $startedAt).TotalSeconds -gt $LimitSeconds) { throw "too-long" }
}

# The Presenter View setting can belong to the teacher and not only to this deck. So it is off only while a show opens.
function Set-Presenter([int]$to) { Invoke-Office { if ([int]$script:settings.ShowPresenterView -ne $to) { $script:settings.ShowPresenterView = $to } } }
function Read-PresenterRegistry { [string](Get-ItemProperty "HKCU:\Software\Microsoft\Office\16.0\PowerPoint\Options" -ErrorAction SilentlyContinue).UseMonMgr }

function Add-Slides($deck, [int]$slides) {
  for ($i = 1; $i -le $slides; $i++) {
    Test-Stop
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

function Open-Deck([int]$slides) {
  if ($DryRun) {
    Add-Slides (New-FakeDeck) $slides
    Send-Event @{ event = "slides"; titles = @($script:fakeRanges | ForEach-Object { $_.Text }) }
    return
  }
  $script:registryWas = Read-PresenterRegistry
  $script:app = New-Object -ComObject PowerPoint.Application
  $script:deck = Invoke-Office { $script:app.Presentations.Add(-1) }
  $script:doing = "no-slides"
  Add-Slides $script:deck $slides
  $script:settings = Invoke-Office { $script:deck.SlideShowSettings }
  $script:presenterWas = [int](Invoke-Office { $script:settings.ShowPresenterView })
}

# The slide show of this script: no other PowerPoint ran before it.
function Find-Show {
  if ($DryRun) { return [PageTurnDesk]::FindShow(@($PID), $false) }
  $programs = @(Get-Process POWERPNT -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
  if (-not $programs.Count) { return [long]0 }
  return [PageTurnDesk]::FindShow($programs, $true)
}
function Wait-Show([bool]$open) {
  $limit = (Get-Date).AddSeconds(5)
  do {
    $found = [long](Find-Show)
    if ([bool]$found -eq $open) { return $found }
    Start-Sleep -Milliseconds 100
  } while ((Get-Date) -lt $limit)
  if ($open) { throw "no-show-window" } else { throw "old-show-open" }
}

function Start-Show([int]$first) {
  $script:showWindow = [long]0
  $script:doing = "show-not-open"
  if ($DryRun) {
    [PageTurnDesk]::CloseFakeShow()
    if ($FakeCase -ne "no-window") { [PageTurnDesk]::OpenFakeShow($FakeDisplay) }
    $script:page = $first
  } else {
    if ($script:show) {
      # An error is no problem: the teacher can have closed the show. Wait-Show checks that its window is gone.
      try { Invoke-Office { $script:show.View.Exit() } | Out-Null } catch { [Console]::Error.WriteLine($_.Exception.Message) }
      # Else the window of the old show could be taken for the new one.
      [void](Wait-Show $false)
    }
    Set-Presenter 0
    try { $script:show = Invoke-Office { $script:settings.Run() } } finally {
      # The show is open, so an error here must not end it. Close-Show tries again.
      try { Set-Presenter $script:presenterWas } catch { [Console]::Error.WriteLine($_.Exception.Message) }
    }
  }
  $script:showWindow = Wait-Show $true
  $script:doing = "turning"
  if (-not $DryRun) { Invoke-Office { $script:show.View.GotoSlide($first) } | Out-Null }
}
function Get-Page { if ($DryRun) { return $script:page }; return [int](Invoke-Office { $script:show.View.CurrentShowPosition }) }

# One page. Returns each error, also when a later try worked. PowerPoint can be busy: try again, but only while the page
# is the same.
function Invoke-Turn([bool]$next, [int]$from) {
  if ($DryRun) {
    if ($FakeCase -eq "show-ends") { [PageTurnDesk]::CloseFakeShow(); throw "The object does not exist." }
    if ($FakeCase -ne "stuck") { if ($next) { $script:page++ } else { $script:page-- } }
    return ""
  }
  $problems = @()
  for ($try = 0; $try -lt 3; $try++) {
    try { if ($next) { $script:show.View.Next() | Out-Null } else { $script:show.View.Previous() | Out-Null }; break } catch { $problems += $_.Exception.Message }
    Start-Sleep -Milliseconds 100
    if ((Get-Page) -ne $from) { break }
  }
  return ($problems -join " / ")
}

function Close-Show {
  if ($DryRun) { [PageTurnDesk]::CloseFakeShow(); return }
  if (-not $script:app) { return }
  $now = "unknown"
  try { if ($null -ne $script:presenterWas) { Set-Presenter $script:presenterWas; $now = [int](Invoke-Office { $script:settings.ShowPresenterView }) } } catch { [Console]::Error.WriteLine($_.Exception.Message) }
  # Only the trial deck. The script refuses to start when PowerPoint already runs, so Quit closes nothing else.
  try { if ($script:deck) { Invoke-Office { $script:deck.Saved = -1 }; Invoke-Office { $script:deck.Close() } } } catch { [Console]::Error.WriteLine($_.Exception.Message) }
  try { Invoke-Office { if ($script:app.Presentations.Count -eq 0) { $script:app.Quit() } } } catch { [Console]::Error.WriteLine($_.Exception.Message) }
  # PowerPoint can write its settings when it ends. It ends when nothing here holds it.
  $script:show = $null; $script:settings = $null; $script:deck = $null; $script:app = $null
  [GC]::Collect(); [GC]::WaitForPendingFinalizers()
  $limit = (Get-Date).AddSeconds(6)
  while ((Get-Process POWERPNT -ErrorAction SilentlyContinue) -and (Get-Date) -lt $limit) { Start-Sleep -Milliseconds 100 }
  Send-Event @{ event = "presenter"; was = $script:presenterWas; now = $now; registryWas = $script:registryWas; registryNow = (Read-PresenterRegistry) }
  if (Get-Process POWERPNT -ErrorAction SilentlyContinue) { Send-Event @{ event = "still-open" } }
}

# The trial window reads its box and shows the next screen. Then it says "go".
function Wait-Go {
  $limit = (Get-Date).AddSeconds(5)
  while (-not [PageTurnDesk]::Go -and -not [PageTurnDesk]::Stop -and (Get-Date) -lt $limit) { Start-Sleep -Milliseconds 30 }
  [PageTurnDesk]::Go = $false
}

# Tell the trial window where the slide show is, and wait until the trial window has the foreground.
function Wait-Front {
  $at = [PageTurnDesk]::Place($script:showWindow)
  [PageTurnDesk]::Clicked = $false
  Send-Event @{ event = "show-open"; x = $at[0]; y = $at[1]; size = "$($at[2])x$($at[3])"; main = [bool]$at[4] }
  $limit = (Get-Date).AddSeconds(40)
  if ($DryRun) {
    Start-Sleep -Milliseconds 1000
    Send-Event @{ event = "focus-needed" }
    while (-not [PageTurnDesk]::Clicked) { Test-Stop; if ((Get-Date) -gt $limit) { throw "no-focus" }; Start-Sleep -Milliseconds 50 }
    return
  }
  # First the trial window takes the foreground by itself. Then this helper tries. Then the teacher clicks.
  Start-Sleep -Milliseconds 1200
  for ($try = 0; $try -lt 5 -and -not [PageTurnDesk]::HasForeground(); $try++) {
    [PageTurnDesk]::TakeForeground()
    Start-Sleep -Milliseconds 400
  }
  $asked = $false
  while (-not [PageTurnDesk]::HasForeground()) {
    Test-Stop
    if ((Get-Date) -gt $limit) { throw "no-focus" }
    if (-not $asked) { Send-Event @{ event = "focus-needed" }; $asked = $true }
    Start-Sleep -Milliseconds 200
  }
  # After a click, let the hand leave the mouse.
  if ($asked) { Start-Sleep -Milliseconds 1000 }
}

function Invoke-Stage([string]$stage, [string]$plan, [string]$base64, [int]$waitMs) {
  $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($base64))
  Test-Stop
  # Watch before the trial window gets ready. A window that came in front earlier than this gives no event of its own.
  if (-not $DryRun) { [PageTurnDesk]::StartWatching() }
  if ($FakeCase -eq "covered" -or (-not $DryRun -and -not [PageTurnDesk]::HasForeground())) { Send-Event @{ event = "foreground"; process = [PageTurnDesk]::Thief() } }
  Send-Event @{ event = "stage"; name = $stage }
  Wait-Go
  Test-Stop
  if (-not $DryRun) {
    # The text takes as long as the page turns, so every turn happens while keys arrive.
    [PageTurnDesk]::StartTyping($text, [int]($plan.Length * $waitMs / [Math]::Max(1, $text.Length)))
  }
  $n = 0
  foreach ($key in $plan.ToCharArray()) {
    Test-Stop
    $n++
    $from = Get-Page
    $problem = Invoke-Turn ($key -eq 'N') $from
    Start-Sleep -Milliseconds $waitMs
    Send-Event @{ event = "turn"; stage = $stage; n = $n; key = [string]$key; from = $from; to = (Get-Page); error = $problem }
  }
  if (-not $DryRun) {
    $limit = (Get-Date).AddSeconds(8)
    while (-not [PageTurnDesk]::TypingDone() -and (Get-Date) -lt $limit) { Start-Sleep -Milliseconds 100 }
    Start-Sleep -Milliseconds 500
    [PageTurnDesk]::StopWatching()
  }
  Test-Stop
  Send-Event @{ event = "stage-end"; name = $stage }
  Wait-Go
}

# The reason of an error, and its own words when the reason does not say it all.
function Get-Reason($problem) {
  $words = [string]$problem.Exception.GetBaseException().Message
  # The show was found, and now its window is gone. So the teacher closed it, whatever step noticed it.
  if ($words -in "no-show-window", "not-moved" -and $script:doing -eq "turning" -and -not [PageTurnDesk]::Exists($script:showWindow)) { return @{ reason = "show-ended"; detail = "" } }
  if ($words -in "teacher", "too-long", "no-focus", "no-show-window", "old-show-open", "not-moved") { return @{ reason = $words; detail = "" } }
  # Only a window that is really gone is a show that ended.
  $reason = $(if ($script:doing -eq "turning" -and -not [PageTurnDesk]::Exists($script:showWindow)) { "show-ended" } elseif ($script:doing -eq "turning") { "error" } else { $script:doing })
  return @{ reason = $reason; detail = ($words -replace '\s+', ' ') }
}

[PageTurnDesk]::WatchStdin()
if (-not $DryRun -and (Get-Process POWERPNT -ErrorAction SilentlyContinue)) {
  Send-Event @{ event = "stopped"; reason = "powerpoint-open"; detail = "" }
  exit 0
}
$otherMs = 1000
if ($DryRun) { $otherMs = $TurnEveryMs = 250 }
try {
  $depth = 0; $low = 0; $high = 0
  foreach ($key in $Plan.ToCharArray()) {
    if ($key -eq 'N') { $depth++ } else { $depth-- }
    $low = [Math]::Min($low, $depth); $high = [Math]::Max($high, $depth)
  }
  # One spare page on each side, so a wrong extra turn shows up as a wrong page.
  $first = 2 - $low
  Open-Deck ($first + $high + 1)
  Start-Show $first
  # When the show does not go to the main display, the run goes on where it is. The result says where that was.
  if ($FakeCase -eq "ends-early") { [PageTurnDesk]::CloseFakeShow() }
  if ($FakeCase -ne "not-main") { [void][PageTurnDesk]::MoveShow($script:showWindow, $true, 0, 0) }
  if (-not $DryRun) { [PageTurnDesk]::UseWindow($Window) }
  Wait-Front
  Invoke-Stage "full" $Plan $TextBase64 $TurnEveryMs

  $left = $LimitSeconds - ((Get-Date) - $startedAt).TotalSeconds
  if ([PageTurnDesk]::DisplayCount() -lt 2 -or $FakeCase -eq "one-display") { Send-Event @{ event = "other-skipped"; reason = "one-display"; detail = "" } }
  elseif ($left -lt 20 -or $FakeCase -eq "late") { Send-Event @{ event = "other-skipped"; reason = "time"; detail = "" } }
  else {
    # An error here does not change what the main display showed.
    try {
      $old = [PageTurnDesk]::Place($script:showWindow)
      Start-Show $first
      if (-not [PageTurnDesk]::MoveShow($script:showWindow, $false, $old[0], $old[1])) { throw "not-moved" }
      Wait-Front
      Invoke-Stage "other" $OtherPlan $OtherBase64 $otherMs
    } catch {
      $why = Get-Reason $_
      if ($why.reason -eq "teacher") { throw }
      [PageTurnDesk]::StopWatching()
      Send-Event @{ event = "other-skipped"; reason = $why.reason; detail = $why.detail }
    }
  }
  Send-Event @{ event = "done" }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  $why = Get-Reason $_
  Send-Event @{ event = "stopped"; reason = $why.reason; detail = $why.detail }
} finally {
  [PageTurnDesk]::StopWatching()
  Close-Show
}
exit 0
