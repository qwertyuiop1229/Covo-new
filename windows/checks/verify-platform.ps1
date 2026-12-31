# Collect only version numbers, test outcomes, timings and build identifiers.
param([ValidateRange(0,1100)][int]$SoakSeconds=0,[switch]$InteractiveBanner,[switch]$InteractiveGoogle)
$ErrorActionPreference='Stop'
$build=Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$report=[ordered]@{
    schema=1
    startedUtc=[DateTime]::UtcNow.ToString('o')
    osBuild="$($build.CurrentBuildNumber).$($build.UBR)"
    release=[string]$build.DisplayVersion
    architecture=$env:PROCESSOR_ARCHITECTURE
    webview2=$null
    manifest=(Get-FileHash -LiteralPath "$PSScriptRoot\files.sha256").Hash
    soakSeconds=$SoakSeconds
    platform='not-run'
    protocol='not-run'
    bannerClick='not-run'
    physicalSleep='not-run'
    googleOAuth='not-run'
    googleLogin='not-run'
    multiPC='not-run'
    windowsSignIn='not-run'
}
$client='Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
foreach($hive in 'LocalMachine','CurrentUser'){
    $root=[Microsoft.Win32.RegistryKey]::OpenBaseKey($hive,'Registry32')
    try{
        $key=$root.OpenSubKey($client)
        if($key){
            try{
                $version=$key.GetValue('pv')
                if($version -match '^\d+(\.\d+){3}$'){$report.webview2=$version;break}
            }finally{$key.Dispose()}
        }
    }finally{$root.Dispose()}
}
$file=Join-Path $PSScriptRoot ('Covo-result-'+[DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff')+'.json')
try{
    $report.platform='failed'
    & "$PSScriptRoot\platform.ps1" -SoakSeconds $SoakSeconds
    $report.platform='passed'
    $report.protocol='failed'
    & "$PSScriptRoot\banner.ps1" -ProtocolOnly
    $report.protocol='passed'
    if($InteractiveGoogle){
        $report.googleOAuth='failed'
        Write-Output 'Choose your Google account in the default browser. Return here after authorization.'
        $prior=$env:COVO_INTERACTIVE_GOOGLE
        try{
            $env:COVO_INTERACTIVE_GOOGLE='1'
            $result=& "$PSScriptRoot\CovoChecks.exe" --exact google::tests::browser_oauth --ignored --nocapture | Out-String -Stream
            if($LASTEXITCODE -ne 0 -or $result -notcontains 'COVO_GOOGLE_OAUTH_OK'){throw 'Google authorization did not complete'}
            $report.googleOAuth='passed'
        }catch{Write-Warning 'Google OAuth check failed or was cancelled'}finally{$env:COVO_INTERACTIVE_GOOGLE=$prior}
    }
    if($InteractiveBanner){
        Write-Output 'Click the Covo test banner when it appears.'
        $report.bannerClick='failed'
        & "$PSScriptRoot\banner.ps1"
        $report.bannerClick='passed'
    }
    if($report.googleOAuth -eq 'failed'){throw 'Google authorization did not complete'}
}finally{
    $report.finishedUtc=[DateTime]::UtcNow.ToString('o')
    $report|ConvertTo-Json|Set-Content -LiteralPath $file -Encoding UTF8
    Write-Output "Local report: $file"
}
