param([switch]$Beta,[switch]$Reserve,[string]$Candidate,[switch]$Public,[switch]$RequireGoogle)
$ErrorActionPreference='Stop'
$dir=Join-Path $env:LOCALAPPDATA 'Covo-dev-tools/windows54-setup/package'
$installer=Join-Path $dir 'CovoSetup.exe'
$assembly=[Reflection.Assembly]::Load([IO.File]::ReadAllBytes($installer))
function Test-CovoTargetFramework($file) {
    $target=[Reflection.Assembly]::Load([IO.File]::ReadAllBytes($file)).GetCustomAttributesData() |
        Where-Object { $_.AttributeType.FullName -eq 'System.Runtime.Versioning.TargetFrameworkAttribute' }
    if(!$target -or $target.ConstructorArguments[0].Value -ne '.NETFramework,Version=v4.8'){
        throw 'Missing setup TLS runtime policy'
    }
}
Test-CovoTargetFramework $installer
Test-CovoTargetFramework (Join-Path $dir 'Covo.exe')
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
if($Public -and $Beta){throw 'Private beta cannot use the public release channel'}
$format=if($Beta){'covo.windows.x64.beta.v1'}else{'covo.windows.x64.stable.v1'}
if($lines.Count -ne 9 -or $lines[1] -cne $format -or $lines[7] -ne '1' -or
   [version]$lines[3] -gt [version]$version -or $raw.Length -gt 4096){throw 'manifest format'}
$packed=Read-CovoResource 'app'
if($packed.Length -ne [int]$lines[4] -or $packed.Length -gt 64000000 -or
   (Get-Item (Join-Path $dir 'Covo.exe')).Length -gt 4000000){throw 'update size'}
if((Get-CovoDigest (Read-CovoResource 'trust')) -ne (Get-FileHash (Join-Path $PSScriptRoot '../setup/update-public.txt')).Hash){throw 'trust mismatch'}
$source=[IO.MemoryStream]::new($packed)
$gzip=[IO.Compression.GZipStream]::new($source,[IO.Compression.CompressionMode]::Decompress)
$hash=[Security.Cryptography.SHA256]::Create()
try{
    if([BitConverter]::ToString($hash.ComputeHash($gzip)).Replace('-','') -ne $lines[6]){throw 'expanded binary'}
}finally{$hash.Dispose();$gzip.Dispose();$source.Dispose()}
$files='CovoSetup.exe','Covo.exe','app.gz','windows.release'
if($Candidate){
    $items=@(Get-ChildItem -LiteralPath $Candidate -Force)
    if($items.Count -ne $files.Count){throw 'unexpected release contents'}
    foreach($name in $files){
        $expected=(Get-FileHash -LiteralPath (Join-Path $dir $name)).Hash
        if((Get-FileHash -LiteralPath (Join-Path $Candidate $name)).Hash -ne $expected){throw "candidate mismatch: $name"}
    }
}
if($RequireGoogle -or $Public){
    $native=Join-Path $env:LOCALAPPDATA 'Covo-dev-tools/windows54-target/release/covo-desktop.exe'
    $check=Start-Process -FilePath $native -ArgumentList '--check-google-client' -WindowStyle Hidden -PassThru
    if(!$check.WaitForExit(5000) -or $check.ExitCode -ne 0){throw 'Google desktop client missing from release build'}
}
if($Public){
    if(!$Candidate){throw 'Specify the verified candidate directory'}
    $url='https://github.com/qwertyuiop1229/Covo-new/releases/'
    $client=[Net.WebClient]::new()
    try{
        $client.Headers['User-Agent']='Covo-Release-Check'
        foreach($route in @('latest/download/windows.release')+@($files|ForEach-Object{"download/windows-v$version/$_"})){
            $name=$route.Split('/')[-1]
            $bytes=$client.DownloadData($url+$route)
            if((Get-CovoDigest $bytes) -ne (Get-FileHash -LiteralPath (Join-Path $Candidate $name)).Hash){throw "public mismatch: $route"}
            Write-Output "Verified $route"
        }
    }finally{$client.Dispose()}
}
Write-Output "Verified embedded files and release signature for $version"
Get-FileHash $installer | Select-Object -ExpandProperty Hash
