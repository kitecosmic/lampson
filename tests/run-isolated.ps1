# Internal runner: requires the marker written by run.ps1 in a temporary source copy.
param([string]$Only = '')
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $PSScriptRoot
if (!(Test-Path -LiteralPath (Join-Path $here '.lampson-test-fixture'))) { throw 'Use tests/run.ps1; this runner requires an isolated fixture' }
Set-Location $here
foreach ($port in @(8765,8766,47990,47991,47992,47993,47996,47997,47998,48766,48767,48768,48770)) {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $port)
    try { $listener.Start() } catch { throw ('Test port already occupied; refusing to reuse another service: ' + $port) } finally { $listener.Stop() }
}
$env:LAMPSON_NO_CONFIG = '1'
$env:LAMPSON_WORKSPACE = Join-Path $here 'workspace'
$env:LAMPSON_PROVIDER = 'openai'
$env:LAMPSON_WIRE = 'openai'
$env:LAMPSON_MODEL = 'gpt-4o'
$env:LAMPSON_BASE_URL = 'http://127.0.0.1:8765/v1'
$env:LAMPSON_API_KEY = 'test-key'
$env:LAMPSON_MAX_STEPS = '40'
$env:LAMPSON_BUDGET_TOKENS = '400000'
$env:LAMPSON_AUTO_CONTINUE = '1'
$env:LAMPSON_RUN_MAX_STEPS = '0'
$env:LAMPSON_RUN_BUDGET_TOKENS = '0'
Remove-Item Env:LAMPSON_COMPACT_AT,Env:LAMPSON_CONTEXT_WINDOW,Env:LAMPSON_LSP_CONFIG,Env:LAMPSON_MCP_CONFIG -ErrorAction SilentlyContinue
$script:code = 0
$selected = @($Only.Split(',') | Where-Object { $_ })
$known = @('unit','context','modelcontext','coding-tools','processes','terminal-editor','web-terminals','computer-readonly','settings-global','dictation','dictation-browser','voice','mcp','lsp','fetch','coding-integration','agents','runtime','api','composer','navigation','webchat','subagent-limits','continuation','sdk-js','sdk-python','settings-browser')
foreach ($name in $selected) { if ($known -notcontains $name) { throw ('Unknown check group: ' + $name) } }
function Run-Step($name, [scriptblock]$action) {
    if ($selected.Count -gt 0 -and $selected -notcontains $name) { return }
    try { & $action; $result = $LASTEXITCODE } catch { Write-Output $_; $result = 1 }
    if ($result -ne 0) { $script:code = 1; Write-Output ('CHECK ' + $name + ' FAILED exit=' + $result) }
    else { Write-Output ('CHECK ' + $name + ' OK') }
}
Run-Step unit { synsema test unit.test.syn }
Run-Step context { synsema test context_test.syn }
Run-Step modelcontext { synsema run modelcontext_test.syn }
Run-Step coding-tools { node tests/coding_tools_test.mjs }
Run-Step processes { synsema run proc_test.syn }
Run-Step terminal-editor { synsema run tty_test.syn }
Run-Step web-terminals { synsema run term_test.syn }
Run-Step computer-readonly { synsema run computer_test.syn }
Run-Step settings-global { & (Get-Process -Id $PID).Path -NoProfile -File tests/settings-global.ps1 }
Run-Step dictation { node tests/dictation_test.mjs }
Run-Step voice { node tests/voice_test.mjs }
$env:LAMPSON_MCP_CONFIG = '.lampson/tmp/mcp_test.json'
Run-Step mcp { synsema run mcp_test.syn }
$env:LAMPSON_MCP_CONFIG = ''
$env:LAMPSON_LSP_CONFIG = '.lampson/tmp/lsp_test.json'
Run-Step lsp { synsema run lsp_test.syn }
$env:LAMPSON_LSP_CONFIG = ''
Run-Step fetch { synsema run fetch_test.syn }
$env:LAMPSON_LSP_CONFIG = '.lampson/tmp/coding-lsp.json'
$env:LAMPSON_BASE_URL = 'http://127.0.0.1:48770/v1'
Run-Step coding-integration { synsema run coding_integration_test.syn }
$env:LAMPSON_BASE_URL = 'http://127.0.0.1:8765/v1'
$env:LAMPSON_LSP_CONFIG = ''
Run-Step agents { synsema run agents_test.syn }
Run-Step runtime { synsema run run_test.syn }
Run-Step api { synsema run api_test.syn }
Run-Step composer { node tests/chat_composer_test.mjs }
Run-Step navigation { node tests/session_navigation_test.mjs }
Run-Step webchat { node tests/webchat_test.mjs }
Run-Step subagent-limits { node tests/subagent_limits_test.mjs }
$env:LAMPSON_TEST_GENERAL_CONTINUATION = '1'
Run-Step continuation { node tests/subagent_limits_test.mjs }
Remove-Item Env:LAMPSON_TEST_GENERAL_CONTINUATION -ErrorAction SilentlyContinue
Run-Step sdk-js { node tests/sdk_test.mjs }
Run-Step sdk-python { python tests/sdk_test.py }
if ($env:PLAYWRIGHT_MODULE_PATH) {
    Run-Step settings-browser { node tests/settings_commands_test.mjs }
    Run-Step dictation-browser { node tests/dictation_browser_test.mjs }
}
exit $script:code
