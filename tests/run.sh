#!/usr/bin/env bash
# tests/run.sh — corre los tests unitarios sobre un workspace DESCARTABLE (ver tests/run.ps1).
set -euo pipefail
# En Git Bash/MSYS `ln -s` COPIA el directorio (no enlaza) y el restore no puede deshacerlo:
# el mount queda como carpeta plana (visto 2026-08-31). En Windows usá tests\run.ps1.
case "$(uname -s)" in MINGW*|MSYS*) echo "en Windows corré tests\\run.ps1 (acá ln -s copia y rompe la junction del workspace)" >&2; exit 1;; esac
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mount="$here/workspace"
tmp="${TMPDIR:-/tmp}/lampson-test-workspace"

previous=""
if [ -e "$mount" ]; then
    [ -L "$mount" ] || { echo "./workspace existe y no es un symlink; movelo antes de correr los tests" >&2; exit 1; }
    previous="$(readlink -f "$mount")"; rm -f "$mount"
fi
rm -rf "$tmp"; mkdir -p "$tmp"; : > "$tmp/.lampson-test-workspace"
ln -s "$tmp" "$mount"
restore() {
    rm -rf "$here"/memory/lampson-test-workspace-* "$here"/.lampson/sessions/test-*.json "$here"/.lampson/proc/t_demo.* "$here"/.lampson/agents/explore-* "$here"/.lampson/todo/lampson-test-workspace-* "$here"/.lampson/spill/call-* "$here"/.lampson/schedules/test-*
    rm -f "$mount"; [ -n "$previous" ] && [ -d "$previous" ] && ln -s "$previous" "$mount"; true
}
trap restore EXIT

cd "$here"
LAMPSON_NO_CONFIG=1 LAMPSON_WORKSPACE="$tmp" synsema test unit.test.syn
code=$?
synsema test context_test.syn || code=1
LAMPSON_NO_CONFIG=1 synsema run modelcontext_test.syn || code=1
# procesos gestionados: supervisor-agente + proc_spawn — corre con `run` (el swarm no existe bajo `test`)
LAMPSON_NO_CONFIG=1 LAMPSON_WORKSPACE="$tmp" synsema run proc_test.syn || code=1
LAMPSON_NO_CONFIG=1 synsema run tty_test.syn || code=1
# terminales web que sobreviven al socket (lib/term.syn): supervisor, bus, replay, kill
LAMPSON_NO_CONFIG=1 LAMPSON_WORKSPACE="$tmp" synsema run term_test.syn || code=1
# computer use contra el driver real (lib/computer.syn): solo lectura; sin driver instalado imprime skip
LAMPSON_NO_CONFIG=1 LAMPSON_WORKSPACE="$tmp" synsema run computer_test.syn || code=1
# cliente MCP contra tests/mock_mcp.js (node)
LAMPSON_NO_CONFIG=1 LAMPSON_WORKSPACE="$tmp" LAMPSON_MCP_CONFIG=.lampson/tmp/mcp_test.json synsema run mcp_test.syn || code=1
# cliente LSP contra tests/mock_lsp.js (node, framing Content-Length)
LAMPSON_NO_CONFIG=1 LAMPSON_WORKSPACE="$tmp" LAMPSON_LSP_CONFIG=.lampson/tmp/lsp_test.json synsema run lsp_test.syn || code=1
# tool fetch contra tests/mock_http.syn (:8766)
LAMPSON_NO_CONFIG=1 LAMPSON_WORKSPACE="$tmp" synsema run fetch_test.syn || code=1
# subagentes (delegate) contra el mock LLM (el script lo arranca en :8765)
LAMPSON_NO_CONFIG=1 LAMPSON_WORKSPACE="$tmp" LAMPSON_PROVIDER=openai LAMPSON_WIRE=openai LAMPSON_BASE_URL=http://127.0.0.1:8765/v1 LAMPSON_API_KEY=x synsema run agents_test.syn || code=1
# runtime (deliver, agentes del proyecto, sesión por thread) y la puerta `lampson run` contra el mismo mock
LAMPSON_NO_CONFIG=1 LAMPSON_WORKSPACE="$tmp" LAMPSON_PROVIDER=openai LAMPSON_WIRE=openai LAMPSON_BASE_URL=http://127.0.0.1:8765/v1 LAMPSON_API_KEY=x synsema run run_test.syn || code=1
# API /v1 (keys, JSON, SSE, callback firmado) contra web.syn de verdad en :47990
LAMPSON_NO_CONFIG=1 LAMPSON_WORKSPACE="$tmp" LAMPSON_PROVIDER=openai LAMPSON_WIRE=openai LAMPSON_BASE_URL=http://127.0.0.1:8765/v1 LAMPSON_API_KEY=x synsema run api_test.syn || code=1
node tests/chat_composer_test.mjs || code=1
if [ -n "${PLAYWRIGHT_MODULE_PATH:-}" ]; then node tests/settings_commands_test.mjs || code=1; fi
node tests/session_navigation_test.mjs || code=1
LAMPSON_NO_CONFIG=1 LAMPSON_WORKSPACE="$tmp" node tests/webchat_test.mjs || code=1
LAMPSON_NO_CONFIG=1 LAMPSON_WORKSPACE="$tmp" node tests/subagent_limits_test.mjs || code=1
LAMPSON_NO_CONFIG=1 LAMPSON_WORKSPACE="$tmp" LAMPSON_TEST_GENERAL_CONTINUATION=1 node tests/subagent_limits_test.mjs || code=1
# el SDK de JavaScript (sdk/), modo local (run.syn --stdio) y modo servidor (web.syn en :47996)
LAMPSON_NO_CONFIG=1 LAMPSON_WORKSPACE="$tmp" LAMPSON_PROVIDER=openai LAMPSON_WIRE=openai LAMPSON_BASE_URL=http://127.0.0.1:8765/v1 LAMPSON_API_KEY=x node tests/sdk_test.mjs || code=1
# el SDK de Python (sdk/python), los mismos dos modos (web.syn en :47997)
LAMPSON_NO_CONFIG=1 LAMPSON_WORKSPACE="$tmp" LAMPSON_PROVIDER=openai LAMPSON_WIRE=openai LAMPSON_BASE_URL=http://127.0.0.1:8765/v1 LAMPSON_API_KEY=x python3 tests/sdk_test.py || code=1
exit "${code:-0}"
