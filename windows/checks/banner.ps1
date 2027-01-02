# Interactive isolated Windows protocol check. Never replace an existing association.
param([switch]$ProtocolOnly)
$ErrorActionPreference='Stop'
$exe=(Resolve-Path -LiteralPath "$PSScriptRoot\covo-desktop.exe").Path
$runner=(Resolve-Path -LiteralPath "$PSScriptRoot\CovoChecks.exe").Path
$protocol=if((Get-Content -LiteralPath "$PSScriptRoot/0.1.1.release")[1] -eq 'covo.windows.x64.stable.v1'){'covo-stable'}else{'covo'}
$otherFolder=if($protocol -eq 'covo-stable'){'Covo'}else{'Covo Stable'}
$otherRoot=Join-Path $env:LOCALAPPDATA "Programs\$otherFolder\versions\"
foreach($process in Get-Process -Name 'covo-desktop','CovoDesktop' -ErrorAction SilentlyContinue){
    if(!$process.Path -or !$process.Path.StartsWith($otherRoot,[StringComparison]::OrdinalIgnoreCase)){
        throw 'Another instance of this channel or an unknown build is running'
    }
}
$scheme="HKCU:\Software\Classes\$protocol"
$toast='HKCU:\Software\Classes\AppUserModelId\dev.covo.test.banner.'+$PID
if((Test-Path "Registry::HKEY_CLASSES_ROOT\$protocol") -or (Test-Path $scheme) -or (Test-Path $toast) -or
   (Test-Path "HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\$protocol\UserChoice")){throw 'Existing registration, skipping'}
$command='"'+$exe+'" "%1"'
$env:COVO_TEST_PID=[string]$PID
$env:COVO_TEST_SOAK='1'
$first=Start-Process -FilePath $exe -ArgumentList '--verify-resident' -WindowStyle Hidden -PassThru
Remove-Item Env:\COVO_TEST_SOAK
try{
    Start-Sleep -Seconds 4
    if($first.HasExited){throw 'No test resident'}
    New-Item -Path $toast -Value 'Covo banner check' | Out-Null
    try{
        New-ItemProperty -LiteralPath $toast -Name DisplayName -Value 'Covo banner check' | Out-Null
        New-Item -Path $scheme -Value 'URL:Covo banner check' | Out-Null
        try{
            New-ItemProperty -LiteralPath $scheme -Name 'URL Protocol' -Value '' | Out-Null
            foreach($suffix in 'shell','shell\open','shell\open\command'){
                New-Item -Path "$scheme\$suffix" | Out-Null
            }
            Set-Item -LiteralPath "$scheme\shell\open\command" -Value $command
            if($ProtocolOnly){$env:COVO_TEST_URI_ONLY='1'}else{Remove-Item Env:\COVO_TEST_URI_ONLY -ErrorAction SilentlyContinue}
            & $runner banner_activation --ignored --nocapture | Out-Host
            if ($LASTEXITCODE -ne 0){throw 'Windows notification test failed'}
            if($ProtocolOnly){
                Start-Process -FilePath "${protocol}://notice/CovoTest12345678" -WindowStyle Hidden
            }
            Start-Sleep -Seconds 2
            $second=Start-Process -FilePath $exe -ArgumentList '--verify-resident' -WindowStyle Hidden -PassThru
            if(!$second.WaitForExit(8000) -or $second.ExitCode -ne 0){throw 'Verifier failed'}
            if(!$first.WaitForExit(10000) -or $first.ExitCode -ne 10){throw "Test tag was not delivered ($($first.ExitCode))"}
            Write-Output "Windows URI reached the resident once, restore and exit passed. ProtocolOnly=$ProtocolOnly"
        }finally{
            if((Get-Item -LiteralPath $scheme).GetValue('') -eq 'URL:Covo banner check'){
                foreach($suffix in '\shell\open\command','\shell\open','\shell',''){
                    $path=$scheme+$suffix
                    if(Test-Path -LiteralPath $path){
                        $key=Get-Item -LiteralPath $path
                        if($key.SubKeyCount -eq 0 -and ($suffix -ne '\shell\open\command' -or $key.GetValue('') -eq $command)){
                            Remove-Item -LiteralPath $path
                        }
                    }
                }
            }
        }
    }finally{Remove-Item -LiteralPath $toast}
}finally{
    if(!$first.HasExited){$first.Kill();$first.WaitForExit(5000)|Out-Null}
    Remove-Item Env:\COVO_TEST_PID
}
