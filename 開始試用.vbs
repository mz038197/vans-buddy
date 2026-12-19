' VC-329: open the trial window (A, B, C) with a double click. THROWAWAY code.
' ASCII only. It builds first (a few seconds), then starts src/trial/app.ts.
' --check: the same, but the app opens no window. --wait: only this file uses it, for the "please wait" message.
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
shell.CurrentDirectory = fso.GetParentFolderName(WScript.ScriptFullName)
extra = ""
If WScript.Arguments.Count > 0 Then extra = WScript.Arguments(0)
' "Buddy trial"
title = ChrW(&H5925) & ChrW(&H4F34) & ChrW(&H8A66) & ChrW(&H7528)
If extra = "--wait" Then
  ' "Opening. Please wait a few seconds." It closes by itself after 4 seconds.
  shell.Popup ChrW(&H6B63) & ChrW(&H5728) & ChrW(&H6253) & ChrW(&H958B) & ChrW(&HFF0C) & ChrW(&H8ACB) & ChrW(&H7B49) & ChrW(&H5E7E) & ChrW(&H79D2) & ChrW(&H3002) & ChrW(&H9019) & ChrW(&H500B) & ChrW(&H8996) & ChrW(&H7A97) & ChrW(&H6703) & ChrW(&H81EA) & ChrW(&H5DF1) & ChrW(&H95DC) & ChrW(&H6389) & ChrW(&H3002), 4, title, 64
  WScript.Quit 0
End If
If extra = "" Then shell.Run "wscript.exe """ & WScript.ScriptFullName & """ --wait", 1, False
' 0 = hidden console, True = wait, so a failure shows a message.
code = shell.Run("cmd /c npm run build && node_modules\electron\dist\electron.exe dist\trial\app.js " & extra, 0, True)
' "The trial did not open. Please tell Fansi."
If code <> 0 And extra = "" Then MsgBox ChrW(&H8A66) & ChrW(&H7528) & ChrW(&H6C92) & ChrW(&H6709) & ChrW(&H6253) & ChrW(&H958B) & ChrW(&H3002) & ChrW(&H8ACB) & ChrW(&H544A) & ChrW(&H8A34) & ChrW(&H51E1) & ChrW(&H601D) & ChrW(&H3002), 48, title
WScript.Quit code
