# Trial A of VC-329: turn the pages of a running slide show without taking the foreground window.
# Started by src/trial/page-turns.ts. THROWAWAY code. It does not go to main.
# Keep this file ASCII only: Windows PowerShell 5.1 reads a UTF-8 file without a BOM as ANSI.
#
# Arguments: -Plan "NNP..." (N = next page, P = previous page), -TextBase64 <UTF-8 text to type>.
# -CompileOnly: compile the C# and exit. -DryRun: the same steps with a fake slide show and a fake
# typing window, so a test touches no window, no key and no PowerPoint.
#
# Output, one JSON object per line:
#   {"event":"focus-needed"}                    the teacher must click the typing window once
#   {"event":"ready"}                           the typing window has the foreground
#   {"event":"turn","n":1,"key":"N","from":3,"to":4}
#   {"event":"foreground","process":"..."}      another window took the foreground
#   {"event":"typed","base64":"..."}            what arrived in the typing window
#   {"event":"stopped","reason":"..."}          the teacher stopped it, or it could not start
#   {"event":"done"}
# It stops when stdin closes, when the teacher presses Esc, or when the typing window closes.
param(
  [string]$Plan = "",
  [string]$TextBase64 = "",
  [switch]$CompileOnly,
  [switch]$DryRun
)
$ErrorActionPreference = "Stop"
$src = @'
using System;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public static class PageTurnDesk {
  delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int obj, int child, uint thread, uint time);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc fn, uint pid, uint tid, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", SetLastError=true)] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint data; public uint flags; public uint time; public IntPtr extra; }
  // The mouse member gives the union its real size.
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }

  static readonly object outLock = new object();
  static Form form;
  static TextBox box;
  static IntPtr formHandle;
  static WinEventProc proc; // keep a reference, so the hook stays alive
  static volatile bool watching = false;
  static volatile bool typingDone = false;
  public static volatile bool Stop = false;

  public static void Emit(string json) { lock (outLock) { Console.Out.WriteLine(json); Console.Out.Flush(); } }

  public static void WatchStdin() {
    var t = new Thread(() => { while (Console.In.ReadLine() != null) { } Stop = true; });
    t.IsBackground = true;
    t.Start();
  }

  public static void OpenWindow() {
    var shown = new ManualResetEvent(false);
    var t = new Thread(() => {
      form = new Form();
      form.Text = "VC-329 trial A";
      form.TopMost = true;
      form.Size = new Size(760, 260);
      form.StartPosition = FormStartPosition.CenterScreen;
      form.KeyPreview = true;
      var label = new Label();
      label.Dock = DockStyle.Top;
      label.Height = 60;
      label.Font = new Font("Segoe UI", 14);
      // "Click here once if nothing moves. Do not use the keyboard or mouse. Esc = stop."
      label.Text = "\u6c92\u6709\u958b\u59cb\u6642\uff0c\u8acb\u9ede\u4e00\u4e0b\u9019\u500b\u8996\u7a97\u3002\u958b\u59cb\u5f8c\u4e0d\u8981\u78b0\u9375\u76e4\u548c\u6ed1\u9f20\u3002\u6309 Esc \u505c\u6b62\u3002";
      box = new TextBox();
      box.Multiline = true;
      box.Dock = DockStyle.Fill;
      box.Font = new Font("Segoe UI", 14);
      form.Controls.Add(box);
      form.Controls.Add(label);
      form.KeyDown += (s, e) => { if (e.KeyCode == Keys.Escape) Stop = true; };
      form.FormClosed += (s, e) => { Stop = true; };
      form.Shown += (s, e) => {
        formHandle = form.Handle;
        box.Focus();
        SetForegroundWindow(formHandle);
        proc = OnForeground;
        SetWinEventHook(3, 3, IntPtr.Zero, proc, 0, 0, 0); // EVENT_SYSTEM_FOREGROUND
        shown.Set();
      };
      Application.Run(form);
    });
    t.IsBackground = true;
    t.SetApartmentState(ApartmentState.STA);
    t.Start();
    shown.WaitOne();
  }

  static void OnForeground(IntPtr hook, uint ev, IntPtr hwnd, int obj, int child, uint thread, uint time) {
    if (!watching || hwnd == formHandle) return;
    uint pid;
    GetWindowThreadProcessId(hwnd, out pid);
    string name = "unknown";
    try { name = Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { }
    Emit("{\"event\":\"foreground\",\"process\":\"" + name.Replace("\\", "").Replace("\"", "") + "\"}");
  }

  public static bool HasForeground() { return GetForegroundWindow() == formHandle; }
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
  public static string Typed() { return form.IsDisposed ? "" : (string)form.Invoke(new Func<string>(() => box.Text)); }
  public static void CloseWindow() { if (!form.IsDisposed) form.Invoke(new Action(() => form.Close())); }
}
'@
Add-Type -TypeDefinition $src -ReferencedAssemblies System.Windows.Forms, System.Drawing
if ($CompileOnly) { [PageTurnDesk]::Emit('{"event":"compiled"}'); exit 0 }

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

$script:app = $null; $script:deck = $null; $script:show = $null; $script:page = 0; $script:arrived = ""

function Add-Slides($deck, [int]$slides) {
  for ($i = 1; $i -le $slides; $i++) {
    $slide = Invoke-Office { $deck.Slides.Add($i, 11) } # ppLayoutTitleOnly
    Invoke-Office { $slide.Shapes.Item(1).TextFrame.TextRange.Text = "VC-329  $i" } | Out-Null
  }
}

# The part of a deck that Add-Slides uses. Like PowerPoint, Add refuses an index outside 1..count+1.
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
    return
  }
  $script:app = New-Object -ComObject PowerPoint.Application
  $script:deck = Invoke-Office { $script:app.Presentations.Add(-1) }
  Add-Slides $script:deck $slides
  $settings = $script:deck.SlideShowSettings
  $settings.ShowPresenterView = 0
  $script:show = Invoke-Office { $settings.Run() }
  Invoke-Office { $script:show.View.GotoSlide($first) } | Out-Null
}
function Get-Page { if ($DryRun) { return $script:page }; return [int](Invoke-Office { $script:show.View.CurrentShowPosition }) }
function Send-Page([bool]$next) {
  if ($DryRun) { if ($next) { $script:page++ } else { $script:page-- }; return }
  [PageTurnDesk]::PostKey([long]$script:show.HWND, $next)
}
function Close-Show {
  if ($DryRun -or -not $script:app) { return }
  # Only the trial deck. The script refuses to start when PowerPoint already runs, so Quit closes nothing else.
  try { if ($script:deck) { $script:deck.Saved = -1; $script:deck.Close() } } catch { }
  try { if ($script:app.Presentations.Count -eq 0) { $script:app.Quit() } } catch { }
}

$text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($TextBase64))
$turnEveryMs = 1500
[PageTurnDesk]::WatchStdin()
if (-not $DryRun -and (Get-Process POWERPNT -ErrorAction SilentlyContinue)) {
  Send-Event @{ event = "stopped"; reason = "powerpoint-open" }
  exit 0
}
$opened = $false
try {
  $depth = 0; $low = 0; $high = 0
  foreach ($key in $Plan.ToCharArray()) {
    if ($key -eq 'N') { $depth++ } else { $depth-- }
    $low = [Math]::Min($low, $depth); $high = [Math]::Max($high, $depth)
  }
  # One spare page on each side, so a wrong extra turn shows up as a wrong page.
  $first = 2 - $low
  Open-Show ($first + $high + 1) $first
  if (-not $DryRun) {
    [PageTurnDesk]::OpenWindow(); $opened = $true
    $limit = (Get-Date).AddSeconds(60); $asked = $false
    Start-Sleep -Milliseconds 1500
    while (-not [PageTurnDesk]::HasForeground() -and -not [PageTurnDesk]::Stop -and (Get-Date) -lt $limit) {
      if (-not $asked) { Send-Event @{ event = "focus-needed" }; $asked = $true }
      Start-Sleep -Milliseconds 200
    }
    if (-not [PageTurnDesk]::HasForeground()) { [PageTurnDesk]::Stop = $true }
  }
  if (-not [PageTurnDesk]::Stop) {
    Send-Event @{ event = "ready" }
    if ($DryRun) { $script:arrived = $text; $turnEveryMs = 0 } else {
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
      $script:arrived = [PageTurnDesk]::Typed()
    }
    Send-Event @{ event = "typed"; base64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($script:arrived)) }
  }
  if ([PageTurnDesk]::Stop) { Send-Event @{ event = "stopped"; reason = "teacher" } } else { Send-Event @{ event = "done" } }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  Send-Event @{ event = "stopped"; reason = "error" }
} finally {
  if ($opened) { [PageTurnDesk]::StopWatching(); [PageTurnDesk]::CloseWindow() }
  Close-Show
}
exit 0
