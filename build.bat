@echo off
setlocal EnableExtensions
set "staged_exe="
set "cargo_options="
set "pause_on_failure=1"
set "build_only="
set "cargo_action=build"

:parse_args
if "%~1"=="" goto :build
if /i "%~1"=="--offline" (
    set "cargo_options=--offline"
) else if /i "%~1"=="--no-pause" (
    set "pause_on_failure="
) else if /i "%~1"=="--build-only" (
    set "build_only=1"
) else if /i "%~1"=="--check" (
    set "cargo_action=check"
) else if /i "%~1"=="--help" (
    goto :help
) else (
    call :usage
    exit /b 1
)
shift
goto :parse_args

:build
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
set "rust_target=x86_64-pc-windows-msvc"
set "release_exe=%CARGO_TARGET_DIR%\%rust_target%\release\PokeIdleDECK.exe"
cargo +stable-x86_64-pc-windows-msvc %cargo_action% --manifest-path src-tauri\Cargo.toml --locked --release --target %rust_target% --bin PokeIdleDECK --features custom-protocol %cargo_options%
if errorlevel 1 goto :failed_in_project
if /i "%cargo_action%"=="check" (
    echo Verificacao concluida.
    goto :success
)
if not exist "%release_exe%" goto :failed_in_project
if defined build_only (
    echo Executavel gerado em "%release_exe%".
    goto :success
)

set "staged_exe=%CARGO_TARGET_DIR%\PokeIdleDECK-%RANDOM%-%RANDOM%.exe"
copy /y "%release_exe%" "%staged_exe%" >nul
if errorlevel 1 goto :failed_in_project
move /y "%staged_exe%" "%CD%\PokeIdleDECK.exe" >nul
if errorlevel 1 (
    echo Feche o PokeIdleDECK e tente novamente.
    goto :failed_in_project
)

echo Build pronto em "%CD%\PokeIdleDECK.exe".
:success
popd
exit /b 0

:help
call :usage
exit /b 0

:usage
echo Uso: build.bat [--offline] [--no-pause] [--build-only ^| --check]
echo   --offline     Usa as dependencias ja disponiveis no computador.
echo   --no-pause    Retorna o codigo de erro sem aguardar entrada.
echo   --build-only  Gera o executavel em src-tauri\target sem substituir a copia da raiz.
echo   --check       Verifica o codigo sem gerar executavel.
exit /b 0

:failed_in_project
if defined staged_exe if exist "%staged_exe%" del /q "%staged_exe%"
popd
:failed
echo Nao foi possivel atualizar o PokeIdleDECK.exe.
if defined pause_on_failure pause
exit /b 1
