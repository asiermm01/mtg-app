' MTG: abre la app como una ventana propia, sin consola. Lo usa el acceso directo de la barra de tareas.
' Si el servidor no esta en marcha, lo arranca oculto; se apaga solo 15 min despues de cerrar la ventana.
Option Explicit
Dim sh, fso, root, url, i, browser
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)))
url = "http://127.0.0.1:3001"

If Not Responde(url & "/api/health") Then
  If Not fso.FileExists(root & "\apps\server\dist\index.js") Or Not fso.FileExists(root & "\apps\web\dist\index.html") Then
    MsgBox "La app no esta preparada todavia. Se abrira 'Actualizar MTG' para instalarla; despues vuelve a abrir MTG.", vbInformation, "MTG"
    sh.Run """" & root & "\Actualizar MTG.bat""", 1, False
    WScript.Quit
  End If
  If Not fso.FolderExists(root & "\data") Then fso.CreateFolder(root & "\data")
  sh.CurrentDirectory = root
  sh.Environment("PROCESS")("MTG_IDLE_EXIT_MINUTES") = "15"
  sh.Environment("PROCESS")("NODE_ENV") = "production"
  sh.Run "cmd /c node apps\server\dist\index.js >> data\servidor.log 2>&1", 0, False
  For i = 1 To 60
    WScript.Sleep 500
    If Responde(url & "/api/health") Then Exit For
  Next
  If Not Responde(url & "/api/health") Then
    MsgBox "El servidor de la app no ha arrancado. Revisa data\servidor.log o abre 'Probar MTG.bat' para ver el error.", vbExclamation, "MTG"
    WScript.Quit
  End If
End If

' Ventana de aplicacion (sin barra de direcciones) con Edge o Chrome; si no, el navegador por defecto.
browser = Buscar(Array( _
  "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe", _
  "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe", _
  "%ProgramFiles%\Google\Chrome\Application\chrome.exe", _
  "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe", _
  "%LocalAppData%\Google\Chrome\Application\chrome.exe"))
If browser <> "" Then
  sh.Run """" & browser & """ --app=" & url, 1, False
Else
  sh.Run url, 1, False
End If

Function Buscar(rutas)
  Dim r, p
  Buscar = ""
  For Each r In rutas
    p = sh.ExpandEnvironmentStrings(r)
    If fso.FileExists(p) Then
      Buscar = p
      Exit Function
    End If
  Next
End Function

Function Responde(u)
  Dim h
  On Error Resume Next
  Set h = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  h.setTimeouts 1000, 1000, 1000, 1000
  h.Open "GET", u, False
  h.Send
  Responde = (Err.Number = 0 And h.Status = 200)
  On Error GoTo 0
End Function
