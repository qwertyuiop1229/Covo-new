$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
npm.cmd --prefix ../.. run build:compat
if($LASTEXITCODE -ne 0){throw 'Build failed'}
$out=node scripts/package-pages.mjs
if($LASTEXITCODE -ne 0 -or !$out){throw 'Packaging failed'}
try {
node scripts/test-pages.mjs $out
if($LASTEXITCODE -ne 0){throw 'Access checks failed'}
& ./cloudflare-worker/node_modules/.bin/wrangler.cmd pages deploy $out --project-name=covo-talk --branch=covo-talk --commit-dirty=true
if($LASTEXITCODE -ne 0){throw 'Publish failed'}
 } finally {
  $worker = Join-Path $out '_worker.js'
  if (Test-Path -LiteralPath $worker) { Remove-Item -LiteralPath $worker }
}
