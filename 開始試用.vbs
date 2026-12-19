' VC-329: open the trial window (A, B, C) with a double click. THROWAWAY code. ASCII only.
' helpers/trial-open.js shows the window at once and then builds. Its arguments are there too.
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
shell.CurrentDirectory = fso.GetParentFolderName(WScript.ScriptFullName)
extra = ""
If WScript.Arguments.Count > 0 Then extra = WScript.Arguments(0)
exe = "node_modules\electron\dist\electron.exe"
code = 1
' 1 = a normal window, True = wait, so a failure shows a message.
If fso.FileExists(exe) Then code = shell.Run(exe & " helpers\trial-open.js " & extra, 1, True)
' "The trial did not open. Please tell Fansi." 4096 = above all other windows.
If code <> 0 And extra = "" Then MsgBox ChrW(&H8A66) & ChrW(&H7528) & ChrW(&H6C92) & ChrW(&H6709) & ChrW(&H6253) & ChrW(&H958B) & ChrW(&H3002) & ChrW(&H8ACB) & ChrW(&H544A) & ChrW(&H8A34) & ChrW(&H51E1) & ChrW(&H601D) & ChrW(&H3002), 48 + 4096, ChrW(&H5925) & ChrW(&H4F34) & ChrW(&H8A66) & ChrW(&H7528)
WScript.Quit code
