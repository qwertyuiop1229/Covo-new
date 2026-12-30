param([switch]$Reserve)
$ErrorActionPreference='Stop'
$dir=Join-Path $env:LOCALAPPDATA 'Covo-dev-tools/windows54-setup/package'
$installer=Join-Path $dir 'CovoSetup.exe'
$assembly=[Reflection.Assembly]::LoadFile($installer)
function Read-CovoResource([string]$name) {
    $stream=$assembly.GetManifestResourceStream($name)
    $copy=[IO.MemoryStream]::new()
    try{$stream.CopyTo($copy);return ,$copy.ToArray()}finally{$stream.Dispose();$copy.Dispose()}
}
function Get-CovoDigest([byte[]]$data) {
    $sha=[Security.Cryptography.SHA256]::Create()
    try{return [BitConverter]::ToString($sha.ComputeHash($data)).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
}
foreach($asset in @{'app'='app.gz';'launcher'='Covo.exe';'release'='windows.release';'icon'='apple-touch-icon.png';'mark'='covo-splash-mark.png'}.GetEnumerator()){
    $base=if($asset.Value.EndsWith('.png')){Join-Path $PSScriptRoot '../../public'}else{$dir}
    if((Get-CovoDigest (Read-CovoResource $asset.Key)) -ne (Get-FileHash (Join-Path $base $asset.Value)).Hash){throw $asset.Key}
}
$raw=[IO.File]::ReadAllText((Join-Path $dir 'windows.release'))
$lines=$raw.Split([char]10)
$version=(Get-Content (Join-Path $PSScriptRoot '../app/tauri.conf.json') -Raw|ConvertFrom-Json).version
if($lines[2] -ne $version -or $assembly.GetName().Version.ToString(3) -ne $version){throw 'version mismatch'}
$keys=Get-Content (Join-Path $PSScriptRoot '../setup/update-public.txt')
$key=[Security.Cryptography.CngKey]::Import([Convert]::FromBase64String($keys[[int]$Reserve.IsPresent]),[Security.Cryptography.CngKeyBlobFormat]::GenericPublicBlob)
$rsa=[Security.Cryptography.RSACng]::new($key)
try{
    if(!$rsa.VerifyData([Text.Encoding]::ASCII.GetBytes($raw.Substring($raw.IndexOf([char]10)+1)),[Convert]::FromBase64String($lines[0]),[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pss)){throw 'signature mismatch'}
}finally{$rsa.Dispose();$key.Dispose()}
if($lines[5] -ne (Get-CovoDigest (Read-CovoResource 'app')) -or $lines[8] -ne (Get-CovoDigest (Read-CovoResource 'launcher'))){throw 'signed hashes'}
if($lines[6] -ne (Get-FileHash (Join-Path $env:LOCALAPPDATA 'Covo-dev-tools/windows54-target/release/covo-desktop.exe')).Hash){throw 'app mismatch'}
Write-Output "Verified embedded files and release signature for $version"
Get-FileHash $installer | Select-Object -ExpandProperty Hash
