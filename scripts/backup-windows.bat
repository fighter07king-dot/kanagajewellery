@echo off
REM Daily ENCRYPTED backup of the billing database (Windows install without Docker).
REM Schedule it in Windows Task Scheduler to run every evening.
REM The backup is encrypted with AES-256-GCM using BACKUP_PASSWORD from server\.env.
REM Without that password the backup cannot be opened - keep it written down somewhere safe.
REM Change PGBIN if PostgreSQL is installed in a different folder.
set "PGBIN=C:\Program Files\PostgreSQL\16\bin"
set "ROOT=%~dp0.."
set "BACKUPDIR=%ROOT%\backups"
if not exist "%BACKUPDIR%" mkdir "%BACKUPDIR%"
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd_HHmm"') do set STAMP=%%i
set "PLAIN=%BACKUPDIR%\kanaga-%STAMP%.dump"
"%PGBIN%\pg_dump.exe" -U kanaga -h localhost -d kanaga_billing -Fc -f "%PLAIN%"
if errorlevel 1 goto :fail
node "%ROOT%\scripts\backup-crypt.js" encrypt "%PLAIN%" "%PLAIN%.enc" --env "%ROOT%\server\.env"
if errorlevel 1 goto :fail
del /q "%PLAIN%"
echo Encrypted backup saved: %PLAIN%.enc
exit /b 0
:fail
if exist "%PLAIN%" del /q "%PLAIN%"
echo Backup FAILED
exit /b 1
