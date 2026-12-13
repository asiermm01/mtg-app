# Crea el acceso directo "MTG" en el escritorio y en el menu Inicio, con su icono.
# Para la barra de tareas: clic derecho en el acceso del menu Inicio > Anclar a la barra de tareas
# (Windows no deja que un programa se ancle solo).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$sh = New-Object -ComObject WScript.Shell
$destinos = @(
  [Environment]::GetFolderPath('Desktop'),
  (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs')
)
foreach ($d in $destinos) {
  $lnk = $sh.CreateShortcut((Join-Path $d 'MTG.lnk'))
  $lnk.TargetPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
  $lnk.Arguments = '"' + (Join-Path $root 'scripts\windows\MTG.vbs') + '"'
  $lnk.WorkingDirectory = $root
  $lnk.IconLocation = (Join-Path $root 'scripts\windows\mtg.ico') + ',0'
  $lnk.Description = 'MTG - Realidad y Ficcion'
  $lnk.Save()
}
Write-Host 'Accesos directos "MTG" creados en el escritorio y en el menu Inicio.'
