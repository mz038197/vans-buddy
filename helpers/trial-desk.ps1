# The eyes and the mouse of src/trial/driver.ts. THROWAWAY code for VC-329. ASCII only.
# One JSON command per line on stdin, one JSON answer per line on stdout. All points are real pixels.
#   {"do":"look"}                      the displays, the trial window, the slide show, the foreground
#   {"do":"click","x":1,"y":2}         a real mouse click, only on the trial window (needs -Real)
#   {"do":"shot","path":"C:\\a\\01"}   pictures of only the trial window and the slide show (needs -Real)
#   {"do":"clean"}                     close what the trial left open (needs -Real)
#   {"do":"left"}                      how many processes of PowerPoint and of the trial run
#   {"do":"arm"}                       the run starts now. From here on, with -Real, it closes the trial when stdin
#                                      ends without "clean". After 145 seconds it asks the window to close,
#                                      also when this program is stuck in a call.
# Without -Real it only reads, and it also finds invisible windows.
param([Parameter(Mandatory)][string]$Exe, [switch]$Real)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Collections.Generic; using System.Diagnostics; using System.Drawing; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class TrialDesk {
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; }
  delegate bool MonitorProc(IntPtr m, IntPtr dc, ref RECT r, IntPtr d);
  delegate bool WindowProc(IntPtr h, IntPtr d);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorProc f, IntPtr d);
  [DllImport("user32.dll")] static extern bool EnumWindows(WindowProc f, IntPtr d);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, uint x, uint y, uint d, IntPtr e);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int size);
  static string exe; static bool real; static POINT mouse;
  static readonly string TITLE = "\u5925\u4f34\u8a66\u7528";

  public static void Start(string path, bool r) { SetThreadDpiAwarenessContext((IntPtr)(-4)); exe = path; real = r; GetCursorPos(out mouse); }
  public static void CloseAfter(int seconds) { var t = new Thread(() => { Thread.Sleep(seconds * 1000); CloseTrial(); }); t.IsBackground = true; t.Start(); }
  static string Class(IntPtr h) { var s = new StringBuilder(200); GetClassName(h, s, 200); return s.ToString(); }
  static string Title(IntPtr h) { var s = new StringBuilder(200); GetWindowText(h, s, 200); return s.ToString(); }
  static Process Owner(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); try { return Process.GetProcessById((int)p); } catch { return null; } }
  static Rectangle Rect(RECT r) { return Rectangle.FromLTRB(r.l, r.t, r.r, r.b); }
  // From the top window to the bottom one.
  static List<IntPtr> Windows() { var all = new List<IntPtr>(); EnumWindows(delegate(IntPtr h, IntPtr d) { all.Add(h); return true; }, IntPtr.Zero); return all; }
  static bool IsTrial(IntPtr h) {
    if (Class(h) != "Chrome_WidgetWin_1" || Title(h) != TITLE || (real && !IsWindowVisible(h))) return false;
    var p = Owner(h);
    try { return p != null && string.Equals(p.MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase); } catch { return false; }
  }
  static bool IsShow(IntPtr h) { return real ? Class(h) == "screenClass" && IsWindowVisible(h) : Title(h) == "VC-329 fake show"; }
  static IntPtr Find(Predicate<IntPtr> f) { return Windows().Find(f); }
  // Without the invisible border that Windows adds for resizing.
  static Rectangle Frame(IntPtr h) { RECT r; if (DwmGetWindowAttribute(h, 9, out r, 16) != 0 || r.r <= r.l) GetWindowRect(h, out r); return Rect(r); }
  static string Json(Rectangle r) { return "{\"x\":" + r.X + ",\"y\":" + r.Y + ",\"width\":" + r.Width + ",\"height\":" + r.Height + "}"; }

  public static string Look() {
    var displays = new List<string>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr m, IntPtr dc, ref RECT r, IntPtr d) { displays.Add(Json(Rect(r))); return true; }, IntPtr.Zero);
    IntPtr trial = Find(IsTrial), show = Find(IsShow), front = GetForegroundWindow();
    string trialJson = "null", clientJson = "null", above = "null"; int covered = 0;
    if (trial != IntPtr.Zero) {
      RECT c; GetClientRect(trial, out c); var p = new POINT(); ClientToScreen(trial, ref p);
      trialJson = Json(Frame(trial)); clientJson = Json(new Rectangle(p.x, p.y, c.r, c.b));
      // 25 points of the page: how many of them show another window?
      for (int i = 0; real && i < 25; i++) { POINT q; q.x = p.x + c.r * (2 * (i % 5) + 1) / 10; q.y = p.y + c.b * (2 * (i / 5) + 1) / 10; if (GetAncestor(WindowFromPoint(q), 2) != trial) covered++; }
      if (show != IntPtr.Zero) { var all = Windows(); above = all.IndexOf(trial) < all.IndexOf(show) ? "true" : "false"; }
    }
    var owner = Owner(front);
    string who = front == trial && trial != IntPtr.Zero ? "trial" : front == show && show != IntPtr.Zero ? "slides" : owner == null ? "none" : owner.ProcessName;
    return "{\"displays\":[" + string.Join(",", displays.ToArray()) + "],\"trial\":" + trialJson + ",\"client\":" + clientJson + ",\"show\":" + (show == IntPtr.Zero ? "null" : Json(Frame(show))) + ",\"covered\":" + covered + ",\"trialAboveShow\":" + above + ",\"foreground\":\"" + who.Replace("\\", "").Replace("\"", "") + "\"}";
  }

  public static bool Click(int x, int y) {
    POINT p; p.x = x; p.y = y;
    IntPtr trial = Find(IsTrial);
    if (!real || trial == IntPtr.Zero) return false;
    // Between displays with different scales the mouse can land next to the target. Press only when it is there,
    // and only when the trial window is under it at that moment.
    for (int i = 0; i < 5; i++) {
      SetCursorPos(x, y); Thread.Sleep(80);
      POINT now; GetCursorPos(out now);
      if (Math.Abs(now.x - x) > 2 || Math.Abs(now.y - y) > 2 || GetAncestor(WindowFromPoint(now), 2) != trial) continue;
      mouse_event(2, 0, 0, 0, IntPtr.Zero); Thread.Sleep(50); mouse_event(4, 0, 0, 0, IntPtr.Zero);
      return true;
    }
    return false;
  }

  // The parts of `area` that windows of other programs cover. `above`: the windows above the wanted one.
  public static List<Rectangle> Foreign(Rectangle area, List<Rectangle> above) {
    var hit = new List<Rectangle>();
    foreach (var r in above) { var both = Rectangle.Intersect(area, r); if (both.Width > 0 && both.Height > 0) { both.Offset(-area.X, -area.Y); hit.Add(both); } }
    return hit;
  }

  // The visible windows of other programs above the slide show.
  static List<Rectangle> Above(IntPtr show, IntPtr trial) {
    var above = new List<Rectangle>();
    foreach (var h in Windows()) {
      if (h == show) break;
      int cloaked; DwmGetWindowAttribute(h, 14, out cloaked, 4);
      if (h != trial && IsWindowVisible(h) && !IsIconic(h) && cloaked == 0) above.Add(Frame(h));
    }
    return above;
  }

  public static int Shot(string path) {
    if (!real) return 0;
    IntPtr trial = Find(IsTrial), show = Find(IsShow);
    int n = 0;
    // Each window drawn alone: no other window can be in it.
    foreach (var one in new[] { new KeyValuePair<string, IntPtr>("trial", trial), new KeyValuePair<string, IntPtr>("slides", show) }) {
      if (one.Value == IntPtr.Zero) continue;
      RECT w; GetWindowRect(one.Value, out w); var r = Rect(w);
      using (var b = new Bitmap(r.Width, r.Height)) {
        using (var g = Graphics.FromImage(b)) { IntPtr dc = g.GetHdc(); PrintWindow(one.Value, dc, 2); g.ReleaseHdc(dc); }
        b.Save(path + "-" + one.Key + ".png"); n++;
      }
    }
    // The slide show as it is on the display, with the trial window in front. Grey covers all other windows.
    if (show != IntPtr.Zero) {
      var area = Frame(show); var above = Above(show, trial);
      using (var b = new Bitmap(area.Width, area.Height)) {
        using (var g = Graphics.FromImage(b)) { g.CopyFromScreen(area.Location, Point.Empty, area.Size); above.AddRange(Above(show, trial)); foreach (var r in Foreign(area, above)) g.FillRectangle(Brushes.Gray, r); }
        b.Save(path + "-together.png"); n++;
      }
    }
    return n;
  }

  public static void CloseTrial() { IntPtr h = Find(IsTrial); if (real && h != IntPtr.Zero) PostMessage(h, 0x10, IntPtr.Zero, IntPtr.Zero); }
  public static void MouseBack() { if (real) SetCursorPos(mouse.x, mouse.y); }
}
'@
[TrialDesk]::Start($Exe, [bool]$Real)

function Get-Trial { @(Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $Exe }) }
function Wait-Until([scriptblock]$ok, [int]$seconds) { $end = (Get-Date).AddSeconds($seconds); while (-not (& $ok) -and (Get-Date) -lt $end) { Start-Sleep -Milliseconds 200 } }

# The trial closes its slides itself. This is for when it did not. It closes only the deck of the trial.
function Close-Rest {
  # Ask again and again: the window can still be on its way.
  Wait-Until { [TrialDesk]::CloseTrial(); -not (Get-Trial).Count -and -not (Get-Process POWERPNT -ErrorAction SilentlyContinue) } 28
  if (Get-Process POWERPNT -ErrorAction SilentlyContinue) {
    try {
      $office = [Runtime.InteropServices.Marshal]::GetActiveObject("PowerPoint.Application")
      foreach ($deck in @($office.Presentations)) {
        if ($deck.Path -eq "" -and ($deck.Slides.Count -eq 0 -or $deck.Slides.Item(1).Shapes.Item(1).TextFrame.TextRange.Text -eq "$([char]0x7B2C) 1 $([char]0x9801)")) { $deck.Saved = -1; $deck.Close() }
      }
      if ($office.Presentations.Count -eq 0) { $office.Quit() }
      $deck = $null; $office = $null
      [GC]::Collect(); [GC]::WaitForPendingFinalizers()
      Wait-Until { -not (Get-Process POWERPNT -ErrorAction SilentlyContinue) } 6
    } catch { [Console]::Error.WriteLine($_.Exception.Message) }
  }
  [TrialDesk]::MouseBack()
}

$armed = $false
'{"ready":true}'
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $c = $line | ConvertFrom-Json
  try {
    switch ($c.do) {
      "look" { [TrialDesk]::Look() }
      "click" { @{ ok = [TrialDesk]::Click($c.x, $c.y) } | ConvertTo-Json -Compress }
      "shot" { @{ ok = [TrialDesk]::Shot($c.path) } | ConvertTo-Json -Compress }
      "clean" { if ($armed) { Close-Rest }; $armed = $false; @{ ok = $true } | ConvertTo-Json -Compress }
      "arm" { if ($Real) { $armed = $true; [TrialDesk]::CloseAfter(145) }; @{ ok = $true } | ConvertTo-Json -Compress }
      "left" { @{ powerPoint = @(Get-Process POWERPNT -ErrorAction SilentlyContinue).Count; trial = (Get-Trial).Count } | ConvertTo-Json -Compress }
    }
  } catch { @{ error = $_.Exception.Message } | ConvertTo-Json -Compress }
}
# The driver is gone. It can have started the launcher a moment ago.
if ($armed) { Wait-Until { (Get-Trial).Count } 8; Close-Rest }
