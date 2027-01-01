param([switch]$Lab,[switch]$Reserve,[switch]$FilesOnly,[switch]$Beta)
if($FilesOnly -and !$Lab){throw "FilesOnly requires Lab"}
$ErrorActionPreference='Stop'
$compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$workspace=(Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$native=Join-Path $env:LOCALAPPDATA 'Covo-dev-tools/windows54-target/release/covo-desktop.exe'
$dir=Join-Path $env:LOCALAPPDATA 'Covo-dev-tools/windows54-setup'
if($Lab){$dir=Join-Path $dir 'lab'}else{$dir=Join-Path $dir 'package'}
[IO.Directory]::CreateDirectory($dir) | Out-Null
$version=(Get-Content (Join-Path $PSScriptRoot '../app/tauri.conf.json') -Raw|ConvertFrom-Json).version
# Lab fixtures exercise upgrades from 0.1.0 to 0.1.1 and 0.1.2.
if($Lab){$version='0.1.0'}
if ($version -notmatch '^\d+\.\d+\.\d+$'){throw 'version'}
$code='[assembly:System.Reflection.AssemblyVersion("'+$version+'.0")] namespace Covo { static class Build { public const string Version="'+$version+'"; } }'
[IO.File]::WriteAllText((Join-Path $dir 'Version.cs'),$code)
$payload=Join-Path $dir 'app.gz'
$stream=[IO.File]::Create($payload)
try {
 $gzip=[IO.Compression.GZipStream]::new($stream,[IO.Compression.CompressionLevel]::Optimal)
 try {
  $src=[IO.File]::OpenRead($native)
  try {$src.CopyTo($gzip)} finally {$src.Dispose()}
 } finally {$gzip.Dispose()}
}finally{$stream.Dispose()}
$assets=Join-Path $workspace 'public'
$common=@('/nologo','/codepage:65001','/platform:x64','/optimize+','/warnaserror+',"/win32manifest:$PSScriptRoot\manifest.xml","/win32icon:$assets\favicon.ico","/resource:$assets\covo-splash-mark.png,mark","/resource:$assets\apple-touch-icon.png,icon",'/reference:Microsoft.CSharp.dll','/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll')
& $compiler /nologo /platform:x64 /warnaserror+ "/out:$dir\Release.exe" "$PSScriptRoot\Release.cs"
if($LASTEXITCODE){throw 'Release compiler'}
$anchors="$PSScriptRoot\update-public.txt"
$action=if($Reserve){'reserve'}else{'sign'}
if($Lab){
 $anchors="$dir\test-public.txt"
 $action='lab'
 & "$dir\Release.exe" lab-init $dir $version $anchors
 if($LASTEXITCODE){throw 'Test key'}
}
$common+="/resource:$anchors,trust"
$files=@("$PSScriptRoot\Recovery.cs","$PSScriptRoot\Update.cs","$dir\Version.cs","$PSScriptRoot\Program.cs","$PSScriptRoot\Window.cs","$PSScriptRoot\MarkMotion.cs","$PSScriptRoot\Install.cs")
if($Lab){
 $common+=@('/define:LAB','/target:exe')
 if($FilesOnly){$common+='/define:FILES_ONLY'}
 $files+="$PSScriptRoot\Tests.cs"
}else{$common+='/target:winexe'}
if($Beta){$common+='/define:BETA'}
& $compiler @common "/out:$dir\Covo.exe" @files
if($LASTEXITCODE){throw 'Launcher compilation failed'}
$format=if($Beta){'covo.windows.x64.beta.v1'}else{'covo.windows.x64.stable.v1'}
& "$dir\Release.exe" $action $dir $version $anchors $native '0.1.0' $format
if($LASTEXITCODE){throw 'Signature failed'}
& $compiler @common '/define:SETUP' "/resource:$dir\windows.release,release" "/resource:$payload,app" "/resource:$dir\Covo.exe,launcher" "/out:$dir\CovoSetup.exe" @files
if($LASTEXITCODE){throw 'Installer compilation failed'}
Get-Item "$dir\CovoSetup.exe" | Select-Object FullName,Length
if($Lab){
 $env:COVO_SETUP_LAB=[Guid]::NewGuid().ToString('N')
 try{
  & "$dir\CovoSetup.exe" --test
  if($LASTEXITCODE){throw 'Setup test failed'}
 }finally{Remove-Item Env:\COVO_SETUP_LAB}
}
