' Start the 夥伴 without a console window. The desktop shortcut runs this file.
' It builds and starts the app from this repo (npm start). While the app starts or runs, a second start does nothing.
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
repo = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
shell.CurrentDirectory = repo
start = "cmd /c npm start > """ & repo & "\start-buddy"
If Not IsRunning() Then
  ' 0 = hidden window, False = do not wait.
  shell.Run start & FreeLog() & """ 2>&1", 0, False
End If

' The cmd of a start stays until the app ends.
Function IsRunning()
  IsRunning = False
  On Error Resume Next
  For Each process In GetObject("winmgmts:").ExecQuery("SELECT CommandLine FROM Win32_Process WHERE Name = 'cmd.exe'")
    found = 0 ' An error in an If goes into its Then, so look first.
    found = InStr(1, process.CommandLine, Mid(start, 5), vbTextCompare)
    If found > 0 Then IsRunning = True
  Next
End Function

' Agent Browser stays open after the app ends (ADR 0013), and it keeps the log of its start open. cmd cannot write that file and then runs nothing.
' So take the first log that is free. This is the end of its name.
Function FreeLog()
  On Error Resume Next
  For i = 1 To 9
    FreeLog = ".log"
    If i > 1 Then FreeLog = "-" & i & ".log"
    Err.Clear
    fso.OpenTextFile(repo & "\start-buddy" & FreeLog, 2, True).Close
    If Err.Number = 0 Then Exit Function
  Next
End Function
