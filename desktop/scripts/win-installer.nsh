; Az electron-builder csak a KapuMail.exe folyamatot zárja be. Ha ezt kényszerrel teszi (taskkill /f), a beépített
; php.exe helyi szerver tovább fut, és zárolja a programmappát, így a frissítés vagy az eltávolítás elakad.
!include "getProcessInfo.nsh"
Var pid

!macro customCheckAppRunning
  !insertmacro _CHECK_APP_RUNNING
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "Get-Process php -ErrorAction SilentlyContinue | Where-Object { $$_.Path -like '*\kapumail\resources\php\php.exe' } | Stop-Process -Force"`
  Pop $R0
  Sleep 300
!macroend
