# Read-only checks before a trial of VC-329. Started by src/trial/desk.ts. THROWAWAY code.
# Keep this file ASCII only: Windows PowerShell 5.1 reads a UTF-8 file without a BOM as ANSI.
# It prints one JSON object. It changes nothing: no window, no key, no sound, no setting.
# -Broken: every sound check fails, as on a computer where Windows gives no answer. For a test.
param([switch]$Broken)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$src = @'
using System;
using System.Runtime.InteropServices;
public static class SoundOutput {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Enumerator { }
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IEnumerator { int EnumAudioEndpoints(int flow, int mask, out IntPtr devices); [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IDevice device); }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDevice { int Activate(ref Guid id, int ctx, IntPtr p, out IntPtr o); int OpenPropertyStore(int access, out IStore store); }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IStore { int GetCount(out int n); int GetAt(int i, out Key key); int GetValue(ref Key key, out Variant value); }
  [StructLayout(LayoutKind.Sequential)] struct Key { public Guid fmtid; public int pid; }
  [StructLayout(LayoutKind.Sequential)] struct Variant { public short vt; public short a; public short b; public short c; public IntPtr p; public IntPtr q; }
  // The friendly name of the default output, or "" when there is none.
  public static string Name() {
    IDevice device;
    if (((IEnumerator)new Enumerator()).GetDefaultAudioEndpoint(0, 1, out device) != 0) return "";
    IStore store; Variant value;
    device.OpenPropertyStore(0, out store);
    var key = new Key(); key.fmtid = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"); key.pid = 14;
    store.GetValue(ref key, out value);
    return Marshal.PtrToStringUni(value.p) ?? "";
  }
}
'@
try { Add-Type -TypeDefinition $src } catch { [Console]::Error.WriteLine($_.Exception.Message) }

# Media sessions that play now: they take the play key of the earphone.
function Get-Playing {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $type = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $asTask = [WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  } | Select-Object -First 1
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($type::RequestAsync()))
  if (-not $task.Wait(5000)) { throw "no media session manager" }
  foreach ($s in $task.Result.GetSessions()) {
    if ([string]$s.GetPlaybackInfo().PlaybackStatus -eq 'Playing') { [string]$s.SourceAppUserModelId }
  }
}

# Programs that use the microphone now: Windows writes LastUsedTimeStop = 0 while one does.
function Get-Microphone {
  $root = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone'
  # An error ends the function, and then the answer is "not known".
  foreach ($path in @($root, "$root\NonPackaged")) {
    foreach ($key in @(Get-ChildItem $path)) {
      $start = $key.GetValue('LastUsedTimeStart'); $stop = $key.GetValue('LastUsedTimeStop')
      if ($start -and $null -ne $stop -and $stop -eq 0) { $key.PSChildName }
    }
  }
}

# A sound check that fails must not stop trial A or B. It gives null, and trial C then asks the teacher.
$playing = $null; $microphone = $null; $output = $null
if ($Broken) { function Get-Playing { throw "broken" }; function Get-Microphone { throw "broken" } }
try { $playing = @(Get-Playing) } catch { [Console]::Error.WriteLine($_.Exception.Message) }
try { $microphone = @(Get-Microphone) } catch { [Console]::Error.WriteLine($_.Exception.Message) }
try { if ($Broken) { throw "broken" }; $output = [SoundOutput]::Name() } catch { [Console]::Error.WriteLine($_.Exception.Message) }
$out = @{
  powerPointOpen = [bool](Get-Process POWERPNT -ErrorAction SilentlyContinue)
  chromeOpen = [bool](Get-Process chrome -ErrorAction SilentlyContinue)
  playing = $playing
  microphone = $microphone
  output = $output
}
$out | ConvertTo-Json -Compress
