Set fso = CreateObject("Scripting.FileSystemObject")
toolDir = fso.GetParentFolderName(WScript.ScriptFullName)
repoRoot = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(toolDir)))
Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = repoRoot
shell.Run "node """ & toolDir & "\\result-gate-service.mjs""", 0, False
