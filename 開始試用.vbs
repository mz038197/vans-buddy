' VC-329: open the trial window (A, B, C) with a double click. THROWAWAY code.
' ASCII only. It builds first (a few seconds), then starts src/trial/app.ts. Arguments go to the app (a test uses --check).
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
shell.CurrentDirectory = fso.GetParentFolderName(WScript.ScriptFullName)
extra = ""
For Each a In WScript.Arguments
  extra = extra & " " & a
Next
' 0 = hidden console, True = wait, so a failure shows a message.
code = shell.Run("cmd /c npm run build && node_modules\electron\dist\electron.exe dist\trial\app.js" & extra, 0, True)
If code <> 0 Then
  ' "The trial did not open. Please tell Fansi."
  text = ChrW(&H8A66) & ChrW(&H7528) & ChrW(&H6C92) & ChrW(&H6709) & ChrW(&H6253) & ChrW(&H958B) & ChrW(&H3002) & ChrW(&H8ACB) & ChrW(&H544A) & ChrW(&H8A34) & ChrW(&H51E1) & ChrW(&H601D) & ChrW(&H3002)
  If extra = "" Then MsgBox text, 48
End If
WScript.Quit code
