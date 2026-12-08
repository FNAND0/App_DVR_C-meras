param(
    [string]$Version = "1.0.0"
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$distRoot = Join-Path $root "dist"
$appDir = Join-Path $distRoot "CorujaoNVR"
$specFile = Join-Path $distRoot "CorujaoNVR.spec"
$temporaryRoot = Join-Path $env:TEMP ("corujao-nvr-build-" + [Guid]::NewGuid().ToString("N"))
$go2rtcUrl = "https://github.com/AlexxIT/go2rtc/releases/download/v1.9.13/go2rtc_win64.zip"
$ffmpegUrl = "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/latest/ffmpeg-n9.1-latest-win64-lgpl-9.1.zip"
$go2rtcSha256 = "587a1757c7b25c38b0f1291a9413d2f873cd56a697547c7e9210b58abcce5611"
$ffmpegSha256 = "49584f369b14cdf28e01c07ddf34d602e87cc20ef215e35d06a2eeac8f0bff0c"
$python = Join-Path $temporaryRoot "venv/Scripts/python.exe"
$pipLicenses = Join-Path $temporaryRoot "venv/Scripts/pip-licenses.exe"

function Assert-LastExitCode([string]$Description) {
    if ($LASTEXITCODE -ne 0) {
        throw "$Description encerrou com código $LASTEXITCODE."
    }
}

function Get-VerifiedArchive([string]$Url, [string]$Destination, [string]$ExpectedSha256) {
    Invoke-WebRequest -Uri $Url -OutFile $Destination
    $actual = (Get-FileHash -Path $Destination -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $ExpectedSha256) {
        throw "SHA-256 inválido para $([IO.Path]::GetFileName($Destination))."
    }
}

New-Item -ItemType Directory -Force -Path $temporaryRoot | Out-Null
try {
    Set-Location $root
    python -m venv (Join-Path $temporaryRoot "venv")
    Assert-LastExitCode "Criação do ambiente Python isolado"
    & $python -m pip install -r server/requirements.txt -r windows/requirements-build.txt
    Assert-LastExitCode "Instalação das dependências Python"

    if (Test-Path $appDir) {
        Remove-Item -LiteralPath $appDir -Recurse -Force
    }
    & $python -m PyInstaller --noconfirm --clean --onedir --console `
        --name CorujaoNVR --distpath $distRoot `
        --workpath (Join-Path $temporaryRoot "work") `
        --specpath $distRoot `
        --collect-all uvicorn --collect-all fastapi `
        --collect-all websockets --collect-all tzdata `
        windows/launcher.py
    Assert-LastExitCode "Empacotamento do backend Windows"

    $go2rtcArchive = Join-Path $temporaryRoot "go2rtc_win64.zip"
    $ffmpegArchive = Join-Path $temporaryRoot "ffmpeg_win64_lgpl.zip"
    Get-VerifiedArchive $go2rtcUrl $go2rtcArchive $go2rtcSha256
    Get-VerifiedArchive $ffmpegUrl $ffmpegArchive $ffmpegSha256

    $go2rtcExtract = Join-Path $temporaryRoot "go2rtc"
    $ffmpegExtract = Join-Path $temporaryRoot "ffmpeg"
    Expand-Archive -LiteralPath $go2rtcArchive -DestinationPath $go2rtcExtract
    Expand-Archive -LiteralPath $ffmpegArchive -DestinationPath $ffmpegExtract

    $relayExecutable = Get-ChildItem -LiteralPath $go2rtcExtract -Filter "go2rtc.exe" -File -Recurse | Select-Object -First 1
    $ffmpegExecutable = Get-ChildItem -LiteralPath $ffmpegExtract -Filter "ffmpeg.exe" -File -Recurse | Select-Object -First 1
    if (-not $relayExecutable -or -not $ffmpegExecutable) {
        throw "Os arquivos go2rtc.exe ou ffmpeg.exe não foram encontrados nos pacotes verificados."
    }
    $ffmpegBin = Split-Path $ffmpegExecutable.FullName
    $ffprobeExecutable = Join-Path $ffmpegBin "ffprobe.exe"
    if (-not (Test-Path $ffprobeExecutable)) {
        throw "ffprobe.exe não foi encontrado no pacote FFmpeg."
    }

    $binaryDir = Join-Path $appDir "bin"
    $licenseDir = Join-Path $appDir "LICENSES"
    New-Item -ItemType Directory -Force -Path $binaryDir, $licenseDir | Out-Null
    & $pipLicenses --format=markdown --with-urls --with-license-file --no-license-path `
        --output-file (Join-Path $licenseDir "python-dependencies.md")
    Assert-LastExitCode "Geração das licenças das dependências Python"
    Copy-Item -LiteralPath $relayExecutable.FullName -Destination (Join-Path $binaryDir "go2rtc.exe")
    Copy-Item -Path (Join-Path $ffmpegBin "*") -Destination $binaryDir -Recurse
    Copy-Item -Path @("index.html", "styles.css", "app.js", "README.md") -Destination $appDir
    Copy-Item -LiteralPath "windows/go2rtc.windows.yaml" -Destination (Join-Path $appDir "go2rtc.windows.yaml")
    Copy-Item -LiteralPath "windows/THIRD_PARTY_NOTICES.txt" -Destination (Join-Path $appDir "THIRD_PARTY_NOTICES.txt")

    Invoke-WebRequest `
        -Uri "https://raw.githubusercontent.com/AlexxIT/go2rtc/v1.9.13/LICENSE" `
        -OutFile (Join-Path $licenseDir "go2rtc-LICENSE.txt")
    Invoke-WebRequest `
        -Uri "https://raw.githubusercontent.com/FFmpeg/FFmpeg/n9.1/COPYING.LGPLv2.1" `
        -OutFile (Join-Path $licenseDir "FFmpeg-LGPL-2.1.txt")
    & (Join-Path $binaryDir "ffmpeg.exe") -buildconf 2>&1 |
        Set-Content -Encoding utf8 (Join-Path $licenseDir "ffmpeg-build-configuration.txt")
    Assert-LastExitCode "Leitura da configuração do FFmpeg"

    $compiler = Join-Path ([Environment]::GetFolderPath("ProgramFilesX86")) "Inno Setup 6\ISCC.exe"
    if (-not (Test-Path $compiler)) {
        throw "Inno Setup 6 não encontrado. Instale o Inno Setup antes de gerar o instalador."
    }
    $env:APP_VERSION = $Version
    & $compiler "/DAppVersion=$Version" "windows/installer.iss"
    Assert-LastExitCode "Compilação do instalador Inno Setup"

    $installer = Join-Path $distRoot "installer/Instalador-Corujao-NVR-Windows-x64.exe"
    if (-not (Test-Path $installer)) {
        throw "O instalador não foi gerado em $installer."
    }
    $hash = (Get-FileHash -Path $installer -Algorithm SHA256).Hash.ToLowerInvariant()
    [IO.File]::WriteAllText("$installer.sha256", "$hash  $([IO.Path]::GetFileName($installer))`n", [Text.Encoding]::ASCII)
    Write-Host "Instalador pronto: $installer"
    Write-Host "SHA-256: $hash"
}
finally {
    if (Test-Path $temporaryRoot) {
        Remove-Item -LiteralPath $temporaryRoot -Recurse -Force
    }
    if (Test-Path $specFile) {
        Remove-Item -LiteralPath $specFile -Force
    }
}
