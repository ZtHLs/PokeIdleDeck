@echo off
setlocal
set "staged_exe="
pushd "%~dp0" || goto :failed

if exist "build.local.bat" (
    call "build.local.bat"
    if errorlevel 1 goto :failed_in_project
)

set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
where cargo.exe >nul 2>&1
if errorlevel 1 (
    echo Instale o Rust estavel para Windows x64 pelo rustup.
    goto :failed_in_project
)

set "CARGO_TARGET_DIR=%CD%\src-tauri\target"
set "CARGO_BUILD_TARGET="
cargo +stable-x86_64-pc-windows-msvc build --manifest-path src-tauri\Cargo.toml --locked --release --bin PokeIdleDECK --features custom-protocol
if errorlevel 1 goto :failed_in_project

set "staged_exe=%CARGO_TARGET_DIR%\PokeIdleDECK-%RANDOM%-%RANDOM%.exe"
copy /y "%CARGO_TARGET_DIR%\release\PokeIdleDECK.exe" "%staged_exe%" >nul
if errorlevel 1 goto :failed_in_project
move /y "%staged_exe%" "%CD%\PokeIdleDECK.exe" >nul
if errorlevel 1 (
    echo Feche o PokeIdleDECK e tente novamente.
    goto :failed_in_project
)

echo Build pronto em "%CD%\PokeIdleDECK.exe".
popd
exit /b 0

:failed_in_project
if defined staged_exe if exist "%staged_exe%" del /q "%staged_exe%"
popd
:failed
echo Nao foi possivel atualizar o PokeIdleDECK.exe.
if /i not "%~1"=="--no-pause" pause
exit /b 1
