#!/usr/bin/env bash
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[ -f "$here/.lampson-test-fixture" ] || { echo 'Use tests/run.sh'; exit 1; }
cd "$here"
export LAMPSON_NO_CONFIG=1 LAMPSON_WORKSPACE="$here/workspace" LAMPSON_PROVIDER=openai LAMPSON_WIRE=openai LAMPSON_MODEL=gpt-4o LAMPSON_BASE_URL=http://127.0.0.1:8765/v1 LAMPSON_API_KEY=test-key LAMPSON_MAX_STEPS=40 LAMPSON_BUDGET_TOKENS=400000 LAMPSON_AUTO_CONTINUE=1 LAMPSON_RUN_MAX_STEPS=0 LAMPSON_RUN_BUDGET_TOKENS=0
unset LAMPSON_COMPACT_AT LAMPSON_CONTEXT_WINDOW LAMPSON_LSP_CONFIG LAMPSON_MCP_CONFIG
code=0
run_step() { local name="$1"; shift; "$@"; local status=$?; if [ "$status" -ne 0 ]; then code=1; printf 'CHECK %s FAILED exit=%s\n' "$name" "$status"; else printf 'CHECK %s OK\n' "$name"; fi; }
run_step unit synsema test unit.test.syn
run_step context synsema test context_test.syn
run_step modelcontext synsema run modelcontext_test.syn
run_step coding-tools node tests/coding_tools_test.mjs
run_step processes synsema run proc_test.syn
run_step terminal-editor synsema run tty_test.syn
run_step web-terminals synsema run term_test.syn
run_step computer-readonly synsema run computer_test.syn
run_step dictation node tests/dictation_test.mjs
run_step voice node tests/voice_test.mjs
export LAMPSON_MCP_CONFIG=.lampson/tmp/mcp_test.json
run_step mcp synsema run mcp_test.syn
unset LAMPSON_MCP_CONFIG
export LAMPSON_LSP_CONFIG=.lampson/tmp/lsp_test.json
run_step lsp synsema run lsp_test.syn
unset LAMPSON_LSP_CONFIG
run_step fetch synsema run fetch_test.syn
export LAMPSON_LSP_CONFIG=.lampson/tmp/coding-lsp.json LAMPSON_BASE_URL=http://127.0.0.1:48770/v1
run_step coding-integration synsema run coding_integration_test.syn
export LAMPSON_BASE_URL=http://127.0.0.1:8765/v1
unset LAMPSON_LSP_CONFIG
run_step agents synsema run agents_test.syn
run_step runtime synsema run run_test.syn
run_step api synsema run api_test.syn
run_step composer node tests/chat_composer_test.mjs
run_step navigation node tests/session_navigation_test.mjs
run_step webchat node tests/webchat_test.mjs
run_step subagent-limits node tests/subagent_limits_test.mjs
export LAMPSON_TEST_GENERAL_CONTINUATION=1
run_step continuation node tests/subagent_limits_test.mjs
unset LAMPSON_TEST_GENERAL_CONTINUATION
run_step sdk-js node tests/sdk_test.mjs
run_step sdk-python python tests/sdk_test.py
if [ -n "${PLAYWRIGHT_MODULE_PATH:-}" ]; then
  run_step settings-browser node tests/settings_commands_test.mjs
  run_step dictation-browser node tests/dictation_browser_test.mjs
fi
exit "$code"
