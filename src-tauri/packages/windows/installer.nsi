Unicode true
AllowSkipFiles off
ManifestDPIAware true
; Add in `dpiAwareness` `PerMonitorV2` to manifest for Windows 10 1607+ (note this should not affect lower versions since they should be able to ignore this and pick up `dpiAware` `true` set by `ManifestDPIAware true`)
; Currently undocumented on NSIS's website but is in the Docs folder of source tree, see
; https://github.com/kichik/nsis/blob/5fc0b87b819a9eec006df4967d08e522ddd651c9/Docs/src/attributes.but#L286-L300
; https://github.com/tauri-apps/tauri/pull/10106
ManifestDPIAwareness PerMonitorV2

!if "{{compression}}" == "none"
  SetCompress off
!else
  ; Set the compression algorithm. We default to LZMA.
  SetCompressor /SOLID "{{compression}}"
!endif

!include MUI2.nsh
!include FileFunc.nsh
!include x64.nsh
!include WordFunc.nsh
!include "utils.nsh"
!include "FileAssociation.nsh"
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "WinVer.nsh"
!include "LogicLib.nsh"
!include "StrFunc.nsh"
${StrCase}
${StrLoc}

!addplugindir "$%AppData%\Local\NSIS\"

{{#if installer_hooks}}
!include "{{installer_hooks}}"
{{/if}}

!define WEBVIEW2APPGUID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!define MANUFACTURER "{{manufacturer}}"
!define PRODUCTNAME "{{product_name}}"
!if "${PRODUCTNAME}" == "Abysse Alpha"
  !define ABYSSE_SERVICE_NAME "abysse_service_alpha"
!else
  !define ABYSSE_SERVICE_NAME "abysse_service"
!endif
!define VERSION "{{version}}"
!define VERSIONWITHBUILD "{{version_with_build}}"
!define SHORTDESCRIPTION "{{short_description}}"
!define HOMEPAGE "{{homepage}}"
!define INSTALLMODE "{{install_mode}}"
!define LICENSE "{{license}}"
!define INSTALLERICON "{{installer_icon}}"
!define SIDEBARIMAGE "{{sidebar_image}}"
!define HEADERIMAGE "{{header_image}}"
!define MAINBINARYNAME "{{main_binary_name}}"
!define MAINBINARYSRCPATH "{{main_binary_path}}"
!define BUNDLEID "{{bundle_id}}"
!define COPYRIGHT "{{copyright}}"
!define OUTFILE "{{out_file}}"
!define ARCH "{{arch}}"
!define ADDITIONALPLUGINSPATH "{{additional_plugins_path}}"
!define DISPLAYLANGUAGESELECTOR "{{display_language_selector}}"
!define INSTALLWEBVIEW2MODE "{{install_webview2_mode}}"
!define WEBVIEW2INSTALLERARGS "{{webview2_installer_args}}"
!define WEBVIEW2BOOTSTRAPPERPATH "{{webview2_bootstrapper_path}}"
!define WEBVIEW2INSTALLERPATH "{{webview2_installer_path}}"
!define MINIMUMWEBVIEW2VERSION "{{minimum_webview2_version}}"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}"
!define UNINSTALL_MENU_LINK "$SMPROGRAMS\Uninstall ${PRODUCTNAME}.lnk"
!define MANUKEY "Software\${MANUFACTURER}"
!define MANUPRODUCTKEY "${MANUKEY}\${PRODUCTNAME}"
!define UNINSTALLERSIGNCOMMAND "{{uninstaller_sign_cmd}}"
!define ESTIMATEDSIZE "{{estimated_size}}"
!define STARTMENUFOLDER "{{start_menu_folder}}"

Var PassiveMode
Var UpdateMode
; 1 once the installation began to change: a stopped update of the app has then left nothing to start again.
Var FilesChanging
Var AppStarted
Var KeepAutostartMode
Var NoShortcutMode
Var RegisteredInstallDir
Var DefaultInstallDir
Var FormerInstallDir
Var InstalledVersionOrder
Var PendingVersionOrder
Var UninstallMode
Var RemovalFlags
Var RegistryReadMask
Var OldMainBinaryName
Var MaintenanceDir
Var PersonalGrant
Var PersonalCleanupStatus
Var PersonalCleanupNote

; prebuild selects service features before Tauri maps the three resources into
; this package. Refuse mismatched channel metadata or missing resource inputs.
!if "${PRODUCTNAME}" == "Abysse Alpha"
  !if "${ABYSSE_SERVICE_CHANNEL}|${BUNDLEID}|${MAINBINARYNAME}" != "alpha|local.abysse.desktop.alpha|abysse-alpha"
    !error "Alpha requires the Alpha service payload"
  !endif
!else if "${PRODUCTNAME}" == "Abysse"
  !if "${ABYSSE_SERVICE_CHANNEL}|${BUNDLEID}|${MAINBINARYNAME}" != "stable|local.abysse.desktop|abysse"
    !error "Stable requires the Stable service payload"
  !endif
!else
  !error "Unknown Abysse Windows product"
!endif
!if "${INSTALLMODE}" != "perMachine"
  !error "Abysse Windows maintenance requires per-machine installation"
!endif
{{#each resources}}
  !if "{{this.[1]}}" == "resources\abysse-service-install.exe"
    !define SERVICE_INSTALL_SOURCE "{{no-escape @key}}"
  !else if "{{this.[1]}}" == "resources\abysse-service-uninstall.exe"
    !define SERVICE_UNINSTALL_SOURCE "{{no-escape @key}}"
  !else if "{{this.[1]}}" == "resources\abysse-service.exe"
    !define SERVICE_BINARY_SOURCE "{{no-escape @key}}"
  !endif
{{/each}}
!ifndef SERVICE_INSTALL_SOURCE | SERVICE_UNINSTALL_SOURCE | SERVICE_BINARY_SOURCE
  !error "Incomplete Abysse service payload"
!endif
!ifndef MIHOMO_SHA256 | MIHOMO_ALPHA_SHA256
  !error "Both bundled cores require their build-time SHA-256"
!endif

!macro FailMaintenance Message
  DetailPrint "${Message}"
  !ifndef __UNINSTALL__
    ; The app updated itself, and nobody knows of an installer to run again.
    ${If} $UpdateMode == 1
    ${AndIf} $FilesChanging == 1
      !insertmacro UiReportFailure "$(updateUnfinished) ${Message}"
    ${Else}
      !insertmacro UiReportFailure "${Message}"
    ${EndIf}
  !else
    !insertmacro UiReportFailure "${Message}"
  !endif
  ${IfNot} ${Silent}
  ${AndIf} $PassiveMode != 1
  ${AndIf} $UiReported != 1
    MessageBox MB_OK|MB_ICONSTOP "${Message}" /SD IDOK
  ${EndIf}
  !ifndef __UNINSTALL__
    Push "${Message}"
    Call LogSilentFailure
    Call RestartStoppedUpdate
  !endif
  SetErrorLevel 2
  Quit
!macroend

!macro RequireMaintenanceAdmin
  UserInfo::GetAccountType
  Pop $0
  ${If} $0 != "Admin"
    !insertmacro FailMaintenance "Administrator privileges are required for ${PRODUCTNAME} maintenance."
  ${EndIf}
!macroend

!macro CreateMaintenanceDirectory
  ; The application can be installed to a user-selected location. Execute
  ; only fresh package bytes from a new directory under protected Program Files.
  System::Call 'ole32::CoCreateGuid(g .r0) i.r1'
  ${If} $1 != 0
    !insertmacro FailMaintenance "Could not allocate a private ${PRODUCTNAME} maintenance directory ($1)."
  ${EndIf}
  !if "${ARCH}" == "x64"
    StrCpy $MaintenanceDir "$PROGRAMFILES64\Abysse-maintenance-$0"
  !else if "${ARCH}" == "arm64"
    StrCpy $MaintenanceDir "$PROGRAMFILES64\Abysse-maintenance-$0"
  !else
    StrCpy $MaintenanceDir "$PROGRAMFILES\Abysse-maintenance-$0"
  !endif
  ; Apply the descriptor atomically. Inheritable ACEs on a nonstandard
  ; Program Files volume must not grant anyone write access to the helpers.
  System::Call 'advapi32::ConvertStringSecurityDescriptorToSecurityDescriptorW(w "O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)S:(ML;OICI;NW;;;HI)", i 1, *p .r2, p 0) i.r1 ?e'
  Pop $0
  ${If} $1 = 0
    !insertmacro FailMaintenance "Could not secure the ${PRODUCTNAME} maintenance directory ($0)."
  ${EndIf}
  System::Call '*(&l4, p r2, i 0) p.r3'
  ${If} $3 P= 0
    System::Call 'kernel32::LocalFree(p r2)'
    !insertmacro FailMaintenance "Could not allocate security attributes for ${PRODUCTNAME}."
  ${EndIf}
  System::Call 'kernel32::CreateDirectoryW(w "$MaintenanceDir", p r3) i.r1 ?e'
  Pop $0
  System::Free $3
  System::Call 'kernel32::LocalFree(p r2)'
  ${If} $1 = 0
    !insertmacro FailMaintenance "Could not create a private ${PRODUCTNAME} maintenance directory ($0)."
  ${EndIf}
!macroend

!macro RemoveMaintenanceDirectory
  SetOutPath "$SYSDIR"
  RMDir "$MaintenanceDir"
!macroend

; The setup window (src-tauri/packages/windows/setup-ui) only draws. It answers these messages from a hidden
; window whose class name holds this process's number. SETUP_UI_EXE comes from core-hashes.nsh; without it, and
; whenever the window cannot start, the existing pages run. Once the user has chosen, the run goes on as a silent
; one, the path /S takes as well, and tells the window what happens.
Var UiLink
Var UiReported
Var UiNoDesktop
!ifdef SETUP_UI_EXE
Var UiWnd
Var UiProcess
Var UiReply
Var UiDir
Var UiDesktop
Var UiMode
!endif
!define UI_QUERY 0x8001
!define UI_BEGIN 0x8003
!define UI_STAGE 0x8004
!define UI_PROGRESS 0x8005
!define UI_DONE 0x8006
!define UI_FAILED 0x8007
!define UI_EXIT 0x8008
; Exact values, so that an answer that never came cannot pass for one.
!define UI_REPLY_CONTINUE 22065
!define UI_REPLY_ABORT 22066
!define UI_REPLY_STATE 22272
!define UI_STATE_IDLE 1
!define UI_STATE_SUBMIT 2
!define UI_STATE_CLOSED 3
!define UI_STATE_OPEN 4
!define UI_STATE_FINISHED 5
!define UI_STAGE_PRESENT 1
!define UI_STAGE_COMPONENTS 2
!define UI_STAGE_INSTALLED 3
!define UI_STAGE_FILES 4
!define UI_STAGE_SERVICE 5
!define UI_STAGE_CANCELLING 6
!ifdef SETUP_UI_EXE

!macro UiInitVars
  StrCpy $UiWnd 0
  StrCpy $UiMode 0
  StrCpy $UiLink 0
  StrCpy $UiReported 0
  StrCpy $UiDesktop 0
  StrCpy $UiNoDesktop 0
!macroend

!macro UiStage STAGE
  ${If} $UiWnd != 0
    SendMessage $UiWnd ${UI_STAGE} ${STAGE} 0 $UiReply /TIMEOUT=2000
  ${EndIf}
!macroend

!macro UiStep POSITION
  ${If} $UiWnd != 0
    SendMessage $UiWnd ${UI_PROGRESS} ${POSITION} 0 $UiReply /TIMEOUT=500
  ${EndIf}
!macroend

; The window's answer to the last message. Only before the first change to the installation can it stop setup.
!macro UiCheckStop
  ${If} $UiWnd != 0
  ${AndIf} $UiReply == ${UI_REPLY_ABORT}
    Call UiCancelled
  ${EndIf}
!macroend

; Functions of the uninstaller carry the un. prefix, and a macro cannot name which kind it is expanded in.
!macro UiReportFailure Message
  Push "${Message}"
  !ifdef __UNINSTALL__
    Call un.UiFailed
  !else
    Call UiFailed
  !endif
!macroend

!macro UiFunctions UN
  ; Starts the window with the arguments in $R0. $UiWnd stays 0 when it does not come up.
  Function ${UN}UiStart
    StrCpy $UiWnd 0
    ; Without administrator rights the existing pages fail as they always did.
    UserInfo::GetAccountType
    Pop $0
    ${If} $0 != "Admin"
      Return
    ${EndIf}
    !insertmacro CreateMaintenanceDirectory
    StrCpy $UiDir $MaintenanceDir
    ClearErrors
    File "/oname=$UiDir\abysse-setup-ui.exe" "${SETUP_UI_EXE}"
    ${If} ${Errors}
      Goto ui_start_cleanup
    ${EndIf}
    System::Call 'kernel32::GetCurrentProcessId()i.r1'
    System::Call 'user32::AllowSetForegroundWindow(i -1)i'
    StrCpy $2 '"$UiDir\abysse-setup-ui.exe" --token $1 --parent $1 --version ${VERSION} $R0'
    ; STARTUPINFOW and PROCESS_INFORMATION of this 32-bit process.
    System::Call '*(i 68, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0)p.r3'
    System::Call '*(p 0, p 0, i 0, i 0)p.r4'
    System::Call 'kernel32::CreateProcessW(p 0, w r2, p 0, p 0, i 0, i 0, p 0, w "$UiDir", p r3, p r4)i.r5'
    ${If} $5 != 0
      System::Call '*$4(p .r6, p .r7)'
      System::Call 'kernel32::CloseHandle(p r7)i'
      StrCpy $UiProcess $6
      StrCpy $8 0
      ${Do}
        FindWindow $UiWnd "AbysseSetupUI.$1"
        ${If} $UiWnd != 0
          ; Another program could have made a window of this class: only the window of the program
          ; started above is talked to.
          System::Call 'user32::GetWindowThreadProcessId(p $UiWnd, *i .r9)i'
          System::Call 'kernel32::GetProcessId(p $UiProcess)i.r7'
          ${If} $7 != 0
          ${AndIf} $9 == $7
            ${ExitDo}
          ${EndIf}
          StrCpy $UiWnd 0
        ${EndIf}
        ; An antivirus may take seconds to look at a new program, not longer: then, or if the program has
        ; ended without a window, the pages take over.
        System::Call 'kernel32::WaitForSingleObject(p $UiProcess, i 50)i.r9'
        IntOp $8 $8 + 1
        ${If} $9 == 0
        ${OrIf} $8 > 400
          System::Call 'kernel32::TerminateProcess(p $UiProcess, i 1)i'
          System::Call 'kernel32::CloseHandle(p $UiProcess)i'
          StrCpy $UiWnd 0
          ${ExitDo}
        ${EndIf}
      ${Loop}
    ${EndIf}
    System::Free $3
    System::Free $4
    ${If} $UiWnd == 0
      ui_start_cleanup:
      Delete "$UiDir\abysse-setup-ui.exe"
      SetOutPath "$SYSDIR"
      RMDir "$UiDir"
    ${EndIf}
  FunctionEnd

  ; $0 = what the user of the window has decided, or 0 once the window is gone.
  Function ${UN}UiRead
    SendMessage $UiWnd ${UI_QUERY} 0 0 $0 /TIMEOUT=2000
    IntOp $1 $0 & 0xFF00
    ${If} $1 == ${UI_REPLY_STATE}
      IntOp $UiDesktop $0 & 0x10
      IntOp $0 $0 & 0x0F
      Return
    ${EndIf}
    Call ${UN}UiCheckAlive
    StrCpy $0 ${UI_STATE_IDLE}
    ${If} $UiWnd == 0
      StrCpy $0 0
    ${EndIf}
  FunctionEnd

  ; An answer that did not come in time says nothing: only a process that has ended means there is no window.
  Function ${UN}UiCheckAlive
    System::Call 'kernel32::WaitForSingleObject(p $UiProcess, i 0)i.r1'
    ${If} $1 == 0
      StrCpy $UiWnd 0
    ${EndIf}
  FunctionEnd

  ; Lets the window go. The folder holding it can be removed only after that.
  Function ${UN}UiExit
    ${If} $UiWnd != 0
      SendMessage $UiWnd ${UI_EXIT} 0 0 $0 /TIMEOUT=2000
      System::Call 'kernel32::WaitForSingleObject(p $UiProcess, i 3000)i.r0'
      ${If} $0 != 0
        System::Call 'kernel32::TerminateProcess(p $UiProcess, i 1)i'
        System::Call 'kernel32::WaitForSingleObject(p $UiProcess, i 1000)i'
      ${EndIf}
      System::Call 'kernel32::CloseHandle(p $UiProcess)i'
      StrCpy $UiWnd 0
      Delete "$UiDir\abysse-setup-ui.exe"
      SetOutPath "$SYSDIR"
      RMDir "$UiDir"
    ${EndIf}
  FunctionEnd

  ; Keeps the last screen until the user leaves it. $0 = what they chose.
  Function ${UN}UiWaitForUser
    ${DoWhile} $UiWnd != 0
      Call ${UN}UiRead
      ${If} $0 == ${UI_STATE_OPEN}
      ${OrIf} $0 == ${UI_STATE_FINISHED}
      ${OrIf} $0 == ${UI_STATE_CLOSED}
        ${ExitDo}
      ${EndIf}
      Sleep 40
    ${Loop}
  FunctionEnd

  ; Says what went wrong (the text is on the stack) in the window, which stays until it is closed. Without a
  ; window nothing happens here and the caller reports as ever.
  Function ${UN}UiFailed
    Exch $0
    ${If} $UiWnd != 0
      SendMessage $UiWnd ${WM_SETTEXT} 0 "STR:$0"
      SendMessage $UiWnd ${UI_FAILED} $UiLink 0 $UiReply /TIMEOUT=2000
      ${If} $UiReply == ${UI_REPLY_CONTINUE}
        Call ${UN}UiWaitForUser
        Call ${UN}UiExit
        StrCpy $UiReported 1
      ${Else}
        StrCpy $UiWnd 0
      ${EndIf}
    ${EndIf}
    Pop $0
  FunctionEnd
!macroend
!insertmacro UiFunctions ""
!insertmacro UiFunctions "un."
!else
!macro UiInitVars
  StrCpy $UiLink 0
  StrCpy $UiReported 0
  StrCpy $UiNoDesktop 0
!macroend
!macro UiStage STAGE
!macroend
!macro UiStep POSITION
!macroend
!macro UiCheckStop
!macroend
!macro UiReportFailure Message
!macroend
!endif

; A silent run has no window to say why it stopped, only exit code 2: the reason goes to a log
; beside the setup program. Whoever can write there can already replace that program.
Function LogSilentFailure
  Exch $0
  ${If} ${Silent}
  ${AndIf} $UiReported != 1
    ClearErrors
    FileOpen $1 "$EXEDIR\${PRODUCTNAME} setup.log" a
    ${IfNot} ${Errors}
      FileSeek $1 0 END
      ${GetTime} "" "L" $2 $3 $4 $5 $6 $7 $8
      FileWriteUTF16LE /BOM $1 "$4-$3-$2 $6:$7:$8 ${PRODUCTNAME} ${VERSION}: $0$\r$\n"
      FileClose $1
    ${EndIf}
  ${EndIf}
  Pop $0
FunctionEnd

; Protect the installed uninstaller and every actual payload path. Never run a
; verifier from an installation directory whose ACLs have not yet been checked.
!macro VerifyPackagePaths Mode
  !insertmacro CreateMaintenanceDirectory
  SetOutPath "$MaintenanceDir"
  ClearErrors
  File "/oname=verify.exe" "${SERVICE_INSTALL_SOURCE}"
  FileOpen $R8 "$MaintenanceDir\targets.txt" w
  FileWriteUTF16LE $R8 "F|${MAINBINARYNAME}.exe$\r$\nF|uninstall.exe$\r$\n"
  FileWriteUTF16LE $R8 "F|abysse-mihomo.old$\r$\nF|abysse-mihomo-alpha.old$\r$\n"
  FileWriteUTF16LE $R8 "F|uninstall.pending$\r$\n"
  {{#each resources_dirs}}
    FileWriteUTF16LE $R8 "D|{{this}}$\r$\n"
  {{/each}}
  {{#each resources}}
    FileWriteUTF16LE $R8 "F|{{this.[1]}}$\r$\n"
  {{/each}}
  {{#each binaries}}
    FileWriteUTF16LE $R8 "F|{{this}}$\r$\n"
  {{/each}}
  FileClose $R8
  StrCpy $R9 "inventory error"
  StrCpy $R8 ""
  ${Unless} ${Errors}
    !if "${Mode}" == "install"
      nsExec::ExecToStack '"$MaintenanceDir\verify.exe" --verify-package-paths "$INSTDIR" "$MaintenanceDir\targets.txt"'
    !else
      nsExec::ExecToStack '"$MaintenanceDir\verify.exe" --verify-removal-paths "$INSTDIR" "$MaintenanceDir\targets.txt"'
    !endif
    Pop $R9
    Pop $R8
  ${EndUnless}
  Delete "$MaintenanceDir\targets.txt"
  Delete "$MaintenanceDir\verify.exe"
  !insertmacro RemoveMaintenanceDirectory
  ${If} $R9 != "0"
    ; The verifier's own line names the path and the entry it refused.
    !insertmacro FailMaintenance "$(pathsUnverified)$\r$\n$\r$\n$R8 ($R9)"
  ${EndIf}
!macroend

Name "${PRODUCTNAME}"
BrandingText "${COPYRIGHT}"
OutFile "${OUTFILE}"

; We don't actually use this value as default install path,
; it's just for nsis to append the product name folder in the directory selector
; https://nsis.sourceforge.io/Reference/InstallDir
!define PLACEHOLDER_INSTALL_DIR "placeholder\${PRODUCTNAME}"
InstallDir "${PLACEHOLDER_INSTALL_DIR}"

VIProductVersion "${VERSIONWITHBUILD}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${SHORTDESCRIPTION}"
VIAddVersionKey "LegalCopyright" "${COPYRIGHT}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

# additional plugins
!if "${ADDITIONALPLUGINSPATH}" != ""
  !addplugindir "${ADDITIONALPLUGINSPATH}"
!endif

; Uninstaller signing command
!if "${UNINSTALLERSIGNCOMMAND}" != ""
  !uninstfinalize '${UNINSTALLERSIGNCOMMAND}'
!endif

; Handle install mode, `perUser`, `perMachine` or `both`
!if "${INSTALLMODE}" == "perMachine"
  RequestExecutionLevel admin
!endif

!if "${INSTALLMODE}" == "currentUser"
  RequestExecutionLevel user
!endif

!if "${INSTALLMODE}" == "both"
  !define MULTIUSER_MUI
  !define MULTIUSER_INSTALLMODE_INSTDIR "${PRODUCTNAME}"
  !define MULTIUSER_INSTALLMODE_COMMANDLINE
  !if "${ARCH}" == "x64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !else if "${ARCH}" == "arm64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !endif
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_KEY "${UNINSTKEY}"
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_VALUENAME "CurrentUser"
  !define MULTIUSER_INSTALLMODEPAGE_SHOWUSERNAME
  !define MULTIUSER_EXECUTIONLEVEL Highest
  !include MultiUser.nsh
!endif

; Installer and uninstaller icons
!if "${INSTALLERICON}" != ""
  !define MUI_ICON "${INSTALLERICON}"
  !define MUI_UNICON "${INSTALLERICON}"
!endif

; Installer sidebar image
!if "${SIDEBARIMAGE}" != ""
  !define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDEBARIMAGE}"
!endif

; Installer header image
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
  !define MUI_HEADERIMAGE_BITMAP  "${HEADERIMAGE}"
!endif

; Define registry key to store installer language
; Persist the chosen language only when Section Install actually registers the
; machine product. The language picker precedes the maintenance action page.

; Installer pages, must be ordered as they appear
; 1. Welcome Page
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_WELCOME

; 2. License Page (if defined)
!if "${LICENSE}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MUI_PAGE_LICENSE "${LICENSE}"
!endif

; 3. Install mode (if it is set to `both`)
!if "${INSTALLMODE}" == "both"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MULTIUSER_PAGE_INSTALLMODE
!endif

; The registered path may be stored quoted by NSIS. Reject relative, malformed,
; remote and root paths before using an installer-controlled directory.
!macro NormalizeAbyssePath path
  StrCpy $9 ${path} 1
  ${If} $9 == '$\"'
    StrCpy $9 ${path} 1 -1
    ${If} $9 != '$\"'
      !insertmacro FailMaintenance "Invalid quoted installation directory."
    ${EndIf}
    StrCpy ${path} ${path} -1 1
  ${EndIf}
  StrCpy $9 ${path} 2 1
  ${If} $9 != ":\"
    !insertmacro FailMaintenance "Installation requires an absolute local drive directory."
  ${EndIf}
  ; Win32 can discard a dot or space at the end of a path segment. Refuse
  ; ambiguous input before Win32 and NSIS normalize it differently.
  StrCpy $7 3
  StrCpy $8 ""
  ${Do}
    StrCpy $6 ${path} 1 $7
    ${If} $6 == ""
    ${OrIf} $6 == "\"
      ${If} $8 == "."
      ${OrIf} $8 == " "
        !insertmacro FailMaintenance "Ambiguous trailing dot or space in installation directory."
      ${EndIf}
    ${ElseIf} $6 == "/"
    ${OrIf} $6 == ":"
    ${OrIf} $6 == "*"
    ${OrIf} $6 == "?"
    ${OrIf} $6 == '$\"'
    ${OrIf} $6 == "|"
    ${OrIf} $6 == "<"
    ${OrIf} $6 == ">"
      !insertmacro FailMaintenance "Invalid character in installation directory."
    ${EndIf}
    ${IfThen} $6 == "" ${|} ${ExitDo} ${|}
    StrCpy $8 $6
    IntOp $7 $7 + 1
  ${Loop}
  ; NSIS's own GetFullPathName fails for a directory that does not exist yet: a first installation,
  ; or the other channel's default location on a machine without that channel.
  System::Call 'kernel32::GetFullPathNameW(w "${path}", i ${NSIS_MAX_STRLEN}, w .r9, p 0) i.r8'
  ${If} $8 == 0
  ${OrIf} $8 >= ${NSIS_MAX_STRLEN}
  ${OrIf} $9 == ""
    !insertmacro FailMaintenance "Unable to resolve the installation directory."
  ${EndIf}
  StrCpy ${path} $9
  StrLen $9 ${path}
  ${If} $9 <= 3
    !insertmacro FailMaintenance "A drive root cannot be used as the installation directory."
  ${EndIf}
  StrCpy $9 ${path} 1 -1
  ${IfThen} $9 == "\" ${|} StrCpy ${path} ${path} -1 ${|}
  ; Expand the existing prefix even when the requested final directory does
  ; not exist yet (e.g. PROGRA~1\<other channel>\<new subdirectory>).
  StrCpy $R8 ${path}
  StrCpy $R9 ""
  ${Do}
    System::Call 'kernel32::GetLongPathNameW(w R8, w .r6, i ${NSIS_MAX_STRLEN}) i.r7 ?e'
    Pop $8
    ${If} $7 >= ${NSIS_MAX_STRLEN}
      !insertmacro FailMaintenance "The installation directory is too long to verify."
    ${ElseIf} $7 != 0
      StrLen $8 $R9
      IntOp $8 $8 + $7
      ${If} $8 >= ${NSIS_MAX_STRLEN}
        !insertmacro FailMaintenance "The expanded installation directory is too long to verify."
      ${EndIf}
      StrCpy ${path} "$6$R9"
      ${ExitDo}
    ${ElseIf} $8 != 2
    ${AndIf} $8 != 3
      !insertmacro FailMaintenance "Cannot resolve the long form of the installation directory."
    ${EndIf}
    ${GetFileName} "$R8" $6
    StrCpy $R9 "\$6$R9"
    ${GetParent} "$R8" $R8
    StrLen $7 $R8
    ${If} $7 <= 2
      StrCpy ${path} "$R8$R9"
      ${ExitDo}
    ${EndIf}
  ${Loop}
!macroend

!if "${PRODUCTNAME}" == "Abysse Alpha"
  !define OTHER_PRODUCT "Abysse"
  !define OTHER_MAIN_EXE "abysse.exe"
!else
  !define OTHER_PRODUCT "Abysse Alpha"
  !define OTHER_MAIN_EXE "abysse-alpha.exe"
!endif
!define UNINSTALL_ROOT "Software\Microsoft\Windows\CurrentVersion\Uninstall"

; Query the same WOW64 view through RegOpenKeyEx and the NSIS instructions.
; Error 2/3 means missing. Access denied and other failures are not absence.
!macro SelectProductRegistryView
  !insertmacro SetContext
  !if "${ARCH}" == "x64"
    StrCpy $RegistryReadMask 0x109
  !else if "${ARCH}" == "arm64"
    StrCpy $RegistryReadMask 0x109
  !else
    StrCpy $RegistryReadMask 0x209
  !endif
!macroend

!macro SelectOtherRegistryView
  !if "${ARCH}" == "x64"
    SetRegView 32
    StrCpy $RegistryReadMask 0x209
  !else if "${ARCH}" == "arm64"
    SetRegView 32
    StrCpy $RegistryReadMask 0x209
  !else
    SetRegView 64
    StrCpy $RegistryReadMask 0x109
  !endif
!macroend

!macro ProbeRegisteredKey key
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000002, w "${key}", i 0, i $RegistryReadMask, *p .r6) i.r7'
  ${If} $7 == 0
    System::Call 'advapi32::RegCloseKey(p r6)'
  ${ElseIf} $7 != 2
  ${AndIf} $7 != 3
    !insertmacro FailMaintenance "Cannot read installation registration (Windows error $7)."
  ${EndIf}
!macroend

; A fresh install of either channel can target the same still-empty custom
; directory. Hold the handle for process lifetime and recheck under the lock.
!macro LockChannelMaintenance
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Global\Abysse.NSIS.Maintenance") p.r0 ?e'
  Pop $1
  ${If} $0 == 0
  ${OrIf} $1 == 183
    !insertmacro FailMaintenance "$(maintenanceBusy)"
  ${EndIf}
!macroend

; A single registry value records both fields, so power loss cannot pair
; a version from one attempt with a directory from another.
!macro SplitPendingInstall record version directory
  StrCpy $7 0
  ${Do}
    StrCpy $8 ${record} 1 $7
    ${If} $8 == ""
      !insertmacro FailMaintenance "Invalid pending installation record."
    ${EndIf}
    ${IfThen} $8 == "|" ${|} ${ExitDo} ${|}
    IntOp $7 $7 + 1
  ${Loop}
  StrCpy ${version} ${record} $7
  IntOp $7 $7 + 1
  StrCpy ${directory} ${record} "" $7
!macroend

; Refuse aliases via reparse points, including a junction above a nonexistent
; destination. Compare both directory boundaries so a parent cannot be removed.
!macro DefineChannelDirectoryChecks prefix
Function ${prefix}CheckPathAncestors
  ; $R0 is an already normalized absolute path. Preserve it for the caller.
  StrCpy $R1 $R0
  ancestors_loop:
    System::Call 'kernel32::GetFileAttributesW(w R1) i.r3 ?e'
    Pop $4
    ${If} $3 == -1
      ${If} $4 != 2
      ${AndIf} $4 != 3
        !insertmacro FailMaintenance "Unable to verify the installation directory or one of its parents."
      ${EndIf}
    ${Else}
      IntOp $3 $3 & 0x400 ; FILE_ATTRIBUTE_REPARSE_POINT
      ${If} $3 != 0
        !insertmacro FailMaintenance "Installation directories and their parents must not be reparse points."
      ${EndIf}
    ${EndIf}
    ${GetParent} "$R1" $R1
    StrLen $3 $R1
    IntCmp $3 2 ancestors_done ancestors_done ancestors_loop
  ancestors_done:
FunctionEnd

Function ${prefix}RejectOverlappingDirectory
  ; $R0 is a possible location of the other channel.
  ${If} $R0 == ""
    Return
  ${EndIf}
  !insertmacro NormalizeAbyssePath $R0
  Call ${prefix}CheckPathAncestors
  StrCpy $R2 "$INSTDIR\"
  StrCpy $R3 "$R0\"
  StrLen $3 $R2
  StrLen $4 $R3
  StrCpy $R4 $R3 $3
  StrCpy $R5 $R2 $4
  ${If} $R2 == $R4
  ${OrIf} $R3 == $R5
    !insertmacro FailMaintenance "The installation directory overlaps the other Abysse channel."
  ${EndIf}
FunctionEnd

Function ${prefix}CheckChannelDirectory
  !insertmacro SelectProductRegistryView
  !insertmacro ProbeRegisteredKey "${MANUPRODUCTKEY}"
  !insertmacro ProbeRegisteredKey "${UNINSTKEY}"
  !insertmacro NormalizeAbyssePath $INSTDIR
  StrCpy $R0 $INSTDIR
  Call ${prefix}CheckPathAncestors
  ${If} ${FileExists} "$INSTDIR\${OTHER_MAIN_EXE}"
    !insertmacro FailMaintenance "The installation directory contains the other Abysse channel."
  ${EndIf}
  StrCpy $R0 "$PROGRAMFILES\${OTHER_PRODUCT}"
  Call ${prefix}RejectOverlappingDirectory
  ${If} ${RunningX64}
    StrCpy $R0 "$PROGRAMFILES64\${OTHER_PRODUCT}"
    Call ${prefix}RejectOverlappingDirectory
  ${EndIf}
  Call ${prefix}CheckOtherRegisteredDirectory
  ${If} ${RunningX64}
    !insertmacro SelectOtherRegistryView
    Call ${prefix}CheckOtherRegisteredDirectory
    !insertmacro SelectProductRegistryView
  ${EndIf}
FunctionEnd

Function ${prefix}CheckOtherRegisteredDirectory
  !insertmacro ProbeRegisteredKey "${MANUKEY}\${OTHER_PRODUCT}"
  !insertmacro ProbeRegisteredKey "${UNINSTALL_ROOT}\${OTHER_PRODUCT}"
  ReadRegStr $R0 SHCTX "${MANUKEY}\${OTHER_PRODUCT}" ""
  Call ${prefix}RejectOverlappingDirectory
  ReadRegStr $R0 SHCTX "${UNINSTALL_ROOT}\${OTHER_PRODUCT}" "InstallLocation"
  Call ${prefix}RejectOverlappingDirectory
  ReadRegStr $0 SHCTX "${MANUKEY}\${OTHER_PRODUCT}" "PendingInstall"
  ${If} $0 != ""
    !insertmacro SplitPendingInstall $0 $1 $R0
    Call ${prefix}RejectOverlappingDirectory
  ${EndIf}
FunctionEnd
!macroend
!insertmacro DefineChannelDirectoryChecks ""
!insertmacro DefineChannelDirectoryChecks "un."

; Legacy MSI owners can have arbitrary custom uninstall actions. Do not
; launch their commands, migrate their files, or claim their registration.
Function CheckLegacyRegistration
  !insertmacro ProbeRegisteredKey "${UNINSTALL_ROOT}"
  StrCpy $0 0
  legacy_loop:
    EnumRegKey $1 HKLM "${UNINSTALL_ROOT}" $0
    StrCmp $1 "" legacy_done
    IntOp $0 $0 + 1
    ReadRegStr $2 HKLM "${UNINSTALL_ROOT}\$1" "DisplayName"
    StrCmp $2 "${PRODUCTNAME}" 0 legacy_loop
    ReadRegStr $2 HKLM "${UNINSTALL_ROOT}\$1" "Publisher"
    StrCmp $2 "${MANUFACTURER}" 0 legacy_loop
    ; A foreign registration for this exact product may be a renamed MSI.
    StrCmp $1 "${PRODUCTNAME}" 0 legacy_unsupported
    ReadRegDWORD $2 HKLM "${UNINSTALL_ROOT}\$1" "WindowsInstaller"
    StrCmp $2 "1" legacy_unsupported
    ReadRegStr $2 HKLM "${UNINSTALL_ROOT}\$1" "UninstallString"
    ${StrCase} $3 $2 "L"
    ${StrLoc} $2 $3 "msiexec" ">"
    StrCmp $2 "" legacy_loop
  legacy_unsupported:
    !insertmacro FailMaintenance "Legacy ${PRODUCTNAME} registration detected. Complete its documented manual migration before running this installer."
  legacy_done:
FunctionEnd

; The only directory setup installs into. The service runs files from it as SYSTEM, so it has to
; be one Windows protects by itself: a folder made in a drive root lets every user change it.
!macro SetDefaultInstallDir
  ${If} ${RunningX64}
    !if "${ARCH}" == "x64"
      StrCpy $DefaultInstallDir "$PROGRAMFILES64\${PRODUCTNAME}"
    !else if "${ARCH}" == "arm64"
      StrCpy $DefaultInstallDir "$PROGRAMFILES64\${PRODUCTNAME}"
    !else
      StrCpy $DefaultInstallDir "$PROGRAMFILES\${PRODUCTNAME}"
    !endif
  ${Else}
    StrCpy $DefaultInstallDir "$PROGRAMFILES\${PRODUCTNAME}"
  ${EndIf}
  ; Registered and requested directories are compared with it in this same form.
  !insertmacro NormalizeAbyssePath $DefaultInstallDir
!macroend

Function ReadInstalledTransition
  StrCpy $InstalledVersionOrder ""
  StrCpy $RegisteredInstallDir ""
  StrCpy $FormerInstallDir ""
  StrCpy $PendingVersionOrder ""
  !insertmacro SetDefaultInstallDir
  !insertmacro SelectProductRegistryView
  ${If} ${RunningX64}
    !insertmacro SelectOtherRegistryView
    Call CheckLegacyRegistration
    !insertmacro ProbeRegisteredKey "${UNINSTKEY}"
    ${If} $7 == 0
      !insertmacro FailMaintenance "An installation of another architecture is registered. Complete its explicit removal before switching architecture."
    ${EndIf}
    !insertmacro ProbeRegisteredKey "${MANUPRODUCTKEY}"
    ReadRegStr $0 SHCTX "${MANUPRODUCTKEY}" "PendingInstall"
    ${If} $0 != ""
      !insertmacro FailMaintenance "Finish the pending installation using its original architecture first."
    ${EndIf}
    !insertmacro SelectProductRegistryView
  ${EndIf}
  Call CheckLegacyRegistration
  !insertmacro ProbeRegisteredKey "${MANUPRODUCTKEY}"
  ReadRegStr $2 SHCTX "${MANUPRODUCTKEY}" "PendingInstall"
  ${If} $2 != ""
    !insertmacro SplitPendingInstall $2 $0 $RegisteredInstallDir
    !insertmacro NormalizeAbyssePath $RegisteredInstallDir
    Call CompareInstalledVersion
    StrCpy $PendingVersionOrder $InstalledVersionOrder
    ${If} $RegisteredInstallDir != $DefaultInstallDir
      StrCpy $FormerInstallDir $RegisteredInstallDir
      StrCpy $RegisteredInstallDir ""
    ${EndIf}
  ${EndIf}

  ; A remembered location by itself survives 'keep data' on a full uninstall.
  !insertmacro ProbeRegisteredKey "${UNINSTKEY}"
  ${If} $7 != 0
    Return
  ${EndIf}
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "DisplayName"
  ReadRegStr $1 SHCTX "${UNINSTKEY}" "Publisher"
  ${If} $0 != "${PRODUCTNAME}"
    ${If} $0 != ""
    ${OrIf} $PendingVersionOrder == ""
      !insertmacro FailMaintenance "Cannot verify the registered product name."
    ${EndIf}
  ${EndIf}
  ${If} $1 != "${MANUFACTURER}"
    ${If} $1 != ""
    ${OrIf} $PendingVersionOrder == ""
      !insertmacro FailMaintenance "Cannot verify the registered publisher."
    ${EndIf}
  ${EndIf}
  ReadRegStr $1 SHCTX "${UNINSTKEY}" "InstallLocation"
  ReadRegStr $0 SHCTX "${MANUPRODUCTKEY}" ""
  ${If} $1 == ""
    StrCpy $1 $0
  ${EndIf}
  ${If} $1 == ""
    StrCpy $1 $RegisteredInstallDir
  ${EndIf}
  ${If} $1 == ""
    StrCpy $1 $FormerInstallDir
  ${EndIf}
  !insertmacro NormalizeAbyssePath $1
  ${If} $1 != $DefaultInstallDir
    ; An older setup let the directory be chosen. That installation is replaced by one in the
    ; default directory, so its location binds nothing here: an interrupted replacement leaves
    ; the new directory pending and remembered while this one is still registered.
    StrCpy $FormerInstallDir $1
  ${Else}
    ${If} $RegisteredInstallDir != ""
    ${AndIf} $RegisteredInstallDir != $1
      !insertmacro FailMaintenance "The pending and registered installation directories disagree."
    ${EndIf}
    StrCpy $RegisteredInstallDir $1
    ${If} $0 != ""
      !insertmacro NormalizeAbyssePath $0
      ${If} $0 != $RegisteredInstallDir
        !insertmacro FailMaintenance "The registered installation directories disagree. Repair the registration before continuing."
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${If} $0 != ""
  ${OrIf} $PendingVersionOrder == ""
    Call CompareInstalledVersion
  ${EndIf}
  ${If} $PendingVersionOrder != ""
    StrCpy $InstalledVersionOrder $PendingVersionOrder
  ${EndIf}
FunctionEnd

Function CompareInstalledVersion
  ${If} $0 == ""
    !insertmacro FailMaintenance "Cannot verify the installed version of ${PRODUCTNAME}."
  ${EndIf}
  ; The Tauri plugin sorts a parse failure below every valid SemVer instead
  ; of returning an error. 0.0.0-0 is the smallest valid precedence.
  nsis_tauri_utils::SemverCompare $0 "0.0.0-0"
  Pop $1
  ${If} $1 != "0"
  ${AndIf} $1 != "1"
    !insertmacro FailMaintenance "Invalid installed version of ${PRODUCTNAME}."
  ${EndIf}
  nsis_tauri_utils::SemverCompare "${VERSION}" $0
  Pop $InstalledVersionOrder
  ${If} $InstalledVersionOrder == "-1"
    !insertmacro FailMaintenance "$(downgradeBlocked)"
  ${ElseIf} $InstalledVersionOrder != "0"
  ${AndIf} $InstalledVersionOrder != "1"
    !insertmacro FailMaintenance "Cannot compare the installed version of ${PRODUCTNAME}."
  ${EndIf}
FunctionEnd

Function CheckInstallDirectory
  Call CheckChannelDirectory
  ; Only /D= can name another directory: neither the pages nor the setup window offer a choice.
  ${If} $INSTDIR != $DefaultInstallDir
    !insertmacro FailMaintenance "$(installDirFixed)"
  ${EndIf}
  ${If} $RegisteredInstallDir != ""
  ${AndIf} $INSTDIR != $RegisteredInstallDir
    !insertmacro FailMaintenance "Maintenance must use the registered ${PRODUCTNAME} installation directory."
  ${EndIf}
  ${If} $RegisteredInstallDir == ""
    ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    ${OrIf} ${FileExists} "$INSTDIR\uninstall.exe"
      !insertmacro FailMaintenance "The directory contains an unregistered installation. Restore its registration or complete its explicit removal first."
    ${EndIf}
  ${EndIf}
FunctionEnd

; 4. An explicit maintenance choice is available only in the interactive
; same-version installer. Upgrade, repair and updater calls replace in place.
Var ReinstallPageCheck
Var UninstallRadio
Page custom PageReinstall PageLeaveReinstall
Function PageReinstall
  ${If} ${Silent}
  ${OrIf} $PassiveMode == 1
  ${OrIf} $UpdateMode == 1
  ${OrIf} $InstalledVersionOrder != "0"
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(chooseMaintenanceOption)"
  nsDialogs::Create 1018
  Pop $R4
  ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}
  ${NSD_CreateLabel} 0 0 100% 24u "$(alreadyInstalledLong)"
  Pop $R1
  ${NSD_CreateRadioButton} 30u 50u -30u 8u "$(addOrReinstall)"
  Pop $R2
  ${NSD_CreateRadioButton} 30u 70u -30u 8u "$(uninstallApp)"
  Pop $UninstallRadio
  SendMessage $R2 ${BM_SETCHECK} ${BST_CHECKED} 0
  ${NSD_SetFocus} $R2
  nsDialogs::Show
FunctionEnd
Function PageLeaveReinstall
  ${If} ${Silent}
  ${OrIf} $PassiveMode == 1
  ${OrIf} $UpdateMode == 1
  ${OrIf} $InstalledVersionOrder != "0"
    Return
  ${EndIf}
  ; Read the explicit checked second button, never infer removal from an
  ; uninitialized control in a skipped page.
  ${NSD_GetState} $UninstallRadio $ReinstallPageCheck
  ${If} $ReinstallPageCheck != ${BST_CHECKED}
    Return
  ${EndIf}
  Call RunPackagedUninstaller
FunctionEnd

; The stock uninstaller bootstrap transfers control and can return before
; cleanup finishes. Running the trusted new worker with _?= makes its exit
; status observable to both the maintenance page and setup /UNINSTALL.
Function RunPackagedUninstaller
  Call ReadInstalledTransition
  ${If} $InstalledVersionOrder != "0"
  ${OrIf} $RegisteredInstallDir == ""
    !insertmacro FailMaintenance "Full removal requires the setup package for the registered or pending version of ${PRODUCTNAME}."
  ${EndIf}
  ${If} $UninstallMode == 1
    StrCpy $INSTDIR $RegisteredInstallDir
  ${EndIf}
  Call CheckInstallDirectory
  !insertmacro CreateMaintenanceDirectory
  ClearErrors
  WriteUninstaller "$MaintenanceDir\uninstall.exe"
  ${If} ${Errors}
    Delete "$MaintenanceDir\uninstall.exe"
    !insertmacro RemoveMaintenanceDirectory
    !insertmacro FailMaintenance "Cannot extract the packaged uninstaller."
  ${EndIf}
  ClearErrors
  ExecWait '"$MaintenanceDir\uninstall.exe" /CHECKPACKAGEVERSION $RemovalFlags _?=$RegisteredInstallDir' $ReinstallPageCheck
  ${If} ${Errors}
    StrCpy $ReinstallPageCheck 2
  ${EndIf}
  Delete "$MaintenanceDir\uninstall.exe"
  !insertmacro RemoveMaintenanceDirectory
  ${IfNot} ${Silent}
  ${AndIf} $PassiveMode != 1
  ${AndIf} $ReinstallPageCheck != 0
  ${AndIf} $ReinstallPageCheck != 20
  ${AndIf} $ReinstallPageCheck != 21
    MessageBox MB_ICONSTOP|MB_OK "$(unableToUninstall)" /SD IDOK
  ${EndIf}
  SetErrorLevel $ReinstallPageCheck
  Quit
FunctionEnd

; Match whole, untruncated argv tokens. FileFunc's GetOptions is a prefix
; search and would also match /UNINSTALLxxxx or a substring of another arg.
Function ReadUninstallArguments
  System::Call 'kernel32::GetCommandLineW() p.r0'
  System::Call 'shell32::CommandLineToArgvW(p r0, *i .r1) p.r0'
  ${If} $0 == 0
    !insertmacro FailMaintenance "Unable to read the installer command line."
  ${EndIf}
  StrCpy $UninstallMode 0
  StrCpy $RemovalFlags ""
  StrCpy $8 0 ; unsupported argument, relevant only to explicit removal
  StrCpy $2 $0
  StrCpy $3 1
  ${DoWhile} $3 < $1
    System::Int64Op $2 + ${NSIS_PTR_SIZE}
    Pop $2
    System::Call '*$2(p .r4)'
    System::Call 'shlwapi::StrStrIW(p r4, w "/UNINSTALL") p.r5'
    ${If} $5 == $4
      StrCpy $UninstallMode 1
      System::Call 'kernel32::CompareStringOrdinal(p r4, i -1, w "/UNINSTALL", i -1, i 1) i.r5'
      ${IfThen} $5 != 2 ${|} StrCpy $8 1 ${|}
    ${Else}
      System::Call 'kernel32::CompareStringOrdinal(p r4, i -1, w "/S", i -1, i 1) i.r5'
      System::Call 'kernel32::CompareStringOrdinal(p r4, i -1, w "/P", i -1, i 1) i.r6'
      ${If} $5 == 2
        StrCpy $RemovalFlags "/S"
      ${ElseIf} $6 == 2
        ${IfThen} $RemovalFlags != "/S" ${|} StrCpy $RemovalFlags "/P" ${|}
      ${Else}
        StrCpy $8 1
      ${EndIf}
    ${EndIf}
    IntOp $3 $3 + 1
  ${Loop}
  System::Call 'kernel32::LocalFree(p r0)'
  ${If} $UninstallMode == 1
    ${If} $RemovalFlags == "/S"
      SetSilent silent
    ${ElseIf} $RemovalFlags == "/P"
      StrCpy $PassiveMode 1
    ${EndIf}
    ${If} $8 != 0
    ${OrIf} $INSTDIR != "${PLACEHOLDER_INSTALL_DIR}"
      !insertmacro FailMaintenance "Use setup.exe /UNINSTALL with optional /S or /P and the registered installation directory."
    ${EndIf}
  ${EndIf}
FunctionEnd

; 5. Choose install directory page: never shown, setup installs into one directory only
!define MUI_PAGE_CUSTOMFUNCTION_PRE Skip
!insertmacro MUI_PAGE_DIRECTORY

; 6. Start menu shortcut page
Var AppStartMenuFolder
!if "${STARTMENUFOLDER}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !define MUI_STARTMENUPAGE_DEFAULTFOLDER "${STARTMENUFOLDER}"
!else
  !define MUI_PAGE_CUSTOMFUNCTION_PRE Skip
!endif
!insertmacro MUI_PAGE_STARTMENU Application $AppStartMenuFolder

; 7. Installation page
!insertmacro MUI_PAGE_INSTFILES

; 8. Finish page
;
; Don't auto jump to finish page after installation page,
; because the installation page has useful info that can be used debug any issues with the installer.
!define MUI_FINISHPAGE_NOAUTOCLOSE
; Use show readme button in the finish page as a button create a desktop shortcut
!define MUI_FINISHPAGE_SHOWREADME
!define MUI_FINISHPAGE_SHOWREADME_TEXT "$(createDesktop)"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION CreateOrUpdateDesktopShortcut
; Show run app after installation.
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION RunMainBinary
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_FINISH

Function RunMainBinary
  nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
FunctionEnd

; /R asks a silent or passive run to start the app again, with what follows /ARGS. Once at most.
Function StartAppAgain
  ${If} $AppStarted != 1
    ${GetOptions} $CMDLINE "/R" $R0
    ${IfNot} ${Errors}
      StrCpy $AppStarted 1
      ${GetOptions} $CMDLINE "/ARGS" $R0
      nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$R0"
    ${EndIf}
  ${EndIf}
FunctionEnd

; The app's own update stopped before the installation changed: the version it was to replace still works and
; starts again, as /R asked for the new one.
Function RestartStoppedUpdate
  ${If} $UpdateMode == 1
  ${AndIf} $FilesChanging != 1
  ${AndIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    Call StartAppAgain
  ${EndIf}
FunctionEnd

; Uninstaller Pages
; 1. Confirm uninstall page
Var DeleteAppDataCheckbox
Var DeleteAppDataCheckboxState
!define /ifndef WS_EX_LAYOUTRTL         0x00400000
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ConfirmShow
Function un.ConfirmShow ; Add add a `Delete app data` check box
  ; $1 inner dialog HWND
  ; $2 window DPI
  ; $3 style
  ; $4 x
  ; $5 y
  ; $6 width
  ; $7 height
  FindWindow $1 "#32770" "" $HWNDPARENT ; Find inner dialog
  System::Call "user32::GetDpiForWindow(p r1) i .r2"
  ${If} $(^RTL) = 1
    StrCpy $3 "${__NSD_CheckBox_EXSTYLE} | ${WS_EX_LAYOUTRTL}"
    IntOp $4 50 * $2
  ${Else}
    StrCpy $3 "${__NSD_CheckBox_EXSTYLE}"
    IntOp $4 0 * $2
  ${EndIf}
  IntOp $5 100 * $2
  IntOp $6 400 * $2
  IntOp $7 25 * $2
  IntOp $4 $4 / 96
  IntOp $5 $5 / 96
  IntOp $6 $6 / 96
  IntOp $7 $7 / 96
  System::Call 'user32::CreateWindowEx(i r3, w "${__NSD_CheckBox_CLASS}", w "$(deleteAppData)", i ${__NSD_CheckBox_STYLE}, i r4, i r5, i r6, i r7, p r1, i0, i0, i0) i .s'
  Pop $DeleteAppDataCheckbox
  SendMessage $HWNDPARENT ${WM_GETFONT} 0 0 $1
  SendMessage $DeleteAppDataCheckbox ${WM_SETFONT} $1 1
  ${If} $PersonalGrant == ""
    EnableWindow $DeleteAppDataCheckbox 0
    FindWindow $1 "#32770" "" $HWNDPARENT
    GetDlgItem $2 $1 1006 ; UninstallConfirm page body
    SendMessage $2 ${WM_SETTEXT} 0 "STR:$(profileKeptHint)"
  ${EndIf}
FunctionEnd
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE un.ConfirmLeave
Function un.ConfirmLeave
  SendMessage $DeleteAppDataCheckbox ${BM_GETCHECK} 0 0 $DeleteAppDataCheckboxState
FunctionEnd
!define MUI_PAGE_CUSTOMFUNCTION_PRE un.SkipIfPassive
!insertmacro MUI_UNPAGE_CONFIRM

; 2. Uninstalling Page
!insertmacro MUI_UNPAGE_INSTFILES


!ifdef SETUP_UI_EXE
; Before the first change to the installation: nothing was written, so setup simply ends.
Function UiCancelled
  !insertmacro UiStage ${UI_STAGE_CANCELLING}
  Call UiExit
  Call RestartStoppedUpdate
  SetErrorLevel 2
  Quit
FunctionEnd

; The app's own update: tauri-plugin-updater runs setup with /P /UPDATE (/R /ARGS to start the app again) and exits.
; The window shows the work from its first frame and asks nothing; at the end it says the new version is starting,
; and setup closes it once /R has started it. Without the window the run stays the passive one.
Function UiStartAppUpdate
  StrCpy $R1 $INSTDIR
  StrCpy $0 $R1 "" -1
  ${If} $0 == "\"
    StrCpy $R1 $R1 -1
  ${EndIf}
  IntOp $R2 ${ESTIMATEDSIZE} / 1024
  StrCpy $R0 '--mode install --lang $LANGUAGE --product "${PRODUCTNAME}" --dir "$R1" --size-mb $R2 --desktop 0 --fresh 0 --dir-fixed --auto'
  ${GetOptions} $CMDLINE "/R" $0
  ${IfNot} ${Errors}
    StrCpy $R0 "$R0 --restart"
  ${EndIf}
  Call UiStart
  ${If} $UiWnd != 0
    SendMessage $UiWnd ${UI_BEGIN} 0 0 $0 /TIMEOUT=2000
    StrCpy $UiMode 1
    SetSilent silent
  ${EndIf}
FunctionEnd

; A run by hand with no command-line mode and no same-version maintenance question to ask. Returns with the choice
; made and the run silent, or, when there is no window, with nothing changed: the pages follow.
Function UiChooseInstall
  ${If} $UpdateMode == 1
  ${AndIf} $PassiveMode == 1
  ${AndIfNot} ${Silent}
    Call UiStartAppUpdate
    Return
  ${EndIf}
  ${If} ${Silent}
  ${OrIf} $PassiveMode == 1
  ${OrIf} $UpdateMode == 1
  ${OrIf} $NoShortcutMode == 1
  ${OrIf} $InstalledVersionOrder == "0"
    Return
  ${EndIf}
  ${GetOptions} $CMDLINE "/R" $0
  ${IfNot} ${Errors}
    Return
  ${EndIf}
  ${GetOptions} $CMDLINE "/ARGS" $0
  ${IfNot} ${Errors}
    Return
  ${EndIf}
  ; A trailing backslash would swallow the closing quote of the argument.
  StrCpy $R1 $INSTDIR
  StrCpy $0 $R1 "" -1
  ${If} $0 == "\"
    StrCpy $R1 $R1 -1
  ${EndIf}
  IntOp $R2 ${ESTIMATEDSIZE} / 1024
  ; The window shows the directory and never offers another one.
  StrCpy $R0 '--mode install --lang $LANGUAGE --product "${PRODUCTNAME}" --dir "$R1" --size-mb $R2 --desktop 1 --fresh 1 --dir-fixed'
  ${If} $RegisteredInstallDir != ""
  ${OrIf} $FormerInstallDir != ""
    StrCpy $R0 '--mode install --lang $LANGUAGE --product "${PRODUCTNAME}" --dir "$R1" --size-mb $R2 --desktop 1 --fresh 0 --dir-fixed'
  ${EndIf}
  Call UiStart
  ${DoWhile} $UiWnd != 0
    Call UiRead
    ${If} $0 == ${UI_STATE_CLOSED}
      Call UiExit
      SetErrorLevel 2
      Quit
    ${ElseIf} $0 == ${UI_STATE_SUBMIT}
      ${If} $UiDesktop == 0
        StrCpy $UiNoDesktop 1
      ${EndIf}
      SendMessage $UiWnd ${UI_BEGIN} 0 0 $0 /TIMEOUT=2000
      StrCpy $UiMode 1
      SetSilent silent
      Return
    ${EndIf}
    Sleep 25
  ${Loop}
FunctionEnd

; The uninstaller's counterpart: the confirmation and the choice about personal data.
Function un.UiChooseUninstall
  ${If} ${Silent}
  ${OrIf} $PassiveMode == 1
    Return
  ${EndIf}
  StrCpy $R1 $INSTDIR
  StrCpy $0 $R1 "" -1
  ${If} $0 == "\"
    StrCpy $R1 $R1 -1
  ${EndIf}
  StrCpy $R2 1
  ${If} $PersonalGrant == ""
    StrCpy $R2 2
  ${EndIf}
  StrCpy $R0 '--mode uninstall --lang $LANGUAGE --product "${PRODUCTNAME}" --dir "$R1" --desktop 0 --data $R2 --data-folder "%APPDATA%\${BUNDLEID}"'
  Call un.UiStart
  ${DoWhile} $UiWnd != 0
    Call un.UiRead
    ${If} $0 == ${UI_STATE_CLOSED}
      Call un.UiExit
      SetErrorLevel 2
      Quit
    ${ElseIf} $0 == ${UI_STATE_SUBMIT}
      StrCpy $DeleteAppDataCheckboxState 0
      ${If} $UiDesktop != 0
      ${AndIf} $PersonalGrant != ""
        StrCpy $DeleteAppDataCheckboxState 1
      ${EndIf}
      SendMessage $UiWnd ${UI_BEGIN} 0 0 $0 /TIMEOUT=2000
      StrCpy $UiMode 1
      SetSilent silent
      Return
    ${EndIf}
    Sleep 25
  ${Loop}
FunctionEnd
!endif

;Languages
{{#each languages}}
!insertmacro MUI_LANGUAGE "{{this}}"
{{/each}}
!insertmacro MUI_RESERVEFILE_LANGDLL
{{#each language_files}}
  !include "{{this}}"
{{/each}}

LangString profileKeptHint ${LANG_ENGLISH} "Your subscriptions, modules and settings will stay in %APPDATA%\${BUNDLEID}. Delete that folder yourself if you no longer need them."
LangString profileKeptHint ${LANG_RUSSIAN} "Подписки, модули и настройки останутся в папке %APPDATA%\${BUNDLEID}. Если они больше не нужны, удалите её вручную."
LangString profileKeptHint ${LANG_SIMPCHINESE} "您的订阅、模块和设置将保留在 %APPDATA%\${BUNDLEID} 中。如不再需要，请手动删除该文件夹。"
LangString profilePreserved ${LANG_ENGLISH} "${PRODUCTNAME} was uninstalled. Your subscriptions, modules and settings stay in %APPDATA%\${BUNDLEID}."
LangString profilePreserved ${LANG_RUSSIAN} "${PRODUCTNAME} удалена. Подписки, модули и настройки остались в папке %APPDATA%\${BUNDLEID}."
LangString profilePreserved ${LANG_SIMPCHINESE} "${PRODUCTNAME} 已卸载。您的订阅、模块和设置仍保留在 %APPDATA%\${BUNDLEID} 中。"
LangString profileCleanupIncomplete ${LANG_ENGLISH} "${PRODUCTNAME} was uninstalled, but not everything could be cleaned up: check the folder %APPDATA%\${BUNDLEID} and the startup apps in Windows settings."
LangString profileCleanupIncomplete ${LANG_RUSSIAN} "${PRODUCTNAME} удалена, но убрать удалось не всё: проверьте папку %APPDATA%\${BUNDLEID} и автозагрузку в параметрах Windows."
LangString profileCleanupIncomplete ${LANG_SIMPCHINESE} "${PRODUCTNAME} 已卸载，但未能全部清理：请检查文件夹 %APPDATA%\${BUNDLEID} 以及 Windows 设置中的启动应用。"
LangString profileStartupLeft ${LANG_ENGLISH} "${PRODUCTNAME} was uninstalled, but its startup entry could not be removed: check the startup apps in Windows settings and the task «${PRODUCTNAME}» in Task Scheduler."
LangString profileStartupLeft ${LANG_RUSSIAN} "${PRODUCTNAME} удалена, но запись автозагрузки убрать не удалось: проверьте автозагрузку в параметрах Windows и задачу «${PRODUCTNAME}» в Планировщике заданий."
LangString profileStartupLeft ${LANG_SIMPCHINESE} "${PRODUCTNAME} 已卸载，但未能移除其自启动项：请检查 Windows 设置中的启动应用，以及任务计划程序中的“${PRODUCTNAME}”任务。"
LangString profileDataLeft ${LANG_ENGLISH} "${PRODUCTNAME} was uninstalled, but your subscriptions and settings could not be deleted: delete the folder %APPDATA%\${BUNDLEID} yourself."
LangString profileDataLeft ${LANG_RUSSIAN} "${PRODUCTNAME} удалена, но удалить подписки и настройки не удалось: удалите папку %APPDATA%\${BUNDLEID} вручную."
LangString profileDataLeft ${LANG_SIMPCHINESE} "${PRODUCTNAME} 已卸载，但未能删除您的订阅和设置：请手动删除文件夹 %APPDATA%\${BUNDLEID}。"
LangString uiInstalledAsk ${LANG_ENGLISH} "${PRODUCTNAME} was installed in $INSTDIR.$\r$\n$\r$\nStart it now?"
LangString uiInstalledAsk ${LANG_RUSSIAN} "${PRODUCTNAME} установлена в $INSTDIR.$\r$\n$\r$\nЗапустить её сейчас?"
LangString uiInstalledAsk ${LANG_SIMPCHINESE} "${PRODUCTNAME} 已安装到 $INSTDIR。$\r$\n$\r$\n是否立即启动？"
LangString uiRemoved ${LANG_ENGLISH} "${PRODUCTNAME} was uninstalled."
LangString uiRemoved ${LANG_RUSSIAN} "${PRODUCTNAME} удалена."
LangString uiRemoved ${LANG_SIMPCHINESE} "${PRODUCTNAME} 已卸载。"
LangString uiUnfinished ${LANG_ENGLISH} "Setup could not finish. Retry this installer."
LangString uiUnfinished ${LANG_RUSSIAN} "Не удалось завершить работу. Повторите запуск."
LangString uiUnfinished ${LANG_SIMPCHINESE} "无法完成操作。请重试。"
LangString updateUnfinished ${LANG_ENGLISH} "The update of ${PRODUCTNAME} stopped halfway, so this copy may not start. Download the ${PRODUCTNAME} installer again and run it: your subscriptions and settings stay."
LangString updateUnfinished ${LANG_RUSSIAN} "Обновление ${PRODUCTNAME} прервалось на середине, поэтому эта копия может не запуститься. Скачайте установщик ${PRODUCTNAME} заново и запустите его: подписки и настройки сохранятся."
LangString updateUnfinished ${LANG_SIMPCHINESE} "${PRODUCTNAME} 更新中途停止，此副本可能无法启动。请重新下载 ${PRODUCTNAME} 安装程序并运行：您的订阅和设置将保留。"
LangString appRunningInstall ${LANG_ENGLISH} "${PRODUCTNAME} is running. Close it: right-click its icon in the tray and choose Exit. Then run setup again."
LangString appRunningInstall ${LANG_RUSSIAN} "${PRODUCTNAME} сейчас запущена. Закройте её: правый клик по значку в трее → «Выход». Затем запустите установку снова."
LangString appRunningInstall ${LANG_SIMPCHINESE} "${PRODUCTNAME} 正在运行。请先关闭它：右键单击托盘中的图标，选择“退出”，然后重新运行安装程序。"
LangString appRunningRemove ${LANG_ENGLISH} "${PRODUCTNAME} is running. Close it before uninstalling: right-click its icon in the tray and choose Exit. Then run the uninstall again."
LangString appRunningRemove ${LANG_RUSSIAN} "${PRODUCTNAME} сейчас запущена. Перед удалением её нужно закрыть: правый клик по значку в трее → «Выход». Затем запустите удаление снова."
LangString appRunningRemove ${LANG_SIMPCHINESE} "${PRODUCTNAME} 正在运行。卸载前请先关闭它：右键单击托盘中的图标，选择“退出”，然后重新运行卸载。"
LangString downgradeBlocked ${LANG_ENGLISH} "A newer version of ${PRODUCTNAME} is already installed. To install this older one, uninstall the current version first."
LangString downgradeBlocked ${LANG_RUSSIAN} "Уже установлена более новая версия ${PRODUCTNAME}. Чтобы поставить эту, более старую, сначала удалите текущую."
LangString downgradeBlocked ${LANG_SIMPCHINESE} "已安装更新版本的 ${PRODUCTNAME}。要安装此旧版本，请先卸载当前版本。"
LangString maintenanceBusy ${LANG_ENGLISH} "Another Abysse setup or uninstall is already running. Wait for it to finish and try again."
LangString maintenanceBusy ${LANG_RUSSIAN} "Уже идёт другая установка или удаление Abysse. Дождитесь окончания и попробуйте снова."
LangString maintenanceBusy ${LANG_SIMPCHINESE} "另一个 Abysse 安装或卸载正在进行。请等待其完成后重试。"
LangString installDirFixed ${LANG_ENGLISH} "${PRODUCTNAME} installs only into $DefaultInstallDir. Run setup without the /D option."
LangString installDirFixed ${LANG_RUSSIAN} "${PRODUCTNAME} устанавливается только в папку $DefaultInstallDir. Запустите установку без параметра /D."
LangString installDirFixed ${LANG_SIMPCHINESE} "${PRODUCTNAME} 只能安装到 $DefaultInstallDir。请去掉 /D 参数后重新运行安装程序。"
LangString pathsUnverified ${LANG_ENGLISH} "Setup could not confirm that only administrators can change the files of ${PRODUCTNAME} in $INSTDIR. The ${PRODUCTNAME} service starts them with system rights, so nothing was changed."
LangString pathsUnverified ${LANG_RUSSIAN} "Не удалось убедиться, что файлы ${PRODUCTNAME} в папке $INSTDIR может менять только администратор. Служба ${PRODUCTNAME} запускает их с правами системы, поэтому ничего не изменено."
LangString pathsUnverified ${LANG_SIMPCHINESE} "无法确认只有管理员才能修改 $INSTDIR 中的 ${PRODUCTNAME} 文件。${PRODUCTNAME} 服务会以系统权限运行这些文件，因此未作任何更改。"

Function .onInit
  !insertmacro UiInitVars
  StrCpy $FilesChanging 0
  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/NS" $NoShortcutMode
  ${IfNot} ${Errors}
    StrCpy $NoShortcutMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  Call ReadUninstallArguments
  ${If} $UninstallMode == 1
    Call RunPackagedUninstaller
    Quit
  ${EndIf}

  !insertmacro SetContext
  !if "${DISPLAYLANGUAGESELECTOR}" == "true"
    ; Auto-update forwards the app's UI language as `/LANG=<NSIS-lang-id>` so
    ; the installer uses it directly and skips the interactive language
    ; selector, letting the update start without prompting the user.
    ; See `src-tauri/src/core/updater.rs` (`nsis_language_id`).
    ${GetOptions} $CMDLINE "/LANG=" $0
    ${If} ${Errors}
      ReadRegStr $0 HKLM "${MANUPRODUCTKEY}" "Installer Language"
    ${EndIf}
    ${If} $0 == "1033"
    ${OrIf} $0 == "1049"
    ${OrIf} $0 == "2052"
      StrCpy $LANGUAGE $0
    ${ElseIfNot} ${Silent}
    ${AndIf} $PassiveMode != 1
      ; With the setup window the installer asks nothing about the language: it follows Windows.
      !ifndef SETUP_UI_EXE
        !insertmacro MUI_LANGDLL_DISPLAY
      !endif
    ${EndIf}
  !endif

  Call ReadInstalledTransition

  ; The directory a removed version remembered is not offered again: it may be the unprotected
  ; one that made its update fail.
  ${If} $INSTDIR == "${PLACEHOLDER_INSTALL_DIR}"
    StrCpy $INSTDIR $DefaultInstallDir
  ${EndIf}

  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_INIT
  !endif
  Call CheckInstallDirectory
  !ifdef SETUP_UI_EXE
    Call UiChooseInstall
  !endif
FunctionEnd


; Unreadable: "fail" stops setup when the executable cannot be opened for another reason than being
; in use; "ignore" is for the former directory, whose drive may be gone or read-only.
!macro CheckApplicationFileAvailable Dir Unreadable
  ; Restart Manager can deliver WM_ENDSESSION to an older client, which can
  ; release its Kill switch. The running copy is asked to leave instead: one that knows the
  ; argument stops its core and keeps its Kill switch on, an older one only shows its window
  ; and has to be closed by hand. An updater-launched GUI exits by itself.
  StrCpy $2 0
  ${Do}
    System::Call 'kernel32::CreateFileW(w "${Dir}\${MAINBINARYNAME}.exe", i 0x40000000, i 0, p 0, i 3, i 0, p 0) p.r0 ?e'
    Pop $1
    ${If} $0 P<> -1
      System::Call 'kernel32::CloseHandle(p r0)'
      ${ExitDo}
    ${EndIf}
    ${If} $1 = 2
    ${OrIf} $1 = 3
      ${ExitDo}
    ${EndIf}
    ${If} $1 = 32
    ${OrIf} $1 = 33
      IntOp $2 $2 + 1
      ${If} $2 = 1
        nsis_tauri_utils::RunAsUser "${Dir}\${MAINBINARYNAME}.exe" "--leave-for-setup"
      ${EndIf}
      ${If} $2 < 60
        Sleep 250
        ${Continue}
      ${EndIf}
      !ifdef __UNINSTALL__
        !insertmacro FailMaintenance "$(appRunningRemove)"
      !else
        !insertmacro FailMaintenance "$(appRunningInstall)"
      !endif
    ${EndIf}
    !if "${Unreadable}" == "ignore"
      ${ExitDo}
    !else
      !insertmacro FailMaintenance "The ${PRODUCTNAME} executable is in use or inaccessible ($1). Retry when it is available."
    !endif
  ${Loop}
!macroend

; The former directory may be open to every user of this computer, so nothing in it is run with
; setup's rights or trusted. Setup takes its own files out by name and follows no redirect; what
; it does not know stays, and so does a directory that is not empty.
!macro RemoveFormerInstallation
  ${If} $FormerInstallDir != ""
  ${AndIf} $FormerInstallDir != $INSTDIR
    StrCpy $R0 0
    StrCpy $R1 $FormerInstallDir
    ${Do}
      System::Call 'kernel32::GetFileAttributesW(w R1) i.r3'
      ${If} $3 != -1
        IntOp $3 $3 & 0x400 ; FILE_ATTRIBUTE_REPARSE_POINT
        ${IfThen} $3 != 0 ${|} StrCpy $R0 1 ${|}
      ${EndIf}
      ${GetParent} "$R1" $R1
      StrLen $3 $R1
    ${LoopWhile} $3 > 2
    {{#each resources_dirs}}
      System::Call 'kernel32::GetFileAttributesW(w "$FormerInstallDir\\{{this}}") i.r3'
      ${If} $3 != -1
        IntOp $3 $3 & 0x400
        ${IfThen} $3 != 0 ${|} StrCpy $R0 1 ${|}
      ${EndIf}
    {{/each}}
    ${If} $R0 == 0
      Delete "$FormerInstallDir\${MAINBINARYNAME}.exe"
      Delete "$FormerInstallDir\uninstall.exe"
      Delete "$FormerInstallDir\uninstall.pending"
      Delete "$FormerInstallDir\abysse-mihomo.old"
      Delete "$FormerInstallDir\abysse-mihomo-alpha.old"
      {{#each resources}}
        Delete "$FormerInstallDir\\{{this.[1]}}"
      {{/each}}
      {{#each binaries}}
        Delete "$FormerInstallDir\\{{this}}"
      {{/each}}
      {{#each resources_ancestors}}
        RMDir "$FormerInstallDir\\{{this}}"
      {{/each}}
      RMDir "$FormerInstallDir"
    ${EndIf}
  ${EndIf}
!macroend

!macro RepairAbysseService
  !insertmacro CreateMaintenanceDirectory
  SetOutPath "$MaintenanceDir"
  ClearErrors
  File "/oname=abysse-service-install.exe" "${SERVICE_INSTALL_SOURCE}"
  File "/oname=abysse-service.exe" "${SERVICE_BINARY_SOURCE}"
  ${If} ${Errors}
    StrCpy $0 "extraction error"
  ${Else}
    DetailPrint "Staging both verified cores and repairing an existing ${PRODUCTNAME} service..."
    nsExec::ExecToLog '"$MaintenanceDir\abysse-service-install.exe" --repair-if-installed --install-core "$INSTDIR\abysse-mihomo.exe" --sha256 "${MIHOMO_SHA256}" --install-core "$INSTDIR\abysse-mihomo-alpha.exe" --sha256 "${MIHOMO_ALPHA_SHA256}"'
    Pop $0
  ${EndIf}
  Delete "$MaintenanceDir\abysse-service-install.exe"
  Delete "$MaintenanceDir\abysse-service.exe"
  !insertmacro RemoveMaintenanceDirectory
  ${If} $0 != "0"
    !insertmacro FailMaintenance "Could not verify ${PRODUCTNAME} service maintenance ($0). Retry this installer."
  ${EndIf}
  SetOutPath "$INSTDIR"
!macroend

!macro UninstallAbysseService
  !insertmacro CreateMaintenanceDirectory
  SetOutPath "$MaintenanceDir"
  ClearErrors
  File "/oname=abysse-service-uninstall.exe" "${SERVICE_UNINSTALL_SOURCE}"
  ${If} ${Errors}
    StrCpy $0 "extraction error"
  ${Else}
    ; Also runs after the SCM registration disappeared on a previous attempt.
    nsExec::ExecToLog '"$MaintenanceDir\abysse-service-uninstall.exe"'
    Pop $0
  ${EndIf}
  Delete "$MaintenanceDir\abysse-service-uninstall.exe"
  ; On success the profile step reuses and then closes this protected staging directory.
  ${If} $0 != "0"
    !insertmacro RemoveMaintenanceDirectory
    !insertmacro FailMaintenance "Could not confirm ${PRODUCTNAME} protection cleanup ($0). Retry this uninstaller."
  ${EndIf}
!macroend

!macro DeleteProductFile Path
  ; A just-exited process (including the ARP launcher) can briefly retain its image.
  StrCpy $2 10
  ${Do}
    System::Call 'kernel32::DeleteFileW(w "${Path}") i.r0 ?e'
    Pop $1
    ${If} $0 != 0
    ${OrIf} $2 == 0
      ${ExitDo}
    ${EndIf}
    ${If} $1 != 5
    ${AndIf} $1 != 32
      ${ExitDo}
    ${EndIf}
    IntOp $2 $2 - 1
    Sleep 100
  ${Loop}
  ${If} $0 = 0
  ${AndIf} $1 != 2
  ${AndIf} $1 != 3
    !insertmacro FailMaintenance "Could not delete ${Path} ($1). Retry this uninstaller."
  ${EndIf}
!macroend

!macro CleanUninstallProfile
  StrCpy $PersonalCleanupNote "$(profileCleanupIncomplete)"
  ; A missing, invalid, expired or foreign grant preserves every personal entry.
  StrCpy $PersonalCleanupStatus 20
  ${If} $PersonalGrant != ""
    StrCpy $1 "keep"
    ; Only the confirmation page or the setup window sets the choice, and the window turns the run
    ; silent once it is made, so ${Silent} cannot tell an unattended run here.
    ${If} $PassiveMode != 1
    ${AndIf} $DeleteAppDataCheckboxState == 1
      StrCpy $1 "remove"
    ${EndIf}
    ClearErrors
    File "/oname=abysse-service-install.exe" "${SERVICE_INSTALL_SOURCE}"
    ${If} ${Errors}
      StrCpy $PersonalCleanupStatus 21
    ${Else}
      nsExec::ExecToLog '"$MaintenanceDir\abysse-service-install.exe" --cleanup-uninstall-profile $PersonalGrant $1'
      Pop $0
      ${If} $0 == "0"
        StrCpy $PersonalCleanupStatus 0
      ${ElseIf} $0 != "20"
        StrCpy $PersonalCleanupStatus 21
        ; The helper tells when only one kind of entry stayed, so the message names that alone.
        ${If} $0 == "22"
          StrCpy $PersonalCleanupNote "$(profileStartupLeft)"
        ${ElseIf} $0 == "23"
          StrCpy $PersonalCleanupNote "$(profileDataLeft)"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    Delete "$MaintenanceDir\abysse-service-install.exe"
  ${EndIf}
  !insertmacro RemoveMaintenanceDirectory
!macroend

; Win32 registry calls must use the same product view as Tauri's SetContext.
!if "${ARCH}" == "x64"
  !define PACKAGE_REG_VIEW 0x100
!else if "${ARCH}" == "arm64"
  !define PACKAGE_REG_VIEW 0x100
!else
  !define PACKAGE_REG_VIEW 0x200
!endif

!macro DeletePackageRegValue Root Key Name
  IntOp $2 ${PACKAGE_REG_VIEW} | 2 ; KEY_SET_VALUE
  System::Call 'advapi32::RegOpenKeyExW(p ${Root}, w "${Key}", i 0, i r2, *p .r1) i.r0'
  ${If} $0 = 0
    System::Call 'advapi32::RegDeleteValueW(p r1, w "${Name}") i.r0'
    System::Call 'advapi32::RegCloseKey(p r1)'
  ${EndIf}
  ${If} $0 <> 0
  ${AndIf} $0 <> 2
  ${AndIf} $0 <> 3
    !insertmacro FailMaintenance "Could not remove the ${Name} registration ($0). Retry this uninstaller."
  ${EndIf}
!macroend

!macro DeleteProductRegistration
  DeleteRegKey SHCTX "${UNINSTKEY}"
  IntOp $2 ${PACKAGE_REG_VIEW} | 1 ; KEY_QUERY_VALUE
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000002, w "${UNINSTKEY}", i 0, i r2, *p .r1) i.r0'
  ${If} $0 = 0
    System::Call 'advapi32::RegCloseKey(p r1)'
    !insertmacro FailMaintenance "The ${PRODUCTNAME} uninstall registration still exists. Retry this uninstaller."
  ${ElseIf} $0 <> 2
  ${AndIf} $0 <> 3
    !insertmacro FailMaintenance "Could not verify removal of the ${PRODUCTNAME} registration ($0). Retry this uninstaller."
  ${EndIf}
!macroend

Section EarlyChecks
  ; Runs for interactive, passive and silent entry points before dependencies,
  ; service preparation or copying any files to the destination.
  !insertmacro LockChannelMaintenance
  Call ReadInstalledTransition
  Call CheckInstallDirectory
  !insertmacro UiStep 100
  !insertmacro UiCheckStop
SectionEnd

Section WebView2
  !insertmacro UiStep 300
  !insertmacro UiCheckStop
  ; Check if Webview2 is already installed and skip this section
  ${If} ${RunningX64}
    ReadRegStr $4 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${Else}
    ReadRegStr $4 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}
  ${If} $4 == ""
    ReadRegStr $4 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}

  ${If} $4 == ""
    ${If} $UpdateMode = 1
      Goto webview2_done
    ${EndIf}
  ${Else}
    !if "${MINIMUMWEBVIEW2VERSION}" != ""
      ${VersionCompare} "${MINIMUMWEBVIEW2VERSION}" "$4" $R0
      ${IfThen} $R0 != 1 ${|} Goto webview2_done ${|}
    !else
      Goto webview2_done
    !endif
  ${EndIf}

  ; Missing or below the configured minimum. Use the package's bootstrapper even
  ; for upgrades: per-user EdgeUpdate registry values cannot select an elevated executable.
  !if "${INSTALLWEBVIEW2MODE}" == "downloadBootstrapper"
    !insertmacro CreateMaintenanceDirectory
    StrCpy $6 "$MaintenanceDir\MicrosoftEdgeWebview2Setup.exe"
    StrCpy $UiLink 1
    !insertmacro UiStage ${UI_STAGE_COMPONENTS}
    DetailPrint "$(webview2Downloading)"
    NSISdl::download "https://go.microsoft.com/fwlink/p/?LinkId=2124703" "$6"
    Pop $0
    ${If} $0 != "success"
      Delete "$6"
      !insertmacro RemoveMaintenanceDirectory
      !insertmacro FailMaintenance "$(webview2DownloadError)"
    ${EndIf}
  !else if "${INSTALLWEBVIEW2MODE}" == "embedBootstrapper"
    !insertmacro CreateMaintenanceDirectory
    StrCpy $6 "$MaintenanceDir\MicrosoftEdgeWebview2Setup.exe"
    File "/oname=$MaintenanceDir\MicrosoftEdgeWebview2Setup.exe" "${WEBVIEW2BOOTSTRAPPERPATH}"
  !else if "${INSTALLWEBVIEW2MODE}" == "offlineInstaller"
    !insertmacro CreateMaintenanceDirectory
    StrCpy $6 "$MaintenanceDir\MicrosoftEdgeWebView2RuntimeInstaller.exe"
    File "/oname=$MaintenanceDir\MicrosoftEdgeWebView2RuntimeInstaller.exe" "${WEBVIEW2INSTALLERPATH}"
  !else
    Goto webview2_done
  !endif

  StrCpy $UiLink 1
  !insertmacro UiStage ${UI_STAGE_COMPONENTS}
  DetailPrint "$(installingWebview2)"
  StrCpy $1 -1
  ExecWait '"$6" ${WEBVIEW2INSTALLERARGS} /install' $1
  Delete "$6"
  !insertmacro RemoveMaintenanceDirectory
  ${If} $1 != 0
    !insertmacro FailMaintenance "$(webview2InstallError)"
  ${EndIf}
  DetailPrint "$(webview2InstallSuccess)"
  StrCpy $UiLink 0
  !insertmacro UiStage ${UI_STAGE_INSTALLED}
  Goto webview2_ui_end
  webview2_done:
  !insertmacro UiStage ${UI_STAGE_PRESENT}
  webview2_ui_end:
SectionEnd

Section Install
  !insertmacro SetContext
  !insertmacro RequireMaintenanceAdmin
  !insertmacro VerifyPackagePaths "install"
  !insertmacro CheckApplicationFileAvailable "$INSTDIR" "fail"
  ${If} $FormerInstallDir != ""
    !insertmacro CheckApplicationFileAvailable "$FormerInstallDir" "ignore"
  ${EndIf}
  SetOutPath "$INSTDIR"

  !ifmacrodef NSIS_HOOK_PREINSTALL
    !insertmacro NSIS_HOOK_PREINSTALL
  !endif

  ; The last moment setup can still stop: from here on files change.
  !insertmacro UiStage ${UI_STAGE_FILES}
  !insertmacro UiCheckStop
  StrCpy $FilesChanging 1

  ; A retry must use this package's cleanup contract even if file replacement
  ; or the service repair fails partway through.
  ClearErrors
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "PendingInstall" "${VERSION}|$INSTDIR"
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" "$INSTDIR"
  ${If} ${Errors}
    !insertmacro FailMaintenance "Could not record the pending ${PRODUCTNAME} installation."
  ${EndIf}
  WriteUninstaller "$INSTDIR\uninstall.pending"
  ${If} ${Errors}
    !insertmacro FailMaintenance "Could not write the ${PRODUCTNAME} recovery uninstaller."
  ${EndIf}
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\uninstall.pending", w "$INSTDIR\uninstall.exe", i 9) i.r0 ?e'
  Pop $1
  ${If} $0 = 0
    !insertmacro FailMaintenance "Could not publish the ${PRODUCTNAME} recovery uninstaller ($1)."
  ${EndIf}
  !insertmacro UiStep 600
  ; The client's autostart registration expects the standard Startup folders.
  ${If} $InstalledVersionOrder == ""
    CreateDirectory "$SMSTARTUP"
    SetShellVarContext current
    CreateDirectory "$SMSTARTUP"
    !insertmacro SetContext
  ${EndIf}
  ClearErrors

  ; Copy main executable. The steps follow the bytes copied: copying takes time in proportion to them.
  File "${MAINBINARYSRCPATH}"
  !insertmacro UiStep 2770

  ; Copy resources
  {{#each resources_dirs}}
    CreateDirectory "$INSTDIR\\{{this}}"
  {{/each}}
  {{#each resources}}
    File /a "/oname={{this.[1]}}" "{{no-escape @key}}"
  {{/each}}

  !insertmacro UiStep 4260
  ; Copy external binaries
  {{#each binaries}}
    File /a "/oname={{this}}" "{{no-escape @key}}"
    {{#if @first}}
    !insertmacro UiStep 6230
    {{/if}}
  {{/each}}

  !insertmacro UiStep 8200
  ${If} ${Errors}
    !insertmacro FailMaintenance "Could not replace all ${PRODUCTNAME} files. Retry this installer."
  ${EndIf}
  !insertmacro UiStage ${UI_STAGE_SERVICE}
  !insertmacro RepairAbysseService
  !insertmacro UiStep 9400

  ; Create file associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
       !insertmacro APP_ASSOCIATE "{{ext}}" "{{or association.name ext}}" "{{association-description association.description ext}}" "$INSTDIR\${MAINBINARYNAME}.exe,0" "Open with ${PRODUCTNAME}" "$INSTDIR\${MAINBINARYNAME}.exe $\"%1$\""
    {{/each}}
  {{/each}}

  ; Register deep links
  {{#each deep_link_protocols as |protocol| ~}}
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "URL Protocol" ""
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "" "URL:${BUNDLEID} protocol"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  {{/each}}

  !if "${INSTALLMODE}" == "both"
    ; Save install mode to be selected by default for the next installation such as updating
    ; or when uninstalling
    WriteRegStr SHCTX "${UNINSTKEY}" $MultiUser.InstallMode 1
  !endif

  ; Remove old main binary if it doesn't match new main binary name
  ReadRegStr $OldMainBinaryName SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $OldMainBinaryName == "${PRODUCTNAME}.exe"
  ${AndIf} $OldMainBinaryName != "${MAINBINARYNAME}.exe"
    Delete "$INSTDIR\$OldMainBinaryName"
  ${EndIf}

  ClearErrors
  ; Save current MAINBINARYNAME for future updates
  WriteRegStr SHCTX "${UNINSTKEY}" "MainBinaryName" "${MAINBINARYNAME}.exe"

  ; Registry information for add/remove programs
  WriteRegStr HKLM "${MANUPRODUCTKEY}" "Installer Language" "$LANGUAGE"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "${MANUFACTURER}"
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\resources\abysse-service-install.exe$\" --launch-product-uninstall"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoModify" "1"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoRepair" "1"
  ${If} ${Errors}
    !insertmacro FailMaintenance "Could not finish registering ${PRODUCTNAME}. Retry this installer."
  ${EndIf}

  ${GetSize} "$INSTDIR" "/M=uninstall.exe /S=0K /G=0" $0 $1 $2
  IntOp $0 $0 + ${ESTIMATEDSIZE}
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD SHCTX "${UNINSTKEY}" "EstimatedSize" "$0"

  !if "${HOMEPAGE}" != ""
    WriteRegStr SHCTX "${UNINSTKEY}" "URLInfoAbout" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "URLUpdateInfo" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "HelpLink" "${HOMEPAGE}"
  !endif

  ; Create start menu shortcut
  !insertmacro MUI_STARTMENU_WRITE_BEGIN Application
    Call CreateOrUpdateStartMenuShortcut
    Call CreateUninstallMenuShortcut
  !insertmacro MUI_STARTMENU_WRITE_END

  ; Create desktop shortcut for silent and passive installers
  ; because finish page will be skipped
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    Call CreateOrUpdateDesktopShortcut
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTINSTALL
    !insertmacro NSIS_HOOK_POSTINSTALL
  !endif
  ClearErrors
  DeleteRegValue SHCTX "${MANUPRODUCTKEY}" "PendingInstall"
  ${If} ${Errors}
    !insertmacro FailMaintenance "Could not complete the pending ${PRODUCTNAME} installation."
  ${EndIf}
  ; Only now is the new installation the registered one: until here a failure leaves the former
  ; one registered and working.
  !insertmacro RemoveFormerInstallation
  ; The account's startup task and link handler still name the former directory, and only the
  ; application rewrites them: started as that account, it fixes both and exits without a window.
  ${If} $FormerInstallDir != ""
  ${AndIf} $FormerInstallDir != $INSTDIR
    nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "--moved-by-setup"
  ${EndIf}

  ; Protocol registration and replaced executable icons must invalidate Explorer's icon cache.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x2000, p 0, p 0)'

  ; Auto close this page for passive mode
  ${If} $PassiveMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

!ifdef SETUP_UI_EXE
Function .onInstFailed
  ${If} $UiMode == 1
  ${AndIf} $UiWnd != 0
    !insertmacro UiReportFailure "$(uiUnfinished)"
  ${EndIf}
  Call RestartStoppedUpdate
FunctionEnd

Function un.onUninstFailed
  ${If} $UiMode == 1
  ${AndIf} $UiWnd != 0
    !insertmacro UiReportFailure "$(uiUnfinished)"
  ${EndIf}
FunctionEnd

Function un.onUninstSuccess
  ${If} $UiMode == 1
    ${If} $UiWnd != 0
      StrCpy $1 1
      ${If} $PersonalCleanupStatus == 20
        SendMessage $UiWnd ${WM_SETTEXT} 0 "STR:$(profilePreserved)"
        StrCpy $1 3
      ${ElseIf} $PersonalCleanupStatus == 21
        SendMessage $UiWnd ${WM_SETTEXT} 0 "STR:$PersonalCleanupNote"
        StrCpy $1 3
      ${ElseIf} $DeleteAppDataCheckboxState == 1
        StrCpy $1 2
      ${EndIf}
      SendMessage $UiWnd ${UI_DONE} $1 0 $UiReply /TIMEOUT=2000
      Call un.UiWaitForUser
    ${Else}
      ; The window ended during the work: the result is still the user's to know.
      ${If} $PersonalCleanupStatus == 20
        MessageBox MB_OK|MB_ICONINFORMATION "$(profilePreserved)"
      ${ElseIf} $PersonalCleanupStatus == 21
        MessageBox MB_OK|MB_ICONEXCLAMATION "$PersonalCleanupNote"
      ${Else}
        MessageBox MB_OK|MB_ICONINFORMATION "$(uiRemoved)"
      ${EndIf}
    ${EndIf}
    Call un.UiExit
  ${EndIf}
FunctionEnd
!endif

Function .onInstSuccess
  !ifdef SETUP_UI_EXE
    ${If} $UiMode == 1
    ${AndIf} $UpdateMode == 1
      ; The app's own update: the window says the new version is starting and stays while it starts, which can
      ; take seconds.
      ${If} $UiWnd != 0
        SendMessage $UiWnd ${UI_DONE} 0 0 $UiReply /TIMEOUT=2000
        Sleep 1500
      ${EndIf}
      Call StartAppAgain
      Call UiExit
    ${ElseIf} $UiMode == 1
      ${If} $UiWnd != 0
        SendMessage $UiWnd ${UI_DONE} 0 0 $UiReply /TIMEOUT=2000
        Call UiWaitForUser
      ${Else}
        ; The window ended during the work: the result is still the user's to know.
        StrCpy $0 ${UI_STATE_CLOSED}
        MessageBox MB_YESNO|MB_ICONINFORMATION "$(uiInstalledAsk)" IDNO +2
        StrCpy $0 ${UI_STATE_OPEN}
      ${EndIf}
      ${If} $0 == ${UI_STATE_OPEN}
        Call RunMainBinary
      ${EndIf}
      Call UiExit
    ${EndIf}
  !endif
  ; Check for `/R` flag only in silent and passive installers because
  ; GUI installer has a toggle for the user to (re)start the app
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    Call StartAppAgain
  ${EndIf}
FunctionEnd

Function un.ReadProfileOptions
  ; Parse full argv. Prefix matching /P would also consume /PROFILEGRANT.
  StrCpy $PersonalGrant ""
  System::Call 'kernel32::GetCommandLineW() p.r0'
  System::Call 'shell32::CommandLineToArgvW(p r0, *i .r1) p.r0'
  ${If} $0 P= 0
    Return
  ${EndIf}
  StrCpy $2 $0
  StrCpy $3 1
  StrCpy $8 0 ; number of grant options
  ${DoWhile} $3 < $1
    System::Int64Op $2 + ${NSIS_PTR_SIZE}
    Pop $2
    System::Call '*$2(p .r4)'
    System::Call 'kernel32::CompareStringOrdinal(p r4, i -1, w "/P", i -1, i 1) i.r5'
    ${If} $5 == 2
      StrCpy $PassiveMode 1
    ${EndIf}
    System::Call 'shlwapi::StrStrIW(p r4, w "/PROFILEGRANT=") p.r5'
    ${If} $5 P= $4
      IntOp $8 $8 + 1
      System::Call 'kernel32::lstrlenW(p r4) i.r5'
      ${If} $5 == 78
        System::Call 'kernel32::lstrcpynW(t .r6, p r4, i 79)'
        StrCpy $6 $6 64 14
        System::Call 'shlwapi::StrSpnW(w r6, w "0123456789abcdef") i.r5'
        ${If} $5 == 64
          StrCpy $PersonalGrant $6
        ${EndIf}
      ${EndIf}
    ${EndIf}
    IntOp $3 $3 + 1
  ${Loop}
  System::Call 'kernel32::LocalFree(p r0)'
  ${If} $8 != 1
    StrCpy $PersonalGrant ""
  ${EndIf}
FunctionEnd

; Started without a grant (from its folder, by setup.exe /UNINSTALL or another tool), the uninstaller can
; still offer the data choice to the person at this desktop when it is the account that elevated it.
Function un.IssueDesktopGrant
  ${If} $PersonalGrant != ""
  ${OrIf} ${Silent}
  ${OrIf} $PassiveMode == 1
    Return
  ${EndIf}
  !insertmacro CreateMaintenanceDirectory
  SetOutPath "$MaintenanceDir"
  ClearErrors
  File "/oname=abysse-service-install.exe" "${SERVICE_INSTALL_SOURCE}"
  ${IfNot} ${Errors}
    nsExec::ExecToStack '"$MaintenanceDir\abysse-service-install.exe" --issue-desktop-grant'
    Pop $0
    Pop $1
    ${If} $0 == "0"
      StrCpy $2 $1 64
      StrLen $3 $2
      System::Call 'shlwapi::StrSpnW(w r2, w "0123456789abcdef") i.r4'
      ${If} $3 == 64
      ${AndIf} $4 == 64
        StrCpy $PersonalGrant $2
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Delete "$MaintenanceDir\abysse-service-install.exe"
  !insertmacro RemoveMaintenanceDirectory
FunctionEnd

Function un.onInit
  !insertmacro UiInitVars
  !insertmacro SetContext

  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_UNINIT
  !endif

  Call un.ReadProfileOptions

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/KEEPAUTOSTART" $KeepAutostartMode
  ${IfNot} ${Errors}
    StrCpy $KeepAutostartMode 1
  ${EndIf}
  ${If} $UpdateMode = 1
  ${OrIf} $KeepAutostartMode = 1
    !insertmacro FailMaintenance "This uninstaller cannot release protection for an update. Run a supported ${PRODUCTNAME} installer."
  ${EndIf}

  !insertmacro RequireMaintenanceAdmin
  ReadRegStr $0 HKLM "${MANUPRODUCTKEY}" "Installer Language"
  ${If} $0 == "1033"
  ${OrIf} $0 == "1049"
  ${OrIf} $0 == "2052"
    StrCpy $LANGUAGE $0
  ${EndIf}
  Call un.IssueDesktopGrant
  !ifdef SETUP_UI_EXE
    Call un.UiChooseUninstall
  !endif
FunctionEnd

Function un.CheckRegisteredInstallDirectory
  Call un.CheckChannelDirectory
  ; _?= can override the executable's original directory. Pin it to the
  ; administrative product registration, including the early recovery record.
  ReadRegStr $0 HKLM "${MANUPRODUCTKEY}" ""
  ReadRegStr $1 HKLM "${UNINSTKEY}" "InstallLocation"
  ReadRegStr $2 HKLM "${MANUPRODUCTKEY}" "PendingInstall"
  ${If} $0 == ""
  ${AndIf} $1 == ""
  ${AndIf} $2 == ""
    !insertmacro FailMaintenance "Could not verify the registered ${PRODUCTNAME} install location."
  ${EndIf}
  ${If} $0 != ""
    !insertmacro NormalizeAbyssePath $0
    ${If} $INSTDIR != $0
      !insertmacro FailMaintenance "The uninstaller directory differs from the registered ${PRODUCTNAME} directory."
    ${EndIf}
  ${EndIf}
  ${If} $1 != ""
    !insertmacro NormalizeAbyssePath $1
    ${If} $INSTDIR != $1
      !insertmacro FailMaintenance "The uninstaller directory differs from the registered ${PRODUCTNAME} install location."
    ${EndIf}
  ${EndIf}
  ${If} $2 != ""
    !insertmacro SplitPendingInstall $2 $3 $4
    !insertmacro NormalizeAbyssePath $4
    ${If} $INSTDIR != $4
    ${OrIf} $3 != "${VERSION}"
      !insertmacro FailMaintenance "Use the uninstaller for the pending ${PRODUCTNAME} installation."
    ${EndIf}
  ${Else}
    ReadRegStr $3 HKLM "${UNINSTKEY}" "DisplayVersion"
    ; The synchronous front end verified a matching version before dispatch.
    ; Recheck it under the maintenance lock. A direct uninstaller can also
    ; retry the final cleanup after ARP registration was already removed.
    ${If} $3 == ""
      ${GetOptions} $CMDLINE "/CHECKPACKAGEVERSION" $4
      ${IfNot} ${Errors}
        !insertmacro FailMaintenance "The registered installation disappeared before full removal."
      ${EndIf}
    ${EndIf}
    ${If} $3 != ""
    ${AndIf} $3 != "${VERSION}"
      !insertmacro FailMaintenance "Use the uninstaller for the registered ${PRODUCTNAME} version."
    ${EndIf}
  ${EndIf}
FunctionEnd

Section Uninstall
  !insertmacro LockChannelMaintenance
  Call un.CheckRegisteredInstallDirectory
  !insertmacro VerifyPackagePaths "remove"
  !insertmacro CheckApplicationFileAvailable "$INSTDIR" "fail"
  !insertmacro UninstallAbysseService
  !insertmacro CleanUninstallProfile
  !insertmacro UiStage ${UI_STAGE_FILES}

  !ifmacrodef NSIS_HOOK_PREUNINSTALL
    !insertmacro NSIS_HOOK_PREUNINSTALL
  !endif

  !insertmacro SetContext

  !insertmacro DeleteProductFile "$INSTDIR\uninstall.pending"
  !insertmacro UiStep 1500
  !insertmacro DeleteProductFile "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro UiStep 3000
  {{#each resources}}
    !if "{{this.[1]}}" != "resources\abysse-service-install.exe"
      !insertmacro DeleteProductFile "$INSTDIR\\{{this.[1]}}"
    !endif
  {{/each}}
  {{#each binaries}}
    !insertmacro DeleteProductFile "$INSTDIR\\{{this}}"
  {{/each}}
  !insertmacro UiStep 8500
  !insertmacro DeleteProductFile "$INSTDIR\abysse-mihomo.old"
  !insertmacro DeleteProductFile "$INSTDIR\abysse-mihomo-alpha.old"

  ; Delete app associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
      !insertmacro APP_UNASSOCIATE "{{ext}}" "{{or association.name ext}}"
    {{/each}}
  {{/each}}

  ; Delete deep links
  {{#each deep_link_protocols as |protocol| ~}}
    ReadRegStr $R7 SHCTX "Software\Classes\\{{protocol}}\shell\open\command" ""
    ${If} $R7 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      DeleteRegKey SHCTX "Software\Classes\\{{protocol}}"
    ${EndIf}
  {{/each}}

  ${If} $PersonalCleanupStatus == 0
    !insertmacro DeleteAppUserModelId
  ${EndIf}

  ; Remove start menu shortcut
  !insertmacro MUI_STARTMENU_GETFOLDER Application $AppStartMenuFolder
  !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $0
  ${If} $0 = 1
    ${If} $PersonalCleanupStatus == 0
      !insertmacro UnpinShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
    ${EndIf}
    Delete "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
    RMDir "$SMPROGRAMS\$AppStartMenuFolder"
  ${EndIf}
  !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $0
  ${If} $0 = 1
    ${If} $PersonalCleanupStatus == 0
      !insertmacro UnpinShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}
    Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  ${EndIf}

  ; Remove desktop shortcuts
  !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $0
  ${If} $0 = 1
    ${If} $PersonalCleanupStatus == 0
      !insertmacro UnpinShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
    Delete "$DESKTOP\${PRODUCTNAME}.lnk"
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTUNINSTALL
    !insertmacro NSIS_HOOK_POSTUNINSTALL
  !endif

  !insertmacro SetContext
  ; ARP must still be usable if another file or the registry cannot be removed.
  ; After deregistration, uninstall.exe remains the direct recovery entry.
  Call un.RemoveUninstallMenuShortcut
  !insertmacro DeleteProductRegistration
  !insertmacro DeletePackageRegValue 0x80000002 "${MANUPRODUCTKEY}" "PendingInstall"
  !insertmacro DeleteProductFile "$INSTDIR\resources\abysse-service-install.exe"
  !insertmacro DeleteProductFile "$INSTDIR\uninstall.exe"
  {{#each resources_ancestors}}
    RMDir "$INSTDIR\\{{this}}"
  {{/each}}
  RMDir "$INSTDIR"
  !insertmacro UiStep 9300
  ${If} $DeleteAppDataCheckboxState = 1
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"
  ${EndIf}

  ${If} $PersonalCleanupStatus == 20
    DetailPrint "$(profilePreserved)"
    ${IfNot} ${Silent}
    ${AndIf} $PassiveMode != 1
      MessageBox MB_OK|MB_ICONINFORMATION "$(profilePreserved)" /SD IDOK
    ${EndIf}
  ${ElseIf} $PersonalCleanupStatus == 21
    DetailPrint "$PersonalCleanupNote"
    ${IfNot} ${Silent}
    ${AndIf} $PassiveMode != 1
      MessageBox MB_OK|MB_ICONEXCLAMATION "$PersonalCleanupNote" /SD IDOK
    ${EndIf}
  ${EndIf}
  ${If} $PassiveMode = 1
    SetAutoClose true
  ${EndIf}
  SetErrorLevel $PersonalCleanupStatus
SectionEnd

Function Skip
  Abort
FunctionEnd

Function SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd
Function un.SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd

; A shortcut that started the application from the former directory follows the installation in
; every mode. It is written anew, not retargeted: the old link also starts in that directory.
; Sets $R0 to 1 when it did so.
!macro FollowFormerShortcut Link
  ${If} $FormerInstallDir != ""
    !insertmacro IsShortcutTarget "${Link}" "$FormerInstallDir\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      CreateShortcut "${Link}" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "${Link}"
      StrCpy $R0 1
    ${EndIf}
  ${EndIf}
!macroend

Function CreateUninstallMenuShortcut
  ; The link of a former directory starts a helper that is no longer there.
  ${If} $FormerInstallDir != ""
    Delete "${UNINSTALL_MENU_LINK}"
  ${EndIf}
  ${If} $NoShortcutMode = 1
  ${OrIf} ${FileExists} "${UNINSTALL_MENU_LINK}"
    Return
  ${EndIf}
  ; Publish without replacing an existing common shortcut, including a collision
  ; between the existence check and publication. Keep its source in protected staging.
  !insertmacro CreateMaintenanceDirectory
  StrCpy $R9 $OUTDIR
  SetOutPath "$INSTDIR"
  ClearErrors
  CreateShortcut "$MaintenanceDir\remove.lnk" "$INSTDIR\resources\abysse-service-install.exe" "--launch-product-uninstall" "$INSTDIR\${MAINBINARYNAME}.exe"
  ${If} ${Errors}
    StrCpy $1 "unable to create shortcut"
  ${Else}
    System::Call 'kernel32::CopyFileW(w "$MaintenanceDir\remove.lnk", w "${UNINSTALL_MENU_LINK}", i 1) i.r0 ?e'
    Pop $1
    ${If} $0 != 0
    ${OrIf} $1 == 80
    ${OrIf} $1 == 183
      StrCpy $1 0
    ${EndIf}
  ${EndIf}
  Delete "$MaintenanceDir\remove.lnk"
  !insertmacro RemoveMaintenanceDirectory
  SetOutPath "$R9"
  ${If} $1 != 0
    !insertmacro FailMaintenance "Could not create the common uninstall shortcut ($1). Retry this installer."
  ${EndIf}
FunctionEnd

; Only administrators write the common Start menu, and the name belongs to this channel. Reading the
; link back to confirm its target left it behind on real systems.
Function un.RemoveUninstallMenuShortcut
  !insertmacro DeleteProductFile "${UNINSTALL_MENU_LINK}"
FunctionEnd

Function CreateOrUpdateStartMenuShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  StrCpy $R0 0

  !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}
  !if "${STARTMENUFOLDER}" != ""
    !insertmacro FollowFormerShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
  !endif
  !insertmacro FollowFormerShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"

  ${If} $R0 = 1
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ${If} $UpdateMode = 1
  ${OrIf} $NoShortcutMode = 1
    Return
  ${EndIf}

  !if "${STARTMENUFOLDER}" != ""
    CreateDirectory "$SMPROGRAMS\$AppStartMenuFolder"
    CreateShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
  !else
    CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  !endif
FunctionEnd

Function CreateOrUpdateDesktopShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Return
  ${EndIf}
  StrCpy $R0 0
  !insertmacro FollowFormerShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
  ${If} $R0 = 1
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ${If} $UpdateMode = 1
  ${OrIf} $NoShortcutMode = 1
  ${OrIf} $UiNoDesktop = 1
    Return
  ${EndIf}

  CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
FunctionEnd
