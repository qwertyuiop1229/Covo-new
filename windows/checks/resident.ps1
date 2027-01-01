param([Parameter(Mandatory=$true)][string]$Exe,[ValidateRange(0,1100)][int]$SoakSeconds=0)
$ErrorActionPreference = 'Stop'
$Exe = (Resolve-Path -LiteralPath $Exe).Path
if (Get-Process -Name 'covo-desktop' -ErrorAction SilentlyContinue) {throw 'Close the existing test app first.'}
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$protocol=if((Get-Content -LiteralPath "$PSScriptRoot/0.1.1.release")[1] -eq 'covo.windows.x64.stable.v1'){'covo-stable'}else{'covo'}
$runName=if($protocol -eq 'covo-stable'){'CovoStable'}else{'CovoDesktop'}
function Get-CovoStartupValue {
    (Get-ItemProperty -LiteralPath $run -Name $runName -ErrorAction SilentlyContinue).$runName
}
$before = Get-CovoStartupValue
if($SoakSeconds){$env:COVO_TEST_SOAK='1'}
$first = Start-Process -FilePath $Exe -ArgumentList '--verify-resident' -WindowStyle Hidden -PassThru
Start-Sleep -Seconds 4
if($SoakSeconds){
    Remove-Item Env:\COVO_TEST_SOAK
    $first.Refresh()
    $cpu=$first.TotalProcessorTime
    $memory=$first.PrivateMemorySize64
    Start-Sleep -Seconds $SoakSeconds
    $first.Refresh()
    if($first.HasExited){throw 'Tray process ended during soak'}
    Write-Output "Native host after $SoakSeconds s: CPU delta $(($first.TotalProcessorTime-$cpu).TotalMilliseconds) ms, private $memory -> $($first.PrivateMemorySize64) B (WebView subprocesses excluded)"
}
if ($first.HasExited) {throw "No resident process $($first.ExitCode)"}
$notice = Start-Process -FilePath $Exe -ArgumentList "${protocol}://notice/CovoTest12345678" -WindowStyle Hidden -PassThru
if (!$notice.WaitForExit(8000) -or $notice.ExitCode -ne 0) {throw "Protocol instance $($notice.ExitCode)"}
$second = Start-Process -FilePath $Exe -ArgumentList '--verify-resident' -WindowStyle Hidden -PassThru
if (!$second.WaitForExit(8000) -or $second.ExitCode -ne 0) {throw "Duplicate instance $($second.ExitCode)"}
if (!$first.WaitForExit(12000) -or $first.ExitCode -ne 10) {throw "Tray lifecycle $($first.ExitCode)"}
if ((Get-CovoStartupValue) -ne $before) {throw 'Unexpected startup registration'}
Write-Output 'Single instance, notification protocol, hidden launch, restore, close to tray, exit and unchanged startup preference passed'
