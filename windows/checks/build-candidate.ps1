param([Parameter(Mandatory=$true)][string]$ClientFile,[switch]$ValidateOnly,[switch]$FilesOnly,[switch]$Beta)
$ErrorActionPreference='Stop'
$repo=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$path=(Resolve-Path -LiteralPath $ClientFile).Path
if($path.StartsWith($repo+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Keep OAuth configuration outside the checkout'}
try{$config=[IO.File]::ReadAllText($path)|ConvertFrom-Json}catch{throw 'Cannot parse desktop configuration'}
$desktop=$config.installed
if($config.web -or $desktop.project_id -cne 'covo-talk' -or
   $desktop.client_id -cnotmatch '\A[0-9]+-[a-zA-Z0-9-]+\.apps\.googleusercontent\.com\z' -or
   $desktop.token_uri -cne 'https://oauth2.googleapis.com/token' -or
   ($desktop.client_secret -and $desktop.client_secret -cnotmatch '\A[A-Za-z0-9_-]+\z')){
    throw 'Expected a Covo desktop OAuth client'
}
if($ValidateOnly){Write-Output 'Desktop configuration format OK';return}
$oldId=$env:COVO_GOOGLE_DESKTOP_ID
$oldSecret=$env:COVO_GOOGLE_DESKTOP_SECRET
$oldTarget=$env:CARGO_TARGET_DIR
$tools=Join-Path $env:LOCALAPPDATA 'Covo-dev-tools'
$env:CARGO_TARGET_DIR=Join-Path $tools 'windows54-target'
Push-Location $repo
try{
    try{
        $env:COVO_GOOGLE_DESKTOP_ID=$desktop.client_id
        $env:COVO_GOOGLE_DESKTOP_SECRET=$desktop.client_secret
        $channelArgs=@()
        if($Beta){$channelArgs=@('--features','beta')}
        & cargo build --manifest-path windows/app/Cargo.toml --release --locked @channelArgs
        if($LASTEXITCODE){throw 'Desktop build failed'}
    }finally{
        $env:COVO_GOOGLE_DESKTOP_ID=$oldId
        $env:COVO_GOOGLE_DESKTOP_SECRET=$oldSecret
    }
    & ./windows/setup/build.ps1 -Lab -Beta:$Beta -FilesOnly:$FilesOnly
    & ./windows/setup/build.ps1 -Beta:$Beta
    $dest=Join-Path $tools ('windows54-candidate-'+[Guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($dest)|Out-Null
    foreach($file in 'CovoSetup.exe','Covo.exe','app.gz','windows.release'){
        Copy-Item -LiteralPath "$tools/windows54-setup/package/$file" -Destination $dest
    }
    & ./windows/checks/package.ps1 -Candidate $dest -RequireGoogle -Beta:$Beta
    if($FilesOnly){Write-Warning "Private test candidate only. Resident notification activation has not been checked."}
    Write-Output $dest
}finally{
    Pop-Location
    $env:CARGO_TARGET_DIR=$oldTarget
}
