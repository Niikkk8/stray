; Included by electron-builder (nsis.include). On an uninstall, but not when an update replaces the app,
; ask whether to delete the cat's data too. No is the default button: pressing Enter must not lose friends. A silent uninstall keeps the data.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Delete your cat as well?$\r$\n$\r$\nNo keeps your cat, friends, messages and settings in $APPDATA\Stray, so a new install picks up where you left off.$\r$\n$\r$\nYes deletes them from this computer. Your friends then only come back with your recovery key." /SD IDNO IDNO keepStrayData
    RMDir /r "$APPDATA\Stray"
    keepStrayData:
    ; the updater's folder: the installer's copy of itself and a downloaded update
    !searchreplace STRAY_UPDATER_DIR "${APP_INSTALLER_STORE_FILE}" "\installer.exe" ""
    RMDir /r "$LOCALAPPDATA\${STRAY_UPDATER_DIR}"
  ${endIf}
!macroend
