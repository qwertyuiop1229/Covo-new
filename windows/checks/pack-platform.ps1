param([string]$ClientFile)
$ErrorActionPreference='Stop'
$priorId=$env:COVO_GOOGLE_DESKTOP_ID
$priorSecret=$env:COVO_GOOGLE_DESKTOP_SECRET
if($ClientFile){
    & "$PSScriptRoot/build-candidate.ps1" -ClientFile $ClientFile -ValidateOnly | Out-Null
    $client=([IO.File]::ReadAllText((Resolve-Path -LiteralPath $ClientFile).Path)|ConvertFrom-Json).installed
}
$tools=Join-Path $env:LOCALAPPDATA 'Covo-dev-tools'
$env:CARGO_TARGET_DIR=Join-Path $tools 'windows54-target'
$lab=Join-Path $tools 'windows54-setup/lab'
$dest=Join-Path $tools ('windows54-platform-'+[Guid]::NewGuid().ToString('N'))
Push-Location (Join-Path $PSScriptRoot '../app')
try{
    try{
        if($ClientFile){
            $env:COVO_GOOGLE_DESKTOP_ID=$client.client_id
            $env:COVO_GOOGLE_DESKTOP_SECRET=$client.client_secret
        }
        $format=(Get-Content "$tools/windows54-setup/package/windows.release")[1]
        if($format -notin @('covo.windows.x64.beta.v1','covo.windows.x64.stable.v1')){throw 'Build the matching candidate first'}
        $channelArgs=@()
        if($format -eq 'covo.windows.x64.beta.v1'){$channelArgs=@('--features','beta')}
        $rows=& cargo test @channelArgs --locked --release --no-run --message-format=json
    }finally{
        $env:COVO_GOOGLE_DESKTOP_ID=$priorId
        $env:COVO_GOOGLE_DESKTOP_SECRET=$priorSecret
    }
    if($LASTEXITCODE){throw 'Test compilation failed'}
    $checks=@($rows|ForEach-Object{$_|ConvertFrom-Json}|Where-Object {$_.executable -and $_.profile.test -and $_.target.name -eq 'covo-desktop'})
    if($checks.Count -ne 1){throw 'Missing native test program'}
    [IO.Directory]::CreateDirectory($dest)|Out-Null
    Copy-Item -LiteralPath $checks[0].executable -Destination "$dest\CovoChecks.exe"
    Copy-Item -LiteralPath "$env:CARGO_TARGET_DIR\release\covo-desktop.exe" -Destination $dest
    foreach($file in 'README.md','verify-platform.ps1','resident.ps1','banner.ps1','notice-history.ps1','platform.ps1'){Copy-Item -LiteralPath "$PSScriptRoot\$file" -Destination $dest}
    if((Get-Content "$lab/0.1.1.release")[1] -ne $format){throw 'Lab channel mismatch'}
    foreach($file in 'CovoSetup.exe','0.1.1.release','0.1.2.release','0.1.1.gz','0.1.2.gz','manager-test.exe'){Copy-Item -LiteralPath "$lab\$file" -Destination $dest}
    $items=Get-ChildItem -LiteralPath $dest -File
    $items|ForEach-Object{(Get-FileHash -LiteralPath $_.FullName).Hash+' '+$_.Name}|Set-Content -LiteralPath "$dest\files.sha256" -Encoding ASCII
    Compress-Archive -Path "$dest\*" -DestinationPath "$dest.zip"
    Write-Output $dest
}finally{Pop-Location}
