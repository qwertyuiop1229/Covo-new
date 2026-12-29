# Disposable per-user test install. Refuse to overwrite pre-existing files or app registrations.
param([Parameter(Mandatory)][string]$Binary,[switch]$Bench,[ValidateRange(1,5)][int]$Repeats=1)
. (Join-Path $PSScriptRoot "measure.ps1")
$ErrorActionPreference='Stop'
$Binary=(Resolve-Path -LiteralPath $Binary).Path
$folder=Join-Path $env:LOCALAPPDATA 'CovoLab54Electron'
$registration='HKCU:\Software\Classes\AppUserModelId\dev.covo.lab.electron'
$exe=Join-Path $folder 'electron.exe'
if((Test-Path -LiteralPath $folder) -or (Test-Path -LiteralPath $registration)){throw 'Existing test installation'}
New-Item -Path $folder -ItemType Directory | Out-Null
$installed=$false
try {
  $dist=Join-Path $PSScriptRoot 'electron/node_modules/electron/dist'
  foreach($file in Get-ChildItem -LiteralPath $dist){Copy-Item -LiteralPath $file.FullName -Destination $folder -Recurse}
  $appdir=Join-Path $folder 'resources/app'
  New-Item -Path $appdir -ItemType Directory | Out-Null
  Copy-Item -LiteralPath $Binary -Destination $appdir
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'common') -Destination $appdir -Recurse
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '../../public/favicon.ico') -Destination $appdir
  foreach($f in 'main.cjs','bench.cjs','preload.cjs','package.json'){
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot "electron/$f") -Destination $appdir
  }
  Write-Output ((Get-ChildItem -LiteralPath $folder -File -Recurse | Measure-Object Length -Sum).Sum)
  New-Item -Path $registration | Out-Null
  $installed=$true
  New-ItemProperty -LiteralPath $registration -Name 'DisplayName' -Value 'Covo Electron Lab' | Out-Null
  $stages=if($Bench){@('bench')*$Repeats}else{'check','restart'}
  foreach($stage in $stages){
    $timer=[Diagnostics.Stopwatch]::StartNew()
    $app=Start-Process -FilePath $exe -ArgumentList "--lab-$stage" -WindowStyle Hidden -PassThru
    $report=Join-Path $env:TEMP "covo-electron-$stage-$($app.Id).json"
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
  $actual=(Resolve-Path -LiteralPath $folder).Path
  $expected=[System.IO.Path]::Combine([Environment]::GetFolderPath('LocalApplicationData'),'CovoLab54Electron')
  if($actual -ne $expected -or (Get-Item -LiteralPath $actual).LinkType){throw 'Unexpected lab install directory'}
  Remove-Item -LiteralPath $actual -Recurse -Force
}
