param([string]$Runner,[switch]$Ledger)
$ErrorActionPreference='Stop'
$registration='HKCU:\Software\Classes\AppUserModelId\dev.covo.test.notices.'+$PID
if(Test-Path -LiteralPath $registration){throw 'Test registration already exists'}
$createdPeer=$false
if(!$Runner){Push-Location (Join-Path $PSScriptRoot '../app')}
try {
  New-Item -Path $registration | Out-Null
  try {
    New-ItemProperty -LiteralPath $registration -Name DisplayName -Value 'Covo notification test' | Out-Null
    $peer=$registration+'.peer'
    if(!$Ledger){
      if(Test-Path -LiteralPath $peer){throw 'Peer test registration already exists'}
      New-Item -Path $peer -ErrorAction Stop | Out-Null
      $createdPeer=$true
      New-ItemProperty -LiteralPath $peer -Name DisplayName -Value 'Covo isolation test' | Out-Null
    }
    $env:COVO_TEST_PID=[string]$PID
    if($Ledger){node (Join-Path $PSScriptRoot ledger-history.mjs)}
    elseif($Runner){ & $Runner notification_center --ignored --nocapture | Out-Host }else{cargo test --locked --release notification_center -- --ignored --nocapture}
    if ($LASTEXITCODE) {throw 'Notification history check failed'}
  } finally {
    if($createdPeer){Remove-Item -LiteralPath $peer}
    Remove-Item -LiteralPath $registration
  }
} finally {
  if(!$Runner){Pop-Location}
}
