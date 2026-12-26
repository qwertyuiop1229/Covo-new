# Run the disposable three-window walkthrough, or use -Check for automation.
param([switch]$Check,[switch]$CloudCheck,[switch]$LiveCheck)
if ($LiveCheck -and $CloudCheck) { throw 'Choose one environment' }
if ($LiveCheck) { $Check=$true; $env:COVO_LIVE_CHECK='yes' } else { $env:COVO_LIVE_CHECK='' }
if ($CloudCheck) { $Check=$true; $env:COVO_REMOTE='40L' } else { $env:COVO_REMOTE='' }
$ErrorActionPreference='Stop'
Set-Location -LiteralPath $PSScriptRoot
$env:Path="$env:LOCALAPPDATA/Covo-dev-tools/jdk-21.0.9+10/bin;$env:Path"
$env:FIREBASE_CLI_DISABLE_USAGE='1'
$env:COVO_DIRECT='1'
$env:COVO_TRY=if ($Check) {'0'} else {'1'}
& "$env:LOCALAPPDATA/Covo-dev-tools/firebase-cli/node_modules/.bin/firebase.cmd" emulators:exec --config firebase.json --project demo-covo-40b --only "auth,firestore" "node --import tsx check.mjs"
exit $LASTEXITCODE
