' Starts a command with SW_HIDE from process creation and waits for its exit code.
' Usage: wscript.exe dsh-hidden-run.vbs <program> [arguments...]
' wscript.exe is a GUI-subsystem process, so PowerShell/Node never get a visible
' console window even for the fraction of a second before their own startup.
Option Explicit
On Error Resume Next
If WScript.Arguments.Count = 0 Then WScript.Quit 64

Dim command, index, arg, shell, result
command = ""
For index = 0 To WScript.Arguments.Count - 1
  arg = WScript.Arguments(index)
  If InStr(arg, Chr(34)) > 0 Then WScript.Quit 65
  If index > 0 Then command = command & " "
  command = command & Chr(34) & arg & Chr(34)
Next

Set shell = CreateObject("WScript.Shell")
result = shell.Run(command, 0, True)
If Err.Number <> 0 Then WScript.Quit 70
WScript.Quit result
