param([Parameter(Mandatory=$true)][string]$Exe)
$ErrorActionPreference = 'Stop'
$Exe = (Resolve-Path -LiteralPath $Exe).Path
if (Get-Process -Name 'covo-desktop' -ErrorAction SilentlyContinue) {throw 'Close the existing test app first.'}
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
function Get-CovoStartupValue {
    (Get-ItemProperty -LiteralPath $run -Name CovoDesktop -ErrorAction SilentlyContinue).CovoDesktop
}
$before = Get-CovoStartupValue
$first = Start-Process -FilePath $Exe -ArgumentList '--verify-resident' -WindowStyle Hidden -PassThru
Start-Sleep -Seconds 4
if ($first.HasExited) {throw "No resident process $($first.ExitCode)"}
$notice = Start-Process -FilePath $Exe -ArgumentList 'covo://notice/CovoTest12345678' -WindowStyle Hidden -PassThru
if (!$notice.WaitForExit(8000) -or $notice.ExitCode -ne 0) {throw "Protocol instance $($notice.ExitCode)"}
$second = Start-Process -FilePath $Exe -ArgumentList '--verify-resident' -WindowStyle Hidden -PassThru
if (!$second.WaitForExit(8000) -or $second.ExitCode -ne 0) {throw "Duplicate instance $($second.ExitCode)"}
if (!$first.WaitForExit(12000) -or $first.ExitCode -ne 10) {throw "Tray lifecycle $($first.ExitCode)"}
if ((Get-CovoStartupValue) -ne $before) {throw 'Unexpected startup registration'}
Write-Output 'Single instance, notification protocol, hidden launch, restore, close to tray, exit and unchanged startup preference passed'
