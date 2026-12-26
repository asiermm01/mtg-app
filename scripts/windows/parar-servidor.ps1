# Apaga el servidor de MTG que siga encendido, para que la proxima vez arranque la version nueva.
# Solo cierra el proceso si es el servidor de la app; si otro programa usa el puerto, no lo toca.
param([int]$Port = 3001)
$pids = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
  Select-Object -ExpandProperty OwningProcess -Unique)
foreach ($id in $pids) {
  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id"
  if ($p.Name -ne 'node.exe' -or $p.CommandLine -notmatch 'apps[\\/]server[\\/]dist[\\/]index\.js') {
    Write-Host "Aviso: el puerto $Port lo usa otro programa ($($p.Name)). No se ha cerrado."
    continue
  }
  try {
    Stop-Process -Id $id -Force -ErrorAction Stop
    Write-Host 'Servidor anterior de MTG apagado.'
  } catch {
    Write-Host 'Aviso: no se pudo apagar el servidor anterior. Reinicia el ordenador antes de abrir MTG.'
  }
}
exit 0
