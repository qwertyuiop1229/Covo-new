$ErrorActionPreference='Stop'
$setup=(Resolve-Path (Join-Path $PSScriptRoot '../setup')).Path
$csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$previous=$env:COVO_SETUP_LAB
$id=[Guid]::NewGuid().ToString('N')
$homeDir=[IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) "CovoTest-$id"))
$registry="Software\CovoTest\$id"
New-Item -ItemType Directory -Path $homeDir | Out-Null
try {
    $env:COVO_SETUP_LAB=$id
    $sources='Recovery','Update','Program','Window','MarkMotion','Install' | ForEach-Object {Join-Path $setup "$_.cs"}
    foreach($channel in 'stable','beta'){
        $flags='LAB,COEXISTENCE,SETUP'
        if($channel -eq 'beta'){$flags+=',BETA'}
        & $csc /nologo /codepage:65001 /target:exe /platform:x64 /warnaserror+ "/define:$flags" "/out:$homeDir\$channel.exe" /reference:Microsoft.CSharp.dll /reference:System.Windows.Forms.dll /reference:System.Drawing.dll @sources "$PSScriptRoot\Coexistence.cs"
        if($LASTEXITCODE){throw "Compilation failed for $channel"}
    }
    function Invoke-CovoLabStep($edition,$step){
        & "$homeDir\$edition.exe" --test $step
        if($LASTEXITCODE){throw "$edition $step failed ($LASTEXITCODE)"}
    }
    foreach($first in 'stable','beta'){
        $second=if($first -eq 'stable'){'beta'}else{'stable'}
        foreach($removeFirst in $first,$second){
            $remaining=if($removeFirst -eq $first){$second}else{$first}
            Invoke-CovoLabStep $first register
            Invoke-CovoLabStep $first pin
            Invoke-CovoLabStep $second pin
            Invoke-CovoLabStep $second register
            Invoke-CovoLabStep $first pending
            Invoke-CovoLabStep $first register
            Invoke-CovoLabStep $second verify
            Invoke-CovoLabStep $removeFirst remove
            Invoke-CovoLabStep $remaining verify
            Invoke-CovoLabStep $remaining remove
            Write-Output "OK register $first then $second, remove $removeFirst then $remaining"
        }
    }
}finally{
    $env:COVO_SETUP_LAB=$previous
    [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($registry,$false)
    if((Resolve-Path -LiteralPath $homeDir).Path -eq $homeDir -and
       !((Get-Item -LiteralPath $homeDir).Attributes -band [IO.FileAttributes]::ReparsePoint)){
        Remove-Item -LiteralPath $homeDir -Recurse -Force
    }
}
