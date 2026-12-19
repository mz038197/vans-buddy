# Trial A of VC-329: turn the pages of a running slide show without taking the foreground window.
# Started by src/trial/page-turns.ts. THROWAWAY code. It does not go to main.
# Keep this file ASCII only: Windows PowerShell 5.1 reads a UTF-8 file without a BOM as ANSI.
#
# Arguments: -Plan "NNP..." (N = next page, P = previous page), -TextBase64 <UTF-8 text to type>,
# -Window <handle of the trial window>: the text goes into its box.
# -CompileOnly: compile the C# and exit. -DryRun: the same steps with a fake slide show and no typing,
# so a test touches no window, no key and no PowerPoint.
# -FakeDisplay <n>: with -DryRun, the fake slide show is an invisible window that covers display n, and it asks for
# the click. The line "click" on stdin stands for that click.
# -FrontOnly: bring -Window to the foreground and exit.
#
# Output, one JSON object per line:
#   {"event":"show-open","x":960,"y":540}       the slide show runs, with its middle there; the trial window
#                                               takes the foreground now
#   {"event":"focus-needed"}                    that failed, so the teacher must click the trial window once
#   {"event":"ready"}                           the trial window has the foreground
#   {"event":"turn","n":1,"key":"N","from":3,"to":4}
#   {"event":"foreground","process":"..."}      another window took the foreground
#   {"event":"typing-done"}                     all keys are sent
#   {"event":"stopped","reason":"..."}          the teacher stopped it, or it could not start
#   {"event":"done"}
# It stops when stdin closes.
param(
  [string]$Plan = "",
  [string]$TextBase64 = "",
  [long]$Window = 0,
  [int]$TurnEveryMs = 1500,
  [int]$FakeDisplay = 0,
  [switch]$FrontOnly,
  [switch]$CompileOnly,
  [switch]$DryRun
)
$ErrorActionPreference = "Stop"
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

  public static void Emit(string json) { lock (outLock) { Console.Out.WriteLine(json); Console.Out.Flush(); } }

  public static void WatchStdin() {
    var t = new Thread(() => { string line; while ((line = Console.In.ReadLine()) != null) { if (line == "click") Clicked = true; } Stop = true; });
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
  public static long FakeShow(int n) {
    IntPtr before = SetThreadDpiAwarenessContext(PER_MONITOR);
    try {
      var all = new System.Collections.Generic.List<RECT>();
      EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr m, IntPtr dc, ref RECT r, IntPtr d) { all.Add(r); return true; }, IntPtr.Zero);
      RECT on = all[n - 1];
      return (long)CreateWindowEx(0, "STATIC", "VC-329 fake show", 0x80000000, on.left, on.top, on.right - on.left, on.bottom - on.top, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    } finally { SetThreadDpiAwarenessContext(before); }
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
    string name = "unknown";
    try { name = Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { }
    Emit("{\"event\":\"foreground\",\"process\":\"" + name.Replace("\\", "").Replace("\"", "") + "\"}");
  }

  public static bool HasForeground() { return GetForegroundWindow() == trialWindow; }
  public static void StartWatching() { watching = true; }
  public static void StopWatching() { watching = false; }

  // Right or left arrow, sent only to the slide show window.
  public static void PostKey(long hwnd, bool next) {
    int vk = next ? 0x27 : 0x25, scan = next ? 0x4D : 0x4B;
    long down = 1L | ((long)scan << 16) | (1L << 24);
    long up = down | (1L << 30) | (1L << 31);
    if (!PostMessage((IntPtr)hwnd, 0x100, (IntPtr)vk, (IntPtr)down) || !PostMessage((IntPtr)hwnd, 0x101, (IntPtr)vk, (IntPtr)up))
      throw new Exception("PostMessage failed: " + Marshal.GetLastWin32Error());
  }

  // Type with the real input queue. It never types into another window: it stops when it loses the foreground.
  public static void StartTyping(string text, int everyMs) {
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

function Open-Show([int]$slides, [int]$first) {
  if ($DryRun) {
    $script:page = $first
    Add-Slides (New-FakeDeck) $slides
    Send-Event @{ event = "slides"; titles = @($script:fakeRanges | ForEach-Object { $_.Text }) }
    if ($FakeDisplay) { $script:showWindow = [PageTurnDesk]::FakeShow($FakeDisplay) }
    return
  }
  $script:app = New-Object -ComObject PowerPoint.Application
  $script:deck = Invoke-Office { $script:app.Presentations.Add(-1) }
  Add-Slides $script:deck $slides
  $settings = $script:deck.SlideShowSettings
  $settings.ShowPresenterView = 0
  $script:show = Invoke-Office { $settings.Run() }
  Invoke-Office { $script:show.View.GotoSlide($first) } | Out-Null
  $script:showWindow = [long](Invoke-Office { $script:show.HWND })
}
function Get-Page { if ($DryRun) { return $script:page }; return [int](Invoke-Office { $script:show.View.CurrentShowPosition }) }
function Send-Page([bool]$next) {
  if ($DryRun) { if ($next) { $script:page++ } else { $script:page-- }; return }
  [PageTurnDesk]::PostKey($script:showWindow, $next)
}
function Close-Show {
  if ($DryRun -or -not $script:app) { return }
  # Only the trial deck. The script refuses to start when PowerPoint already runs, so Quit closes nothing else.
  try { if ($script:deck) { $script:deck.Saved = -1; $script:deck.Close() } } catch { }
  try { if ($script:app.Presentations.Count -eq 0) { $script:app.Quit() } } catch { }
}

$text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($TextBase64))
$running = $false
[PageTurnDesk]::WatchStdin()
if (-not $DryRun -and (Get-Process POWERPNT -ErrorAction SilentlyContinue)) {
  Send-Event @{ event = "stopped"; reason = "powerpoint-open" }
  exit 0
}
try {
  $depth = 0; $low = 0; $high = 0
  foreach ($key in $Plan.ToCharArray()) {
    if ($key -eq 'N') { $depth++ } else { $depth-- }
    $low = [Math]::Min($low, $depth); $high = [Math]::Max($high, $depth)
  }
  # One spare page on each side, so a wrong extra turn shows up as a wrong page.
  $first = 2 - $low
  Open-Show ($first + $high + 1) $first
  $noFocus = $false
  if (-not $DryRun) { [PageTurnDesk]::UseWindow($Window) }
  $opened = @{ event = "show-open" }
  if ($script:showWindow) {
    $middle = [PageTurnDesk]::Middle($script:showWindow)
    if ($middle) { $opened.x = $middle[0]; $opened.y = $middle[1] }
  }
  Send-Event $opened
  if (-not $DryRun) {
    # First the trial window takes the foreground by itself. Then this helper tries. Then the teacher clicks.
    Start-Sleep -Milliseconds 1500
    for ($try = 0; $try -lt 5 -and -not [PageTurnDesk]::HasForeground(); $try++) {
      [PageTurnDesk]::TakeForeground()
      Start-Sleep -Milliseconds 400
    }
    $limit = (Get-Date).AddSeconds(180); $asked = $false
    while (-not [PageTurnDesk]::HasForeground() -and -not [PageTurnDesk]::Stop -and (Get-Date) -lt $limit) {
      if (-not $asked) { Send-Event @{ event = "focus-needed" }; $asked = $true }
      Start-Sleep -Milliseconds 200
    }
    $noFocus = -not [PageTurnDesk]::HasForeground()
    # After a click, let the hand leave the mouse.
    if ($asked -and -not $noFocus) { Start-Sleep -Milliseconds 1000 }
  }
  if ($FakeDisplay) {
    Start-Sleep -Milliseconds 1500
    Send-Event @{ event = "focus-needed" }
    while (-not [PageTurnDesk]::Clicked -and -not [PageTurnDesk]::Stop) { Start-Sleep -Milliseconds 100 }
  }
  if (-not [PageTurnDesk]::Stop -and -not $noFocus) {
    Send-Event @{ event = "ready" }
    $running = $true
    if ($DryRun) { $turnEveryMs = $(if ($FakeDisplay) { 400 } else { 0 }) } else {
      [PageTurnDesk]::StartWatching()
      # The text takes as long as all page turns, so every turn happens while keys arrive.
      [PageTurnDesk]::StartTyping($text, [int]($Plan.Length * $turnEveryMs / [Math]::Max(1, $text.Length)))
    }
    $n = 0
    foreach ($key in $Plan.ToCharArray()) {
      if ([PageTurnDesk]::Stop) { break }
      $n++
      $from = Get-Page
      Send-Page ($key -eq 'N')
      Start-Sleep -Milliseconds $turnEveryMs
      Send-Event @{ event = "turn"; n = $n; key = [string]$key; from = $from; to = (Get-Page) }
    }
    if (-not $DryRun) {
      $limit = (Get-Date).AddSeconds(20)
      while (-not [PageTurnDesk]::TypingDone() -and (Get-Date) -lt $limit) { Start-Sleep -Milliseconds 100 }
      Start-Sleep -Milliseconds 500
      [PageTurnDesk]::StopWatching()
    }
    Send-Event @{ event = "typing-done" }
  }
  if ([PageTurnDesk]::Stop) { Send-Event @{ event = "stopped"; reason = "teacher" } }
  elseif ($noFocus) { Send-Event @{ event = "stopped"; reason = "no-focus" } }
  else { Send-Event @{ event = "done" } }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  Send-Event @{ event = "stopped"; reason = $(if ([PageTurnDesk]::Stop) { "teacher" } elseif ($running) { "show-ended" } else { "error" }) }
} finally {
  [PageTurnDesk]::StopWatching()
  Close-Show
}
exit 0
