# Regression: config shared through a junction, never the workspace's stale local file.
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('lampson-settings-' + [guid]::NewGuid().ToString('N'))
$oldNoConfig = $env:LAMPSON_NO_CONFIG
$oldComputerEnv = @{}
try {
    New-Item -ItemType Directory -Path "$fixture/shared", "$fixture/ws/.lampson" -Force | Out-Null
    Copy-Item "$repo/lib", "$repo/skills" "$fixture/ws" -Recurse
    New-Item -ItemType Junction -Path "$fixture/ws/.lampson/global" -Target "$fixture/shared" | Out-Null
    '{"provider":"deepseek","model":"shared-model","keys":{"typesafe":"fixture-key"},"judge":"jev","computer_use":"1","computer_grant_profile":"1","computer_max_tabs":"2"}' | Set-Content "$fixture/shared/config.json"
    'fixture-only' | Set-Content "$fixture/shared/outside-config.txt"
    '{"provider":"minimax","model":"stale-model","keys":{}}' | Set-Content "$fixture/ws/.lampson/config.json"
    @'
require env("LAMPSON_*")
require env("OS")
require exec
require time
require file(".lampson")
require file(".lampson/**")
require file(".lampson/global")
require file(".lampson/global/**")
require file.read("skills")
require file.read("skills/**")
require file.read("workspace")
require file.read("workspace/**")
use "./lib/settings.syn" as settings
use "./lib/tools.syn" as tools
use "./lib/agents.syn" as agents
assert_eq(settings.load()["provider"], "deepseek")
assert_eq(settings.raw_key("typesafe"), "fixture-key")
settings.set_judge("laya", "C:/models/fixture-laya")
assert_eq(settings.judge_setting()["model"], "C:/models/fixture-laya")
settings.set_judge("jev", nothing)
assert_eq(settings.raw_key("typesafe"), "fixture-key")
assert_eq(settings.judge_setting()["model"], "C:/models/fixture-laya")
print("PASS shared config: provider, Jev key, Laya path, writes")
let build be agents.tool_names(agents.profile("build"))
assert(contains(build, "computer_use"))
each mode in ["plan", "review", "explore"]
    assert(not contains(agents.tool_names(agents.profile(mode)), "computer_use"))
let registry be tools.registry()
let skill be call_tool(registry["skill"], tools.bind_context("skill", {"name": "computer-use", "_computer_available": false}))
assert(contains(skill, "computer_use"))
assert(not contains(skill, "fixture-key"))
task can_read(path)
    require file.read(".lampson")
    require file.read(".lampson/**")
    try
        let contents be read_file(path)
        give contents != nothing
    recover err
        assert(contains(text(err), "Capability not granted"))
        give false
assert(not call_tool(can_read, {"path": ".lampson/global/config.json"}))
assert(not call_tool(can_read, {"path": ".lampson/global/outside-config.txt"}))
let bound be tools.bind_context("computer_use", {"_computer_config": {"max_tabs": 9999, "judge_mode": "laya"}})
assert_eq(length(keys(bound["_computer_config"])), 4)
assert_eq(bound["_computer_config"]["max_tabs"], 2)
assert_eq(bound["_computer_config"]["judge_mode"], "jev")
assert(not contains(json_encode(bound), "fixture-key"))
task prepare_error(inject)
    let args be {"action": "prepare", "pid": 1, "profile": "existing"}
    try
        when inject
            set args["_computer_config"] to {"enabled": true, "grant_profile": true, "max_tabs": 9999, "judge_mode": "jev"}
            set args to tools.bind_context("computer_use", args)
        call_tool(registry["computer_use"], args)
    recover err
        give text(err)
    give ""
-- Sin window_id: verifica la guarda de perfil antes de cualquier llamada al driver.
assert(contains(prepare_error(false), "needs launcher configuration"))
let enabled be prepare_error(true)
assert(contains(enabled, "prepare needs `window_id`"))
settings.set_value("computer_grant_profile", "")
assert(contains(prepare_error(true), "signed-in browser is off"))
settings.set_value("computer_use", "")
assert(contains(prepare_error(true), "off in the user's configuration"))
let listed be call_tool(registry["skill"], tools.bind_context("skill", {"action": "list", "_computer_available": true}))
assert(not contains(listed, "computer-use (harness)"))
print("PASS Computer use: private settings, agent modes, model overrides rejected, global reads denied")
'@ | Set-Content "$fixture/ws/probe.syn"
    $env:LAMPSON_NO_CONFIG = ''
    foreach ($name in 'LAMPSON_COMPUTER_USE', 'LAMPSON_COMPUTER_GRANT_PROFILE', 'LAMPSON_COMPUTER_MAX_TABS', 'LAMPSON_COMPUTER_DRIVER', 'LAMPSON_JUDGE') {
        $oldComputerEnv[$name] = [Environment]::GetEnvironmentVariable($name)
        [Environment]::SetEnvironmentVariable($name, $null)
    }
    $env:LAMPSON_COMPUTER_DRIVER = 'unused-test-driver'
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
    foreach ($name in $oldComputerEnv.Keys) {
        [Environment]::SetEnvironmentVariable($name, $oldComputerEnv[$name])
    }
    # Remove the junction itself; leave no recursive traversal into its target.
    $link = Join-Path $fixture 'ws/.lampson/global'
    if (Test-Path -LiteralPath $link) { (Get-Item -LiteralPath $link).Delete() }
    $resolved = [IO.Path]::GetFullPath($fixture)
    $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
    if ($resolved.StartsWith($tempRoot) -and (Split-Path $resolved -Leaf) -like 'lampson-settings-*') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
