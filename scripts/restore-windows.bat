@echo off
REM Restore an encrypted backup:  scripts\restore-windows.bat backups\kanaga-2026-11-25_2100.dump.enc
REM Stop the billing server window first. This REPLACES the data in the database with the backup.
if "%~1"=="" ( echo Usage: restore-windows.bat path\to\backup.dump.enc & exit /b 1 )
set "PGBIN=C:\Program Files\PostgreSQL\16\bin"
set "ROOT=%~dp0.."
set "PLAIN=%TEMP%\kanaga-restore.dump"
node "%ROOT%\scripts\backup-crypt.js" decrypt "%~1" "%PLAIN%" --env "%ROOT%\server\.env"
if errorlevel 1 ( echo Could not open the backup. Check BACKUP_PASSWORD in server\.env. & exit /b 1 )
"%PGBIN%\pg_restore.exe" -U kanaga -h localhost -d kanaga_billing --clean "%PLAIN%"
set ERR=%errorlevel%
del /q "%PLAIN%"
if not "%ERR%"=="0" ( echo Restore finished with warnings or errors - read the messages above. & exit /b 1 )
echo Restore complete. Start the billing server again.
