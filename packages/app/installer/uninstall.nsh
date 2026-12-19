; Included by electron-builder (nsis.include). On an uninstall, but not when an update replaces the app,
; ask whether to delete the cat's data too. A silent uninstall keeps the data.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION "Also delete your cat, friends and settings?$\r$\n$\r$\nThey are stored in $APPDATA\Stray." /SD IDNO IDNO keepStrayData
    RMDir /r "$APPDATA\Stray"
    keepStrayData:
  ${endIf}
!macroend
