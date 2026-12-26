@echo off
rem Actualiza la app MTG (codigo, dependencias y compilacion) y crea los accesos directos.
rem Despues, abrela con el acceso directo "MTG" (escritorio, menu Inicio o barra de tareas).
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Actualizar MTG

where node >nul 2>nul
if errorlevel 1 goto sinnode
for /f "tokens=1 delims=v." %%v in ('node -v') do set NODEMAJOR=%%v
if %NODEMAJOR% LSS 20 goto nodeviejo

if not exist ".git" goto actualizarzip
where git >nul 2>nul
if errorlevel 1 goto actualizarzip
echo Buscando la ultima version en GitHub...
git pull --ff-only
if errorlevel 1 echo Aviso: no se pudo actualizar. Sigo con la version que tienes.
goto instalar

:actualizarzip
echo Descargando la ultima version desde GitHub...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $tmp=Join-Path $env:TEMP 'mtg-app-update.zip'; Invoke-WebRequest -Uri 'https://github.com/asiermm01/mtg-app/archive/refs/heads/main.zip' -OutFile $tmp; $x=Join-Path $env:TEMP 'mtg-app-update'; if (Test-Path $x) { Remove-Item $x -Recurse -Force }; Expand-Archive $tmp -DestinationPath $x"
if errorlevel 1 goto sinupdate
robocopy "%TEMP%\mtg-app-update\mtg-app-main" "%~dp0." /E /XD data node_modules /XF .env "Actualizar MTG.bat" /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 goto sinupdate
echo Codigo actualizado.
goto instalar

:sinupdate
echo Aviso: no se pudo actualizar. Sigo con la version que tienes.

:instalar
echo Instalando o revisando dependencias...
call npm install --no-fund --no-audit
if errorlevel 1 goto fallo
if not exist ".env" copy ".env.example" ".env" >nul
echo Compilando la app (menos de un minuto)...
call npm run build
if errorlevel 1 goto fallo
rem El servidor antiguo sigue en memoria un rato y no conoce los archivos nuevos: hay que apagarlo.
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\windows\parar-servidor.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\windows\crear-accesos.ps1"
echo.
echo Listo. Abre la app con el acceso directo "MTG".
echo Para anclarla: menu Inicio, busca MTG, clic derecho y "Anclar a la barra de tareas".
echo Si la ventana de MTG estaba abierta, cierrala y vuelve a abrirla para ver la version nueva.
pause
exit /b 0

:sinnode
echo No encuentro Node.js. Instala la version LTS desde https://nodejs.org y vuelve a abrir este archivo.
start "" https://nodejs.org/es/download
pause
exit /b 1

:nodeviejo
echo Tu Node.js es la version %NODEMAJOR%. La app necesita la 20 o superior.
start "" https://nodejs.org/es/download
pause
exit /b 1

:fallo
echo.
echo Ha fallado. Copia el texto de esta ventana y pasaselo a Claude.
pause
exit /b 1
