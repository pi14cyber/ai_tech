' Starts the single external DSH runtime supervisor without a console window.
' It is intentionally independent from DeepSeek Harness: closing/restarting DSH
' must not terminate the supervisor or the Telegram components it owns.
Set fso = CreateObject("Scripting.FileSystemObject")
toolDir = fso.GetParentFolderName(WScript.ScriptFullName)
repoRoot = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(toolDir)))
Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = repoRoot
shell.Run "node """ & toolDir & "\dsh-runtime-supervisor.cjs""", 0, False
