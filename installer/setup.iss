; MIROPRINT – installer (Inno Setup 6)
; Build:  ISCC.exe /DServerUrl=https://printers.example.workers.dev setup.iss
; The per-customer licence code is read from the downloaded file name:
;   MirotechMeter_Setup_<CODE>.exe     (the cloud adds the code when serving the download)
; or from the command line:  MirotechMeter_Setup.exe /TOKEN=<CODE> /VERYSILENT

#ifndef ServerUrl
  #define ServerUrl "https://printers.example.workers.dev"
#endif
#ifndef AppVer
  #define AppVer "1.0.0"
#endif

[Setup]
AppId={{8F3C2A51-6B7D-4E0A-9C1E-2D5F7A9B3C11}
AppName=MIROPRINT
AppVersion={#AppVer}
AppVerName=MIROPRINT {#AppVer}
AppPublisher=Mirotech Solutions
AppPublisherURL=https://mirotech.tech
DefaultDirName={autopf}\MIROPRINT
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
DisableWelcomePage=yes
PrivilegesRequired=admin
OutputDir=Output
OutputBaseFilename=MirotechMeter_Setup
Compression=lzma2/max
SolidCompression=yes
SetupIconFile=..\agent\assets\app.ico
UninstallDisplayIcon={app}\MirotechMeter.exe
UninstallDisplayName=MIROPRINT – קריאת מונים
WizardStyle=modern
CloseApplications=no
MinVersion=6.1sp1

[Languages]
Name: "he"; MessagesFile: "compiler:Languages\Hebrew.isl"

[Tasks]
Name: "pintray"; Description: "הצג את האייקון תמיד ליד השעון (מומלץ)"

[Dirs]
Name: "{commonappdata}\MirotechMeter"; Permissions: users-modify
Name: "{commonappdata}\MirotechMeter\commands"; Permissions: users-modify

[Files]
Source: "..\agent\bin\Release\net48\*.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\agent\bin\Release\net48\*.dll"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\agent\bin\Release\net48\*.config"; DestDir: "{app}"; Flags: ignoreversion skipifsourcedoesntexist

[Registry]
Root: HKLM; Subkey: "Software\MIROPRINT"; ValueType: dword; ValueName: "PinTray"; ValueData: 1; Tasks: pintray; Flags: uninsdeletekey
Root: HKLM; Subkey: "Software\MIROPRINT"; ValueType: dword; ValueName: "PinTray"; ValueData: 0; Tasks: not pintray; Flags: uninsdeletekey
Root: HKLM; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "MirotechMeter"; ValueData: """{app}\MirotechMeter.exe"""; Flags: uninsdeletevalue

[Run]
Filename: "{app}\MirotechMeter.exe"; Parameters: "--show"; Description: "פתח את MIROPRINT"; Flags: nowait postinstall runasoriginaluser skipifsilent

[UninstallRun]
Filename: "{sys}\sc.exe"; Parameters: "stop MirotechMeter"; Flags: runhidden; RunOnceId: "StopSvc"
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM MirotechMeter.exe"; Flags: runhidden; RunOnceId: "KillTray"
Filename: "{sys}\sc.exe"; Parameters: "delete MirotechMeter"; Flags: runhidden; RunOnceId: "DelSvc"

[UninstallDelete]
Type: filesandordirs; Name: "{commonappdata}\MirotechMeter\queue"
Type: filesandordirs; Name: "{commonappdata}\MirotechMeter\commands"

[Code]
var
  Token: string;
  TokenPage: TInputQueryWizardPage;

function IsValidToken(s: string): Boolean;
var i: Integer; c: Char;
begin
  Result := False;
  if Length(s) <> 25 then exit;
  if (s[1] <> 'C') and (s[1] <> 'O') then exit;
  for i := 2 to 25 do begin
    c := s[i];
    if not (((c >= 'a') and (c <= 'z')) or ((c >= '0') and (c <= '9'))) then exit;
  end;
  Result := True;
end;

function TokenFromFileName(): string;
var s: string; p: Integer;
begin
  Result := '';
  s := ExtractFileName(ExpandConstant('{srcexe}'));
  p := Pos('_Setup_', s);
  if p > 0 then begin
    s := Copy(s, p + 7, 25);
    if IsValidToken(s) then Result := s;
  end;
end;

function HasExistingConfig(): Boolean;
begin
  Result := FileExists(ExpandConstant('{commonappdata}\MirotechMeter\config.json'));
end;

procedure InitializeWizard();
begin
  Token := Trim(ExpandConstant('{param:TOKEN|}'));
  if not IsValidToken(Token) then Token := TokenFromFileName();
  TokenPage := CreateInputQueryPage(wpWelcome, 'קוד התקנה', 'לא זוהה קוד התקנה בשם הקובץ',
    'הזן את קוד ההתקנה שמופיע בדף ההורדה (25 תווים, מתחיל באות C או O):');
  TokenPage.Add('קוד:', False);
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (PageID = TokenPage.ID) and ((Token <> '') or HasExistingConfig());
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if CurPageID = TokenPage.ID then begin
    Token := Trim(TokenPage.Values[0]);
    if not IsValidToken(Token) then begin
      MsgBox('הקוד לא תקין. העתק אותו בדיוק כפי שמופיע בדף ההורדה.', mbError, MB_OK);
      Result := False;
    end;
  end;
end;

function Sc(params: string): Integer;
var rc: Integer;
begin
  Exec(ExpandConstant('{sys}\sc.exe'), params, '', SW_HIDE, ewWaitUntilTerminated, rc);
  Result := rc;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var rc: Integer; exe: string;
begin
  if CurStep = ssInstall then begin
    // upgrade: stop the running service and tray before replacing files
    Sc('stop MirotechMeter');
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM MirotechMeter.exe', '', SW_HIDE, ewWaitUntilTerminated, rc);
    Sleep(1500);
  end;
  if CurStep = ssPostInstall then begin
    exe := ExpandConstant('{app}\MirotechMeter.exe');
    if Token <> '' then
      Exec(exe, '--configure ' + Token + ' {#ServerUrl}', '', SW_HIDE, ewWaitUntilTerminated, rc);
    if Sc('create MirotechMeter binPath= "\"' + exe + '\" --service" start= auto DisplayName= "MIROPRINT"') <> 0 then
      Sc('config MirotechMeter binPath= "\"' + exe + '\" --service" start= auto');
    Sc('description MirotechMeter "MIROPRINT - printer meter reading (SNMP)"');
    Sc('failure MirotechMeter reset= 86400 actions= restart/60000/restart/60000/restart/60000');
    Sc('start MirotechMeter');
  end;
end;
