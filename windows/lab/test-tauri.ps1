# Disposable per-user test install. Refuse to overwrite pre-existing files or app registrations.
param([Parameter(Mandatory)][string]$Binary,[switch]$Bench,[ValidateRange(1,5)][int]$Repeats=1)
. (Join-Path $PSScriptRoot "measure.ps1")
$ErrorActionPreference='Stop'
$Binary=(Resolve-Path -LiteralPath $Binary).Path
$folder=Join-Path $env:LOCALAPPDATA 'CovoLab54Tauri'
$registration='HKCU:\Software\Classes\AppUserModelId\dev.covo.lab.tauri'
$exe=Join-Path $folder 'covo-tauri-lab.exe'
if((Test-Path -LiteralPath $folder) -or (Test-Path -LiteralPath $registration)){throw 'Existing test installation'}
New-Item -Path $folder -ItemType Directory | Out-Null
$installed=$false
try {
  Copy-Item -LiteralPath $Binary -Destination $exe
  New-Item -Path $registration | Out-Null
  $installed=$true
  New-ItemProperty -LiteralPath $registration -Name 'DisplayName' -Value 'Covo Tauri Lab' | Out-Null
  $stages=if($Bench){@('bench')*$Repeats}else{'check','restart'}
  foreach($stage in $stages){
    $timer=[Diagnostics.Stopwatch]::StartNew()
    $app=Start-Process -FilePath $exe -ArgumentList "--lab-$stage" -WindowStyle Hidden -PassThru
    $report=Join-Path $env:TEMP "covo-tauri-$stage-$($app.Id).json"
    if($Bench){Measure-CovoLabProcess $app $report $timer}
    if(!$app.WaitForExit(30000)){
      $app.Kill()
      $app.WaitForExit()
      throw "timeout $stage"
    }
    if(!(Test-Path -LiteralPath $report)){throw "no report $stage, exit $($app.ExitCode)"}
    $result=Get-Content -LiteralPath $report -Raw -Encoding utf8|ConvertFrom-Json
    $result|Add-Member -NotePropertyName processMs -NotePropertyValue $timer.ElapsedMilliseconds
    $result|ConvertTo-Json -Compress -Depth 5
    if(!$result.ok -or $app.ExitCode -ne 0 -or ($Bench -and $result.wakeMs -ge 2500)){throw "failed $stage"}
  }
}finally{
  if($installed){Remove-Item -LiteralPath $registration}
  if(Test-Path -LiteralPath $exe){Remove-Item -LiteralPath $exe}
  [System.IO.Directory]::Delete($folder,$false)
}
