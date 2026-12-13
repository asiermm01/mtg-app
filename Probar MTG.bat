@echo off
rem MODO DESARROLLO: arranca la app con recarga en caliente y ventana de registro. Para el uso diario usa el acceso directo "MTG".
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title MTG - Realidad y Ficcion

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
rem Instalada sin git: descarga la ultima version y copia el codigo sin tocar data, .env ni este archivo.
echo Descargando la ultima version desde GitHub...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $tmp=Join-Path $env:TEMP 'mtg-app-update.zip'; Invoke-WebRequest -Uri 'https://github.com/asiermm01/mtg-app/archive/refs/heads/main.zip' -OutFile $tmp; $x=Join-Path $env:TEMP 'mtg-app-update'; if (Test-Path $x) { Remove-Item $x -Recurse -Force }; Expand-Archive $tmp -DestinationPath $x"
if errorlevel 1 goto sinupdate
robocopy "%TEMP%\mtg-app-update\mtg-app-main" "%~dp0." /E /XD data node_modules /XF .env "Probar MTG.bat" /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 goto sinupdate
echo Codigo actualizado.
goto instalar

:sinupdate
echo Aviso: no se pudo actualizar. Sigo con la version que tienes.

:instalar
echo Instalando o revisando dependencias. La primera vez tarda unos minutos...
call npm install --no-fund --no-audit
if errorlevel 1 goto fallonpm

if exist ".env" goto arrancar
copy ".env.example" ".env" >nul
echo Creado el archivo .env con la configuracion por defecto.

:arrancar
echo.
echo La app se abre en el navegador: http://127.0.0.1:5173
echo Para pararla, cierra esta ventana.
echo.
call npm run dev
pause
exit /b 0

:sinnode
echo No encuentro Node.js. Instala la version LTS desde https://nodejs.org y vuelve a abrir este archivo.
start "" https://nodejs.org/es/download
pause
exit /b 1

:nodeviejo
echo Tu Node.js es la version %NODEMAJOR%. La app necesita la 20 o superior: instala la LTS desde https://nodejs.org
start "" https://nodejs.org/es/download
pause
exit /b 1

:fallonpm
echo.
echo La instalacion de dependencias ha fallado. Copia el texto de esta ventana y pasaselo a Claude.
pause
exit /b 1
