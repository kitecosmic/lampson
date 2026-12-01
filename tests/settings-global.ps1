# Regression: config shared through a junction, never the workspace's stale local file.
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('lampson-settings-' + [guid]::NewGuid().ToString('N'))
$oldNoConfig = $env:LAMPSON_NO_CONFIG
try {
    New-Item -ItemType Directory -Path "$fixture/shared", "$fixture/ws/.lampson", "$fixture/ws/lib" -Force | Out-Null
    Copy-Item "$repo/lib/settings.syn" "$fixture/ws/lib/settings.syn"
    New-Item -ItemType Junction -Path "$fixture/ws/.lampson/global" -Target "$fixture/shared" | Out-Null
    '{"provider":"deepseek","model":"shared-model","keys":{"typesafe":"fixture-key"},"judge":"jev"}' | Set-Content "$fixture/shared/config.json"
    '{"provider":"minimax","model":"stale-model","keys":{}}' | Set-Content "$fixture/ws/.lampson/config.json"
    @'
require env("LAMPSON_*")
require file(".lampson")
require file(".lampson/**")
require file(".lampson/global")
require file(".lampson/global/**")
use "./lib/settings.syn" as settings
assert_eq(settings.load()["provider"], "deepseek")
assert_eq(settings.raw_key("typesafe"), "fixture-key")
settings.set_judge("laya", "C:/models/fixture-laya")
assert_eq(settings.judge_setting()["model"], "C:/models/fixture-laya")
settings.set_judge("jev", nothing)
assert_eq(settings.raw_key("typesafe"), "fixture-key")
assert_eq(settings.judge_setting()["model"], "C:/models/fixture-laya")
print("PASS shared config: provider, Jev key, Laya path, writes")
'@ | Set-Content "$fixture/ws/probe.syn"
    $env:LAMPSON_NO_CONFIG = ''
    Push-Location "$fixture/ws"
    try {
        & synsema run --no-env-file probe.syn > "$fixture/test.log" 2>&1
        if ($LASTEXITCODE -ne 0) { throw (Get-Content "$fixture/test.log" -Raw) }
    } finally { Pop-Location }
    $shared = Get-Content "$fixture/shared/config.json" -Raw | ConvertFrom-Json
    $local = Get-Content "$fixture/ws/.lampson/config.json" -Raw | ConvertFrom-Json
    if ($shared.judge_model -ne 'C:/models/fixture-laya' -or $local.provider -ne 'minimax') { throw 'Wrong config destination' }
    Get-Content "$fixture/test.log"
} finally {
    $env:LAMPSON_NO_CONFIG = $oldNoConfig
    # Remove the junction itself; leave no recursive traversal into its target.
    $link = Join-Path $fixture 'ws/.lampson/global'
    if (Test-Path -LiteralPath $link) { (Get-Item -LiteralPath $link).Delete() }
    $resolved = [IO.Path]::GetFullPath($fixture)
    $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
    if ($resolved.StartsWith($tempRoot) -and (Split-Path $resolved -Leaf) -like 'lampson-settings-*') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
