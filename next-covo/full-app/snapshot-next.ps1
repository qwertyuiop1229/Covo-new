param([switch]$Rehearse)
$ErrorActionPreference='Stop'
$base=$null
Push-Location "$PSScriptRoot/../chat-lab"
try {
 $env:WRANGLER_SEND_METRICS='false'
 $config='wrangler.live.generated.json'
 $db=(Get-Content $config -Raw | ConvertFrom-Json).d1_databases
 if($db.Count -ne 1 -or $db[0].database_name -ne 'covo-next-chat' -or $db[0].database_id -ne '7bfc63cd-fa58-4877-bee0-302adcc57075'){throw 'Wrong environment'}
 Add-Type -AssemblyName System.Security
 $w='../../cloudflare-worker/node_modules/.bin/wrangler.cmd'
 $dir=Join-Path $env:LOCALAPPDATA 'Covo-dev-tools'
 $base=Join-Path $dir ('next-'+[Guid]::NewGuid().ToString())
 $point=& $w d1 time-travel info covo-next-chat --config $config --json
 if($LASTEXITCODE -or !($point|ConvertFrom-Json).bookmark){throw 'Missing recovery point'}
 & $w d1 export covo-next-chat --remote --config $config --output "$base.sql" | Out-Null
 if($LASTEXITCODE){throw 'Export failed'}
 $data=[IO.File]::ReadAllBytes("$base.sql")
 $protected=[Security.Cryptography.ProtectedData]::Protect($data,$null,'CurrentUser')
 [IO.File]::WriteAllBytes("$base.dpapi",$protected)
 $restored=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes("$base.dpapi"),$null,'CurrentUser')
 if([Convert]::ToBase64String($data) -cne [Convert]::ToBase64String($restored)){throw 'Backup mismatch'}
 $point|Set-Content -Encoding UTF8 "$base.json"
 node --no-warnings -e "try{const db=new(require('node:sqlite').DatabaseSync)(':memory:');db.exec(require('fs').readFileSync(process.argv[1],'utf8'));const tables=db.prepare('pragma table_list').all();if(!tables.some(t=>t.name==='devices')||db.prepare('pragma integrity_check').get().integrity_check!=='ok'||db.prepare('pragma foreign_key_check').all().length)throw Error();console.log('Encrypted snapshot verified, tables incl system:',tables.length)}catch{process.exitCode=1}" "$base.sql"
 if($LASTEXITCODE){throw 'Snapshot restore failed'}
 if($Rehearse){
  node --no-warnings "$PSScriptRoot/rehearse-snapshot.mjs" "$base.sql"
  if($LASTEXITCODE){throw 'Migration preflight failed'}
 }
} finally {
 if($base -and (Test-Path -LiteralPath "$base.sql")){Remove-Item -LiteralPath "$base.sql"}
 Pop-Location
}
