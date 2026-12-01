' Start the 夥伴 without a console window. The desktop shortcut runs this file.
' It builds and starts the app from this repo (npm start). A second start only focuses the running 夥伴.
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
repo = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
shell.CurrentDirectory = repo
' 0 = hidden window, False = do not wait.
shell.Run "cmd /c npm start > """ & repo & "\start-buddy.log"" 2>&1", 0, False
