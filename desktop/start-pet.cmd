@echo off
setlocal EnableExtensions

set "SCRIPT_DIR=%~dp0"
set "APP_SCRIPT=%SCRIPT_DIR%gemini_cat_pet.py"
set "REQ_FILE=%SCRIPT_DIR%requirements.txt"
set "PY_CHECK="
set "PY_ARGS="
set "PYW_RUN="

if not exist "%APP_SCRIPT%" (
    call :ShowError "Missing gemini_cat_pet.py in: %SCRIPT_DIR%"
    exit /b 1
)

for %%V in ("%SCRIPT_DIR%.venv" "%SCRIPT_DIR%..\.venv" "%SCRIPT_DIR%venv" "%SCRIPT_DIR%..\venv") do (
    if not defined PYW_RUN if exist "%%~fV\Scripts\python.exe" (
        set "PY_CHECK=%%~fV\Scripts\python.exe"
        set "PY_ARGS="
        if exist "%%~fV\Scripts\pythonw.exe" (
            set "PYW_RUN=%%~fV\Scripts\pythonw.exe"
        ) else (
            set "PYW_RUN=%%~fV\Scripts\python.exe"
        )
    )
)

if not defined PYW_RUN (
    where py.exe >nul 2>&1
    if not errorlevel 1 (
        py.exe -3 -c "import sys" >nul 2>&1
        if not errorlevel 1 (
            set "PY_CHECK=py.exe"
            set "PY_ARGS=-3"
            for /f "usebackq delims=" %%P in (`py.exe -3 -c "import os,sys; w=os.path.join(os.path.dirname(sys.executable),'pythonw.exe'); print(w if os.path.exists(w) else sys.executable)" 2^>nul`) do set "PYW_RUN=%%P"
        )
    )
)

if not defined PYW_RUN (
    where pythonw.exe >nul 2>&1
    if not errorlevel 1 (
        for /f "usebackq delims=" %%P in (`where pythonw.exe 2^>nul`) do (
            echo "%%~fP" | findstr /i /c:"\WindowsApps\" >nul
            if errorlevel 1 echo "%%~fP" | findstr /i /c:"\Temp\" >nul
            if errorlevel 1 if not defined PYW_RUN (
                set "PYW_RUN=%%~fP"
                if exist "%%~dpPpython.exe" set "PY_CHECK=%%~dpPpython.exe"
            )
        )
    )
)

if not defined PYW_RUN (
    where python.exe >nul 2>&1
    if not errorlevel 1 (
        for /f "usebackq delims=" %%P in (`where python.exe 2^>nul`) do (
            echo "%%~fP" | findstr /i /c:"\WindowsApps\" >nul
            if errorlevel 1 echo "%%~fP" | findstr /i /c:"\Temp\" >nul
            if errorlevel 1 if not defined PYW_RUN (
                set "PY_CHECK=%%~fP"
                set "PYW_RUN=%%~fP"
            )
        )
    )
)

if not defined PYW_RUN (
    call :ShowError "Python 3 not found. Please install Python 3.10+ and run: pip install -r '%REQ_FILE%'"
    exit /b 1
)

if defined PY_CHECK (
    "%PY_CHECK%" %PY_ARGS% -c "import PyQt6, numpy, PIL" >nul 2>&1
    if errorlevel 1 (
        call :ShowError "Missing Python dependencies (PyQt6 / numpy / Pillow). Please run: '%PY_CHECK%' %PY_ARGS% -m pip install -r '%REQ_FILE%'"
        exit /b 1
    )
)

start "" "%PYW_RUN%" "%APP_SCRIPT%" %*
exit /b 0

:ShowError
set "ERR_MSG=%~1"
echo [Gemini Cat] %ERR_MSG%
where powershell.exe >nul 2>&1
if not errorlevel 1 (
    powershell.exe -NoProfile -NonInteractive -Command "Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show($env:ERR_MSG, 'Gemini Cat Desktop Pet', 'OK', 'Error') | Out-Null" >nul 2>&1
) else (
    pause
)
exit /b 0
