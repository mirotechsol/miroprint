; OmniPrint by mirotech – installer (Inno Setup 6)
; Build:  ISCC.exe /DServerUrl=https://printers.example.workers.dev setup.iss
; The per-customer licence code is read from the downloaded file name:
;   OmniPrint_Setup_<CODE>.exe     (the cloud adds the code when serving the download)
; or from the command line:  OmniPrint_Setup.exe /TOKEN=<CODE> /VERYSILENT
; Upgrades (also the agent's own auto-update) run it with /VERYSILENT: the existing licence is kept.

#ifndef ServerUrl
  #define ServerUrl "https://printers.example.workers.dev"
#endif
#ifndef AppVer
  #define AppVer "1.0.0"
#endif

[Setup]
AppId={{8F3C2A51-6B7D-4E0A-9C1E-2D5F7A9B3C11}
AppName=OmniPrint
AppVersion={#AppVer}
AppVerName=OmniPrint {#AppVer}
AppPublisher=mirotech
AppPublisherURL=https://mirotech.tech
DefaultDirName={autopf}\OmniPrint
UsePreviousAppDir=no
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
DisableWelcomePage=yes
PrivilegesRequired=admin
OutputDir=Output
OutputBaseFilename=OmniPrint_Setup
Compression=lzma2/max
SolidCompression=yes
SetupIconFile=..\agent\assets\app.ico
UninstallDisplayIcon={app}\OmniPrint.exe
UninstallDisplayName=OmniPrint – קריאת מונים
WizardStyle=modern
CloseApplications=no
MinVersion=6.1sp1

[Languages]
Name: "he"; MessagesFile: "compiler:Languages\Hebrew.isl"

[Tasks]
Name: "pintray"; Description: "הצג את האייקון תמיד ליד השעון (מומלץ)"
Name: "usbstation"; Description: "תחנת USB בלבד – מחשב שמחוברת אליו מדפסת בכבל USB, ומעביר את המונים לתוכנה הראשית ברשת"; Flags: unchecked

[Dirs]
Name: "{commonappdata}\MirotechMeter"; Permissions: users-modify
Name: "{commonappdata}\MirotechMeter\commands"; Permissions: users-modify

[Files]
Source: "..\agent\bin\Release\net48\*.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\agent\bin\Release\net48\*.dll"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\agent\bin\Release\net48\*.config"; DestDir: "{app}"; Flags: ignoreversion skipifsourcedoesntexist

[Registry]
Root: HKLM; Subkey: "Software\OmniPrint"; ValueType: dword; ValueName: "PinTray"; ValueData: 1; Tasks: pintray; Flags: uninsdeletekey
Root: HKLM; Subkey: "Software\OmniPrint"; ValueType: dword; ValueName: "PinTray"; ValueData: 0; Tasks: not pintray; Flags: uninsdeletekey
Root: HKLM; Subkey: "Software\MIROPRINT"; Flags: deletekey
Root: HKLM; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueName: "MirotechMeter"; Flags: deletevalue
Root: HKLM; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "OmniPrint"; ValueData: """{app}\OmniPrint.exe"""; Flags: uninsdeletevalue

[Run]
Filename: "{app}\OmniPrint.exe"; Parameters: "--show"; Description: "פתח את OmniPrint"; Flags: nowait postinstall runasoriginaluser skipifsilent

[UninstallRun]
Filename: "{sys}\sc.exe"; Parameters: "stop OmniPrint"; Flags: runhidden; RunOnceId: "StopSvc"
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM OmniPrint.exe"; Flags: runhidden; RunOnceId: "KillTray"
Filename: "{sys}\sc.exe"; Parameters: "delete OmniPrint"; Flags: runhidden; RunOnceId: "DelSvc"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""OmniPrint LAN"""; Flags: runhidden; RunOnceId: "DelFw"

[InstallDelete]
; files of the previous name (MIROPRINT / MirotechMeter)
Type: files; Name: "{app}\MirotechMeter.exe"
Type: files; Name: "{app}\MirotechMeter.exe.config"
Type: filesandordirs; Name: "{autopf}\MIROPRINT"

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
    Sc('stop OmniPrint');
    Sc('stop MirotechMeter');           // versions up to 1.1 (MIROPRINT)
    Sleep(1500);
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM MirotechMeter.exe', '', SW_HIDE, ewWaitUntilTerminated, rc);
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM OmniPrint.exe', '', SW_HIDE, ewWaitUntilTerminated, rc);
    Sc('delete MirotechMeter');
    Sleep(1000);
  end;
  if CurStep = ssPostInstall then begin
    exe := ExpandConstant('{app}\OmniPrint.exe');
    if Token <> '' then
      Exec(exe, '--configure ' + Token + ' {#ServerUrl}', '', SW_HIDE, ewWaitUntilTerminated, rc);
    if WizardIsTaskSelected('usbstation') then
      Exec(exe, '--set-role usb', '', SW_HIDE, ewWaitUntilTerminated, rc);
    // LAN link between USB stations and the main PC – local subnet only
    Exec(ExpandConstant('{sys}\netsh.exe'), 'advfirewall firewall delete rule name="OmniPrint LAN"', '', SW_HIDE, ewWaitUntilTerminated, rc);
    Exec(ExpandConstant('{sys}\netsh.exe'), 'advfirewall firewall add rule name="OmniPrint LAN" dir=in action=allow program="' + exe + '" enable=yes profile=any remoteip=localsubnet', '', SW_HIDE, ewWaitUntilTerminated, rc);
    if Sc('create OmniPrint binPath= "\"' + exe + '\" --service" start= auto DisplayName= "OmniPrint"') <> 0 then
      Sc('config OmniPrint binPath= "\"' + exe + '\" --service" start= auto DisplayName= "OmniPrint"');
    Sc('description OmniPrint "OmniPrint - printer meter reading (SNMP)"');
    Sc('failure OmniPrint reset= 86400 actions= restart/60000/restart/60000/restart/60000');
    Sc('start OmniPrint');
  end;
end;
