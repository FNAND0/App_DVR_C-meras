#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif

#define AppName "NVR Corujão"
#define AppPublisher "Corujão NVR"
#define AppIdValue "{{DAE09CB6-8629-45A8-A72D-06A9E018FBDA}"
#define AppFolder "..\dist\CorujaoNVR"

[Setup]
AppId={#AppIdValue}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher={#AppPublisher}
DefaultDirName={localappdata}\Programs\CorujaoNVR
DefaultGroupName=NVR Corujão
UninstallDisplayName=NVR Corujão
UninstallDisplayIcon={app}\CorujaoNVR.exe
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64
DisableProgramGroupPage=yes
OutputDir=..\dist\installer
OutputBaseFilename=Instalador-Corujao-NVR-Windows-x64
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "brazilianportuguese"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"

[Tasks]
Name: "desktopicon"; Description: "Criar atalho na área de trabalho"; GroupDescription: "Atalhos:"

[Files]
Source: "{#AppFolder}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\NVR Corujão"; Filename: "{app}\CorujaoNVR.exe"; WorkingDir: "{app}"
Name: "{autodesktop}\NVR Corujão"; Filename: "{app}\CorujaoNVR.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\CorujaoNVR.exe"; Description: "Iniciar NVR Corujão"; Flags: nowait postinstall skipifsilent
