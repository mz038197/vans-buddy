# Slide show steps for Vans Buddy. Started by src/main/slides.ts. See the line protocol there.
# Keep this file ASCII only: Windows PowerShell 5.1 reads a UTF-8 file without a BOM as ANSI.
# It attaches to the PowerPoint that runs now. It never starts PowerPoint (no New-Object) and never closes it (no Quit).
# Next and Previous do the next or previous animation first, as a presenter remote does. So the page number can stay
# the same after a step that worked.
# The helper exits when stdin closes.
$ErrorActionPreference = "Stop"

# The running PowerPoint, or $null. Windows PowerShell 5.1 has GetActiveObject, PowerShell 7 does not.
function Get-PowerPoint {
  try { return [Runtime.InteropServices.Marshal]::GetActiveObject("PowerPoint.Application") } catch {
    # MK_E_UNAVAILABLE: it does not run. CO_E_CLASSSTRING: it is not installed.
    if ((Get-ErrorCode $_) -in "0x800401E3", "0x800401F3") { return $null }
    throw
  }
}

function Get-ErrorCode($record) { "0x{0:X8}" -f $record.Exception.GetBaseException().HResult }

# PowerPoint can be busy for a moment (RPC_E_CALL_REJECTED, RPC_E_SERVERCALL_RETRYLATER). It did not do the call then,
# so it is safe to try again. After any other error it can be done already: never try that again.
function Invoke-Office([scriptblock]$call) {
  for ($officeTry = 0; ; $officeTry++) {
    try { return & $call } catch {
      if ($officeTry -ge 20 -or (Get-ErrorCode $_) -notin "0x80010001", "0x8001010A") { throw }
      Start-Sleep -Milliseconds 100
    }
  }
}

function Invoke-Step([string]$step) {
  $app = Invoke-Office { Get-PowerPoint }
  if ($null -eq $app) { return "NO-SHOW" }
  if ((Invoke-Office { $app.SlideShowWindows.Count }) -eq 0) { return "NO-SHOW" }
  $view = Invoke-Office { $app.SlideShowWindows.Item(1).View }
  if ($step -eq "next") { Invoke-Office { $view.Next() } | Out-Null } else { Invoke-Office { $view.Previous() } | Out-Null }
  return "DONE"
}

[Console]::Out.WriteLine("READY")
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if ($line -ne "next" -and $line -ne "previous") { continue }
  try { $answer = Invoke-Step $line } catch { $answer = "ERROR $(Get-ErrorCode $_)" }
  [Console]::Out.WriteLine($answer)
  # Let go of PowerPoint. Else it stays in memory after the teacher closes it.
  [GC]::Collect()
  [GC]::WaitForPendingFinalizers()
}
