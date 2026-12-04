# Earphone key source for Vans Buddy. Started by src/main/earphone-key.ts. See the line protocol there.
# Keep this file ASCII only: Windows PowerShell 5.1 reads a UTF-8 file without a BOM as ANSI.
# The helper registers a "now playing" SMTC session, so Windows sends the play key of a Bluetooth
# earphone to it. It reports each SMTC button as a line.
# The helper exits when stdin closes. Windows removes the session when the process ends.
#
# Threads: powershell.exe -File runs the main thread as STA with no message loop, and the main thread
# waits on stdin. So the SMTC objects live on a dedicated MTA thread, which stays alive (the MTA must
# not go away), and WinRT calls ButtonPressed on a thread pool thread.
#
# Compile: Add-Type -ReferencedAssemblies fails on a .winmd (FileLoadException 0x80131047), so call
# CSharpCodeProvider directly. Without System.Runtime.InteropServices.WindowsRuntime.dll,
# "ButtonPressed +=" does not compile (CS1545 / CS0012).
$ErrorActionPreference = "Stop"
$src = @'
using System;
using System.Text;
using System.Threading;
using Windows.Media;
using Windows.Media.Playback;

public static class EarphoneKey {
  static readonly object outLock = new object();
  static readonly ManualResetEvent forever = new ManualResetEvent(false);
  static MediaPlayer player;
  static SystemMediaTransportControls smtc;

  static void Emit(string s) { lock (outLock) { Console.Out.WriteLine(s); Console.Out.Flush(); } }

  static void Setup() {
    player = new MediaPlayer();
    player.CommandManager.IsEnabled = false;
    smtc = player.SystemMediaTransportControls;
    smtc.IsEnabled = true;
    smtc.IsPlayEnabled = true;
    smtc.IsPauseEnabled = true;
    smtc.IsNextEnabled = true;
    smtc.IsPreviousEnabled = true;
    smtc.PlaybackStatus = MediaPlaybackStatus.Playing;
    var du = smtc.DisplayUpdater;
    du.Type = MediaPlaybackType.Music;
    du.MusicProperties.Title = "\u5925\u4f34"; // title
    du.MusicProperties.Artist = "\u8033\u6a5f\u9375\u5df2\u958b\u555f"; // subtitle
    du.Update();
    smtc.ButtonPressed += OnButton;
  }

  static void OnButton(SystemMediaTransportControls sender, SystemMediaTransportControlsButtonPressedEventArgs e) {
    var b = e.Button;
    // Stay Playing, so the next press comes here again.
    if (b == SystemMediaTransportControlsButton.Play || b == SystemMediaTransportControlsButton.Pause) {
      try { sender.PlaybackStatus = MediaPlaybackStatus.Playing; } catch (Exception) { }
    }
    Emit("BUTTON " + b.ToString().ToUpperInvariant());
  }

  public static void Run() {
    Console.OutputEncoding = new UTF8Encoding(false);
    var t = new Thread(() => {
      try { Setup(); }
      catch (Exception ex) {
        Console.Error.WriteLine("SMTC setup failed: " + ex.GetType().FullName + ": " + ex.Message);
        Environment.Exit(2);
      }
      Emit("READY");
      forever.WaitOne(); // keep the MTA thread, and with it the SMTC objects, alive
    });
    t.IsBackground = true;
    t.SetApartmentState(ApartmentState.MTA);
    t.Start();
    while (Console.In.ReadLine() != null) { }
    Environment.Exit(0);
  }
}
'@
$meta = "$env:windir\System32\WinMetadata"
$fw = [Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()
$cp = New-Object System.CodeDom.Compiler.CompilerParameters
$cp.GenerateInMemory = $true
[void]$cp.ReferencedAssemblies.Add("System.dll")
foreach ($r in @(
  "$meta\Windows.Media.winmd",
  "$meta\Windows.Foundation.winmd",
  (Join-Path $fw "System.Runtime.WindowsRuntime.dll"),
  (Join-Path $fw "System.Runtime.dll"),
  (Join-Path $fw "System.Runtime.InteropServices.WindowsRuntime.dll")
)) { [void]$cp.ReferencedAssemblies.Add($r) }
$res = (New-Object Microsoft.CSharp.CSharpCodeProvider).CompileAssemblyFromSource($cp, $src)
if ($res.Errors.HasErrors) {
  foreach ($e in $res.Errors) { [Console]::Error.WriteLine("compile: " + $e.ToString()) }
  exit 3
}
[EarphoneKey]::Run()
