; Blattwerk: PDF-Verknuepfung nur als Eintrag unter "Oeffnen mit" anmelden.
; Die Standard-App fuer PDFs wird bewusst nicht veraendert.
!macro customInstall
  WriteRegNone SHELL_CONTEXT "Software\Classes\.pdf\OpenWithProgids" "Blattwerk.PDF"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Blattwerk.PDF" "" "PDF-Dokument"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Blattwerk.PDF\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Blattwerk.PDF\shell" "" "open"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Blattwerk.PDF\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'
!macroend

!macro customUnInstall
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.pdf\OpenWithProgids" "Blattwerk.PDF"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\Blattwerk.PDF"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'
!macroend
