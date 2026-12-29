# Separate from legacy-covo/compat/scripts/publish-pages.ps1. Never deploy the main dist/ here.
param([switch]$Publish)
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    $cli = Get-Command firebase.cmd -ErrorAction SilentlyContinue
    function Invoke-NextFirebase {
        if ($cli) { & $cli.Source @args } else { & npx.cmd --yes firebase-tools@15.39.0 @args }
        if ($LASTEXITCODE -ne 0) { throw "Firebase CLI failed" }
    }
    if ($Publish) {
        node full-app/release-audit.mjs --strict
        if ($LASTEXITCODE) { throw 'New environment prerequisites not verified' }
    }
    node build-setup.mjs --full
    if ($LASTEXITCODE -ne 0) { throw "Setup build failed" }
    node full-app/checks/hosting-check.mjs --local
    if ($LASTEXITCODE) { throw 'Hosted login test failed' }
    Invoke-NextFirebase emulators:exec --config firebase.json --project demo-covo-40b --only "firestore,database" "node --import tsx check.mjs --full && cd chat-lab && node checks/private-check.mjs"
    Push-Location admission
    try {
        Invoke-NextFirebase emulators:exec --config firebase.json --project demo-covo-40b --only "auth,firestore" "node --import tsx check.mjs"
    } finally { Pop-Location }
    $env:COVO_FULL='1'
    $env:COVO_PROTECTED_TEST='1'
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$PSScriptRoot/admission/try-friends.ps1" -LiveCheck
    if ($LASTEXITCODE) { throw "Live route emulator test failed" }
    & ./publish-chat.ps1
    if ($Publish) {
        $rolloutJson = node full-app/prepare-hosting-rollout.mjs
        if ($LASTEXITCODE) { throw 'Could not prepare a compatible Hosting release' }
        $rollout = $rolloutJson | ConvertFrom-Json
        Invoke-NextFirebase deploy --config $rollout.prepare --project covo-talk --only hosting --non-interactive
        Invoke-NextFirebase deploy --config firebase.json --project covo-talk --only "firestore:rules,firestore:indexes" --non-interactive
        & ./publish-chat.ps1 -Publish
        Invoke-NextFirebase deploy --config $rollout.final --project covo-talk --only hosting --non-interactive
        node full-app/checks/hosting-check.mjs
        if ($LASTEXITCODE) { throw 'Hosted release verification failed' }
        node --import tsx check.mjs --live --full
        if ($LASTEXITCODE -ne 0) { throw "Live verification failed" }
    }
} finally {
    Pop-Location
}
