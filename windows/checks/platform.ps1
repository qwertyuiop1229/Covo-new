param([ValidateRange(0,1100)][int]$SoakSeconds=0)
$ErrorActionPreference='Stop'
$os=Get-CimInstance Win32_OperatingSystem
Write-Output "$($os.Caption) build $($os.BuildNumber) $($os.OSArchitecture)"
if(![Environment]::Is64BitProcess){throw 'Use 64-bit PowerShell'}
Push-Location $PSScriptRoot
try{
    foreach($record in Get-Content -LiteralPath 'files.sha256'){
        $hash,$file=$record.Split(' ',2)
        if($hash -ne (Get-FileHash -LiteralPath $file).Hash){throw "Mismatched file: $file"}
    }
    $env:COVO_SETUP_LAB=[Guid]::NewGuid().ToString('N')
    try{
        & .\CovoSetup.exe --test | Out-Host
        if($LASTEXITCODE){throw 'Installation test failed'}
    }finally{Remove-Item Env:\COVO_SETUP_LAB}
    & .\notice-history.ps1 -Runner "$PSScriptRoot\CovoChecks.exe"
    & .\resident.ps1 -Exe "$PSScriptRoot\covo-desktop.exe" -SoakSeconds $SoakSeconds
    Write-Output 'Automated checks passed. Manual banner activation, real sleep, OAuth and signed production delivery are separate checks.'
}finally{Pop-Location}
