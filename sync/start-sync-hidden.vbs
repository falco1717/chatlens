' Starts the ChatLens sync agent with no window and keeps it running: if the
' agent exits for any reason it is started again after a short pause. A shortcut
' to this file sits in the Startup folder so it runs at logon.
' Log: sync.log in the agent's state folder (%LOCALAPPDATA%\ChatLens or ...\agent).
'
' Exit codes that mean "stop for good": 2 = no server configured,
' 3 = this PC was removed from ChatLens. Anything else is restarted.
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
here = fso.GetParentFolderName(WScript.ScriptFullName)
node = "C:\Program Files\nodejs\node.exe"
If Not fso.FileExists(node) Then node = "node"
cmd = """" & node & """ """ & here & "\chatlens-sync.mjs"""
pause = 5000
Do
  started = Timer
  code = sh.Run(cmd, 0, True)   ' hidden, wait for it to exit
  If code = 2 Or code = 3 Then Exit Do
  If code = 4 Then Exit Do      ' another agent already runs: nothing to supervise
  ' back off if it keeps dying straight away, up to a minute
  If Timer - started < 30 Then
    pause = pause * 2
    If pause > 60000 Then pause = 60000
  Else
    pause = 5000
  End If
  WScript.Sleep pause
Loop
