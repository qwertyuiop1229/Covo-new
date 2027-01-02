# Offline cross-check of sealed candidates, independent of the last Cargo build.
param([Parameter(Mandatory=$true)][string]$Stable,[Parameter(Mandatory=$true)][string]$Beta)
$ErrorActionPreference='Stop'
$keys=Get-Content (Join-Path $PSScriptRoot '../setup/update-public.txt')
function Test-CovoChannel([string]$folder,[string]$channel) {
    $raw=[IO.File]::ReadAllText((Join-Path $folder 'windows.release'))
    $lines=$raw.Split([char]10)
    if($lines.Count -ne 9 -or $lines[1] -cne "covo.windows.x64.$channel.v1"){throw "Unexpected channel for $channel"}
    $signed=[Text.Encoding]::ASCII.GetBytes($raw.Substring($raw.IndexOf([char]10)+1))
    $verified=$false
    foreach($item in $keys){
        $key=[Security.Cryptography.CngKey]::Import([Convert]::FromBase64String($item),[Security.Cryptography.CngKeyBlobFormat]::GenericPublicBlob)
        $rsa=[Security.Cryptography.RSACng]::new($key)
        try{
            if($rsa.VerifyData($signed,[Convert]::FromBase64String($lines[0]),[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pss)){
                $verified=$true
                break
            }
        }finally{$rsa.Dispose();$key.Dispose()}
    }
    if(!$verified){throw "Unverified $channel manifest"}
    $exe=Join-Path $folder 'CovoSetup.exe'
    $app=Join-Path $folder 'app.gz'
    if((Get-FileHash -LiteralPath $app).Hash -ne $lines[5] -or
        (Get-FileHash -LiteralPath (Join-Path $folder 'Covo.exe')).Hash -ne $lines[8]){throw "$channel package mismatch"}
    $stream=[IO.File]::OpenRead($app)
    $gzip=[IO.Compression.GZipStream]::new($stream,[IO.Compression.CompressionMode]::Decompress)
    $sha=[Security.Cryptography.SHA256]::Create()
    try{
        if([BitConverter]::ToString($sha.ComputeHash($gzip)).Replace('-','') -ne $lines[6]){throw "$channel executable mismatch"}
    }finally{$sha.Dispose();$gzip.Dispose();$stream.Dispose()}
    # A version number alone cannot distinguish two builds of the same release.
    # Check the embedded payload against the exact files in this candidate.
    $setup=[Reflection.Assembly]::Load([IO.File]::ReadAllBytes($exe))
    if($setup.GetName().Version.ToString(3) -cne $lines[2]){throw "$channel installer version mismatch"}
    $expected=@{
        release=(Get-FileHash -LiteralPath (Join-Path $folder 'windows.release')).Hash
        app=$lines[5]
        launcher=$lines[8]
        trust=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot '../setup/update-public.txt')).Hash
    }
    foreach($name in $expected.Keys){
        $resource=$setup.GetManifestResourceStream($name)
        if(!$resource){throw "$channel installer missing $name"}
        try{
            if((Get-FileHash -InputStream $resource -Algorithm SHA256).Hash -ne $expected[$name]){
                throw "$channel installer $name mismatch"
            }
        }finally{$resource.Dispose()}
    }
    return @{Version=$lines[2];Native=$lines[6];Launcher=$lines[8];Installer=(Get-FileHash -LiteralPath $exe).Hash}
}
$stableBuild=Test-CovoChannel $Stable 'stable'
$betaBuild=Test-CovoChannel $Beta 'beta'
foreach($field in 'Native','Launcher','Installer'){
    if($stableBuild[$field] -eq $betaBuild[$field]){throw "Shared $field across channels"}
}
$worker=[IO.File]::ReadAllText((Join-Path $PSScriptRoot '../../chat-lab/windows-beta.mjs'))
if(!$worker.Contains("version='$($betaBuild.Version)'") -or !$worker.Contains("digest='$($betaBuild.Installer.ToLowerInvariant())'")){
    throw 'Beta approval targets a different installer'
}
Write-Output "Verified separate signed channels, apps, launchers and beta authorization for stable $($stableBuild.Version), beta $($betaBuild.Version)"
