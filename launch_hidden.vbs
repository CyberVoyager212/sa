Set objShell = CreateObject("WScript.Shell")
objShell.Run "node """ & CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName) & "\index.js""", 0, False
