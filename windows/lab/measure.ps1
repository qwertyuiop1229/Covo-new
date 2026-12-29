# Measure private working sets of just this temporary install and its descendants.
function Measure-CovoLabProcess([Diagnostics.Process]$App,[string]$Report,[Diagnostics.Stopwatch]$Timer){
  $samples=@{}
  $cpu=@{}
  $first=$null
  while(!$App.HasExited -and $Timer.Elapsed.TotalSeconds -lt 35){
    Start-Sleep -Milliseconds 60
    if(!(Test-Path -LiteralPath $Report)){continue}
    try{$data=Get-Content -LiteralPath $Report -Raw | ConvertFrom-Json}catch{continue}
    if(!$data.stage -or $samples.ContainsKey($data.stage) -or $data.stage -notin 'single','nine','overlay','tray'){continue}
    if($null -eq $first){$first=$Timer.ElapsedMilliseconds}
    Start-Sleep -Milliseconds 450
    $all=Get-CimInstance Win32_PerfRawData_PerfProc_Process -Property IDProcess,CreatingProcessID,WorkingSetPrivate,PercentProcessorTime
    $ids=@($App.Id)
    do{
      $children=@($all | Where-Object { $_.CreatingProcessID -in $ids -and $_.IDProcess -notin $ids } | ForEach-Object {$_.IDProcess})
      $ids+=$children
    }while($children.Count)
    $procs=$all | Where-Object { $_.IDProcess -in $ids }
    $memory=($procs | Measure-Object -Sum WorkingSetPrivate).Sum
    if(!$memory){continue}
    $ticks=($all|Where-Object {$_.IDProcess -in $ids}|ForEach-Object { [long]$_.PercentProcessorTime }|Measure-Object -Sum).Sum
    $samples[$data.stage]=[Math]::Round($memory/1MB,1)
    $cpu[$data.stage]=[Math]::Round($ticks/10000)
  }
  [pscustomobject]@{firstReportMs=$first;privateMiB=$samples;processCpuMs=$cpu}|ConvertTo-Json -Compress
  if($samples.Count -ne 4){Write-Warning "Incomplete performance sample"}
}
