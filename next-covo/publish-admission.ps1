param([switch]$Publish)
$ErrorActionPreference='Stop'
Push-Location "$PSScriptRoot/admission"
try {
  $pin=(Get-Content reviewer.pub -Raw).Trim()
  if($pin -cnotmatch '^[a-zA-Z0-9_-]{122}$'){throw 'Invalid reviewer public key'}
  $app=Invoke-RestMethod 'https://covo-talk.web.app/__/firebase/init.json'
  if($app.projectId -cne 'covo-talk' -or !$app.apiKey){throw 'Unexpected Firebase configuration'}
  $conf=@{
    name='covo-next-admission'; main='worker.ts';compatibility_date='2026-01-01'
    workers_dev=$true;preview_urls=$false
    vars=@{PUBLIC_KEY=$pin;FIREBASE_WEB_KEY=$app.apiKey}
    observability=@{enabled=$false}
  }
  $conf|ConvertTo-Json -Depth 5|Set-Content wrangler.generated.json -Encoding utf8
  node gate-test.mjs
  if($LASTEXITCODE){throw 'Gate tests failed'}
  $options=@('deploy','--config','wrangler.generated.json')
  if(!$Publish){$options+='--dry-run'}
  & npx.cmd --yes wrangler@4.176.0 @options
  if($LASTEXITCODE){throw 'Worker deploy failed'}
}finally{Pop-Location}
