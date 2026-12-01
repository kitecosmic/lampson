# Run the complete suite in a source copy. Never replace the live workspace junction.
param([string]$Only = '')
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('lampson-tests-' + [guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($fixture) | Out-Null
Push-Location $repo
try {
    $files = @(git ls-files --cached --others --exclude-standard)
    if ($LASTEXITCODE -ne 0) { throw 'Cannot enumerate repository sources' }
    foreach ($relative in $files) {
        if ($relative -eq '.env' -or $relative -match '^(workspace|\.lampson|\.git|node_modules|memory)(/|$)') { continue }
        $source = [IO.Path]::GetFullPath((Join-Path $repo $relative))
        if (!$source.StartsWith($repo + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Source outside repository' }
        if (Test-Path -LiteralPath $source -PathType Leaf) {
            $dest = Join-Path $fixture $relative
            [IO.Directory]::CreateDirectory((Split-Path $dest -Parent)) | Out-Null
            Copy-Item -LiteralPath $source -Destination $dest
        }
    }
    [IO.Directory]::CreateDirectory((Join-Path $fixture 'workspace')) | Out-Null
    [IO.File]::WriteAllText((Join-Path $fixture '.lampson-test-fixture'), '')
    [IO.File]::WriteAllText((Join-Path $fixture 'workspace/.lampson-test-workspace'), '')
    $shell = (Get-Process -Id $PID).Path
    $log = Join-Path $fixture 'tests.log'
    $arguments = @('-NoProfile', '-File', (Join-Path $fixture 'tests/run-isolated.ps1'))
    if ($Only) { $arguments += @('-Only', $Only) }
    & $shell @arguments *> $log
    $status = $LASTEXITCODE
    $results = @(Get-Content -LiteralPath $log | Where-Object { $_ -match '^CHECK ' })
    $failed = @($results | Where-Object { $_ -match ' FAILED' })
    Write-Output ('Tests: ' + ($results.Count - $failed.Count) + ' groups passed; ' + $failed.Count + ' failed; exit=' + $status)
    $failed | ForEach-Object { Write-Output $_ }
    if ($status -ne 0 -and $failed.Count -eq 0) { Get-Content -LiteralPath $log -Tail 10 }
    Write-Output ('Full log: ' + $log)
    Write-Output ('Isolated fixture: ' + $fixture)
} finally { Pop-Location }
exit $status
