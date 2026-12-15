# Lampson — the guide

Everything the [README](README.md) leaves out: how Lampson runs, every feature in detail, the architecture, and
the notes on the Synsema runtime that shaped the code. Start with the README if you have not installed it yet;
the short version of these pages also lives at [lampson.org/docs](https://lampson.org/docs).

## Everything it does

- **Workspaces, always on**: every project folder is a *workspace* with its own process (sessions, scheduled tasks,
  MCP, plugins, dev servers), all behind one hub at http://127.0.0.1:8080 — open several at once and switch without
  killing the others. `lampson` (terminal) and `lampson --web` (browser) open the workspace of the current folder;
  `lampson --install` keeps the hub alive across logins.
- **Any OpenAI- or Anthropic-compatible API** over raw HTTP: DeepSeek, Kimi, Groq, Grok, OpenRouter,
  Ollama, Anthropic, MiniMax… one `.env` line to switch.
- **Least-privilege by construction**: each tool declares its capabilities; the runtime enforces
  them. File tools can only touch the mounted workspace (absolute paths, `..`, sibling dirs → denied).
- **Permissions you control**: `ask` (approve dangerous commands, with a ↑↓ menu in the terminal or a
  button in the web UI), `yolo`, `strict`. Destructive system commands are always blocked.
- **Agents**: `build` (edits), `plan` (read-only), `review` (runs tests, never edits), `explore`,
  `worker` (scoped implementation). **Sub-agents**: `delegate` runs several of them *in parallel*
  (real threads) with their own context and a restricted toolset, or in the *background* — the report
  lands in the parent's inbox when it finishes; every child has a live log (`/agents`, web panel).
- **Managed processes**: the agent starts servers with `process`, and the new log lines of every
  server are appended to each command result — it *sees its own console*. Live logs in the web UI.
- **Skills**: Markdown procedures the model loads on demand (yours in `workspace/skills/`).
- **MCP servers**: global (`lampson/.lampson/mcp.json` — one config, every project you open) or per
  project (`.lampson/mcp.json` in the repo), same JSON as Claude Code / Cursor. Their tools join the
  model's catalog as `mcp_<server>_<tool>`; calling one asks you first (yolo allows, strict denies).
- **LSP**: the agent navigates code through the project's language servers — `lsp symbols` gives a
  file's structure without reading it, `definition`/`references`/`hover` resolve what grep leaves
  ambiguous. Nothing is bundled: `/lsp add typescript|python|rust|go|css|html` (or your own command),
  global or per project; each server starts on its first query.
- **Computer use** (off by default): the agent drives your desktop and browser *in the background* — it reads
  the accessibility tree of any window, clicks, types and navigates without moving your mouse or stealing
  focus. It runs on a separate driver you install yourself (`⚙ → Computer use` in the web UI and
  `/computer-use` in the terminal show the command); one browser tab, a tab budget and no destructive
  shortcuts are enforced by the harness, not just requested in the prompt. With "use my open browser" on, it
  works in your signed-in Chrome/Edge, in a window of its own.
- **Decision judge** (optional): a small model that answers with probabilities — Jev (TypeSafe, cloud, ~0.3 s)
  or Laya (local). Computer use's `act` lets it pick the control to click without spending a turn of the main
  model; submit/delete/buy/close are never offered to it. Its own setting: `⚙ → Juez de decisión`, `/judge`.
- **Plugins** (your own tools): a folder with a `plugin.json` manifest plus code — a Synsema program that runs
  under a capability ceiling, or any executable (js, py, sh…). Global in `lampson/plugins/<name>/`, per
  project in `.lampson/plugins/<name>/` (the agent can write those). **Off by default**: you turn them on
  from the top bar of the web UI or `/plugins on <name>`; their tools join the catalog as `plugin_<plugin>_<tool>`.
  (They were called *lamps* until 0.2.6; old folders and `LAMP_*` variables still work — see below.) For tools
  with an enforced ceiling shared across agents, see [lamps.sh](https://lamps.sh) and plug `lamp mcp` in as MCP.
- **Scheduled tasks**: "every 6h", "daily 09:00", "mon,wed 08:30" — a plugin tool, a fixed shell command, or a
  full unattended agent run from a prompt with a permission envelope fixed when you create it (`strict` /
  `ask` / `yolo`). They run inside Lampson's resident process (`lampson --daemon start`, or the open web UI),
  the run's session shows up as `⏰ name`, and a webhook can receive each result (for "search and send me" tasks).
- **Approvals from anywhere**: an unattended run that hits something dangerous waits for you — in the web UI
  («Aprobaciones»), and, with `LAMPSON_PUBLIC_URL` + `LAMPSON_WEBHOOK_URL`, through a signed webhook carrying
  one-time **decision links** you can open from your phone (Telegram, mail, Slack…). Never auto-approved:
  no answer in time = denied.
- **Project memory**: the agent keeps its own notes per project (`memory/<project>/*.md`, outside
  the repo) — how to run it, gotchas, decisions — and rereads them in the next session. You can read
  and edit them (web panel, `/memory`). The workspace reaches that folder through a `memory` link in its
  own directory; that link is the only door (the agent's other tools stay inside the project), and if it
  ever breaks, running `lampson` again in the project repairs it — the UI and the agent's prompt say so.
- **`!command`**: run something yourself from the chat inside a real pseudo-terminal (prompts, passwords
  and REPLs work); the output lands in the agent's context.
- **Terminals in the browser**: the web UI opens a real shell (pty, cwd = your project) in the center pane
  — `>_ terminal` in the header, `+ nueva terminal` for another one (up to 4 tabs, one shell each), plus the
  usual window controls: minimize (the pane hides, every shell keeps running, the header button turns green),
  full screen, close (kills the active shell). **A page reload doesn't kill them**: each shell lives in a
  supervisor agent (`lib/term.syn`), not in the socket, so the page comes back, asks `GET /api/terms` and
  re-attaches by id with a replay of the last output — same pid, same session, same `cd`. With no socket
  attached for 30 min the shell is collected, and everything dies with lampson. A shell that exits keeps its
  output on screen — read the last logs, then `+` for a fresh one. Synsema 0.6.8+.
- **Local only**: the web API (chat with tools, terminal, process control) answers loopback clients
  only; anything else gets 401. To let a script in from elsewhere, set `LAMPSON_WEB_TOKEN` in `.env`
  and send `Authorization: Bearer <token>`.
- **Sessions** persisted as JSON, including every tool call, result, error and denial — plus a
  human-readable **trace** per session (`.lampson/trace/<id>.log`: one line per step, tool call,
  result, error, denial, with elapsed time and tokens) to see where the agent does well or badly:
  `/trace [n]` in the terminal, `≡` next to a session in the web UI, or `tail -f` the file.

## Install, in detail

With npm (brings `synsema` along as a dependency):

```sh
npm i -g lampson
cd /path/to/your/project
lampson            # terminal
lampson --web      # http://127.0.0.1:8080
```

The package keeps your config, sessions, memory and global plugins in `~/lampson` (`LAMPSON_HOME` to change
it) and refreshes the code there whenever you `npm i -g lampson@latest`. On Windows it needs PowerShell
(pwsh or the built-in one) and Git for Windows (its bash is what the `bash` tool uses).

Or the git-based installer — same result, `lampson --update` then means `git pull`. One line. It installs `synsema` if missing, puts Lampson in `~/lampson`, adds it to your PATH and
asks for your provider + API key.

**Windows (PowerShell)**

```powershell
irm https://raw.githubusercontent.com/kitecosmic/lampson/main/install.ps1 | iex
```

**Linux / macOS**

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/kitecosmic/lampson/main/install.sh)"
```

Then, in a new terminal:

```bash
cd /path/to/your/project
lampson            # terminal
lampson --web      # http://127.0.0.1:8080
```

**First run**: Lampson asks for a provider, a model and its API key — a short wizard in the terminal, a
welcome window in the web UI. That goes to `lampson/.lampson/config.json` (local, gitignored) and is
shared by both UIs. Change it any time: `/model` in the terminal (provider → model listed from the API → key if missing; `/model glm glm-5.3-flash` goes direct; `/provider` and `/setup` are aliases), or click
the `provider · model` pill in the web header (one key per provider is kept, so switching is instant).
`.env` still works for the same settings (`LAMPSON_PROVIDER`, `LAMPSON_API_KEY`, `LAMPSON_API_KEY_<PROVIDER>`).

**Images**: paste (Ctrl+V) or drop images into the web composer; they are downscaled in the browser
(≤ 1568 px) and sent inline. In the terminal, `/paste` attaches the image on the clipboard (copy a
screenshot first) and `/image <path>` a file; they go with your next message (`📎2 ❯`). If the current model does not declare image input, you are warned before
sending and the model receives a text note instead of a 400. The table is `supports_vision` in
`lib/provider.syn` (anthropic, minimax, gpt-4o/4.1/5/6, o-series, deepseek flash, groq llama-4, grok-4, glm-5.3-flash and the
GLM `*v` models, and models named `*vision*`/`*vl*` on openrouter/ollama/kimi/grok); set `"vision": true` in `config.json` to override
it for a model Lampson does not know — or `false` to force the text note.

**Updating**: Lampson checks `origin/main` on start and tells you when a newer version exists (terminal
banner, web header button). Run `lampson --update` (or `/update` in the REPL, or the web button) and
restart. Re-running the installer does the same. `LAMPSON_HOME` changes the install folder.
Requirements the installer handles for you: `synsema`, `git` (on Windows, Git for Windows also
provides the bash the tools use — the installer offers to install it with winget). Linux: the
`synsema` binary needs glibc ≥ 2.39 (Ubuntu 24.04+, Debian 13+, Fedora 40+).

**Docker** (the `bash` tool is then confined by the container too)

```bash
docker run --rm -p 8080:8080 -v "$PWD:/lampson/workspace" \
  -e LAMPSON_PROVIDER=deepseek -e LAMPSON_API_KEY=sk-... ghcr.io/kitecosmic/lampson
```

Or from a clone: `docker build -t lampson .` and use `lampson` as the image. `docker-compose.yml`
does the same with persistent sessions and memory.

> Status: developed and tested on Windows 11; the Docker image (Ubuntu 24.04) is built by CI. The Linux/macOS
> installer is written but not yet exercised on a real machine — issues welcome.

## Workspaces and the hub (how it runs)

```
lampson                         # in a project folder: registers it as a workspace (first time), makes sure the hub and
                                # the workspace's process are up, opens the terminal on it
lampson --web                   # same, then opens http://127.0.0.1:8080/w/<slug> in the browser
http://127.0.0.1:8080           # the workspaces screen: open one, create one (native folder dialog; a server-side
                                # browser on a VPS), turn them on/off, life policy
lampson --hub start|stop|status|logs|restart   # Lampson as a whole: hub + every workspace (+ the --domain edge)
lampson --install               # Windows: Scheduled Task at logon · Linux: systemd --user unit (Restart=always)
lampson --uninstall             # undo --install
```

The same from the browser: ⚙ → «Apagar o reiniciar» (`POST /api/hub/restart` · `/api/hub/shutdown`, the latter only
from this machine). Both run `cli.syn hub-reboot|hub-stop` detached (`workspaces.cli_later`), since the hub dies
halfway; `workspaces.stop_all` kills by port with one `proc.port_owners()` scan, and the edge is recognized by its
command line (`edge.syn`), not just by :443, which on a VPS may belong to nginx or caddy.

Why processes: in Synsema a tool's file capability is a literal path relative to the process cwd, so a workspace is
a directory `~/lampson/.lampson/ws/<slug>/` with a junction `workspace` → your project (plus junctions to the
install's `lib/`, `public/`, `skills/`, `plugins/`, `memory/`), and its own `.lampson/` state. Its process
(`synsema serve web.syn --port 471NN --bind 127.0.0.1`) only ever sees that folder. The hub (`hub.syn`, generated
from `hub.tpl.syn`, one proxy route per workspace) is the only listener you use: it serves the UI and forwards
`/w/<slug>/api/…` — SSE and the WebSocket terminal included (Synsema ≥ 0.6.12). Workspace processes are detached
from the hub, so the hub restarting by itself (after adding or removing a workspace) never kills them;
`lampson --hub stop|restart` does, on purpose. The hub is also the supervisor: every 15 s it starts what should
be alive and stops what is idle (⚙ → hours of inactivity, `0` = never; a workspace with enabled scheduled tasks or
policy «siempre vivo» stays up).

### Remote access: your phone, passkeys, your own domain

Lampson is also a PWA: open it on the phone and «Add to Home Screen». Who can get in:

- **This machine** — as always, nothing to type. It is *proven*, never assumed from what is missing: the peer is
  loopback, the request went through no proxy, and the raw `Host` is `localhost` / `127.0.0.1` / `[::1]`
  (`lib/origin.syn`). A tunnel connects from `127.0.0.1` too, but it brings forwarding headers and the public `Host`.
- **Another origin in the browser** — never, local or remote: a request whose `Origin` is not its own origin is
  refused by the hub and by every workspace. That closes CSRF, a WebSocket to the terminal opened from another
  page, and DNS rebinding.
- **Anything else** (a tunnel, the LAN, a domain) — needs the session of a **paired device**. Pairing: on the machine, hub → **dispositivos** → *emparejar* shows
  a one-time QR (5 min); the phone scans it and creates a **passkey** (fingerprint / face). After that it signs in
  with the passkey. The session renews itself while used: it expires after 30 days unused, and the passkey is asked
  again 90 days after the last passkey sign-in regardless (`SESSION_DAYS` / `SESSION_MAX_DAYS` in `lib/auth.syn`;
  renewal writes at most once an hour). Removing a device in the same panel cuts it off at once.
  A passkey is bound to the domain: if the address changes (a quick tunnel does on every run), pair again.
- `LAMPSON_WEB_TOKEN` (Bearer) still works for scripts.

State lives in `.lampson/auth/` (public keys and sign counters, session **hashes** — never the session itself).

**Reaching a home PC** (no public IP, NAT, a router you can't open): a tunnel, which dials out from the PC.
Recommended — a Synsema tunnel (`syn`, the platform CLI, signed in once): `syn tunnel 8080 --name lampson
--service` gives the hub a fixed `https://<id>-tunnel.synsema.app` (Pro: `--subdomain`) and keeps it up with the
computer (Startup folder on Windows, systemd on Linux, LaunchAgent on macOS; log in `~/.synsema/tunnels/`).
Tunnels, cloudflared and the `--domain` edge reach the hub over loopback; since engine v0.6.42 `serve` drops their
`X-Forwarded-*` unless the peer is trusted, so the hub declares `trust proxy ["127.0.0.1", "::1"]` and each workspace
binds `127.0.0.1` and declares the same `trust proxy` (the hub's proxy keeps the real origin for it). Lampson
therefore needs engine **0.6.42+**; the launchers check it. Tunnel the hub, never a workspace port (a workspace
refuses a public `Host`), and never a raw TCP tunnel (`ssh -R`, `ngrok tcp`): it leaves no trace to tell it apart.
Quick, to try it — `cloudflared tunnel --url http://localhost:8080` prints a `https://….trycloudflare.com`
address that changes on every start (pair again each time). Persistent — a named Cloudflare tunnel on your own
domain (free account, the domain's DNS on Cloudflare): dashboard → Zero Trust → Networks → Tunnels → create
`lampson`, run the `cloudflared service install <TOKEN>` it shows (a system service, starts with the PC), add a
public hostname → `HTTP localhost:8080`; plus `lampson --install` so the hub starts at logon too. Step by step:
the site's «On your phone» page. When the PC is off the tunnel still answers, with its own error page (Cloudflare
530/1033, 502/504) or `X-Synsema-Tunnel: offline`; the service worker turns those into Lampson's «Tu PC no
responde» screen instead.

**Your own domain (optional).** On a VPS with a public IP:

```
lampson --domain lampson.example.com --email you@example.com   # HTTPS on :443, free Let's Encrypt cert, auto-renewed
lampson --domain                                               # status
lampson --domain off                                           # back to plain :8080, as before
```

Needs a DNS `A`/`AAAA` record pointing to the server, ports 80 and 443 open, and on Linux without root
`sudo setcap cap_net_bind_service=+ep $(command -v synsema)`. It runs `edge.syn` (Synsema terminates TLS and
proxies to the hub at `127.0.0.1:8080`); the hub supervisor keeps it alive (retrying every 10 min after a failure,
Let's Encrypt rate-limits failed validations), the hub itself switches to `bind "127.0.0.1"`, and the pairing QR
uses the domain. Without `--domain` none of this runs. Workspace ports never leave loopback either way;
approval links use the same public URL and carry `/w/<slug>` automatically.

**Pairing from a terminal.** A VPS has no browser on "this PC", and pairing is only started from loopback.
`lampson --pair [https://public-url]` (over SSH) asks the hub for a code through `127.0.0.1` (`cli.syn pair` →
`POST /api/auth/pair`; with a URL it first saves it as the public one) and draws the QR in the terminal with
`lib/tools/qr.js` — the web's own `public/vendor/qrcode.js` under Node, half blocks with forced black-on-white
colours so a camera reads it on light and dark themes alike; the link is printed below it.

## Scheduled tasks and the resident process

Lampson can run things with nobody at the keyboard. Scheduled tasks run inside the workspace's process (the hub
keeps it alive while it has enabled tasks) — or inside the terminal REPL when no process is up (a background thread
ticks every 30 s). `lampson --install` makes the hub survive reboots.

Timezone, public URL and webhook are set from the ⚙ button of the web header (tabs: General · Aprobaciones a
distancia · Proveedor; stored in `lampson/.lampson/config.json`, `.env` wins) or from `.env`.

Create a task from the chat («todos los días a las 9 corré los tests y avisame» — the agent calls the
`schedule` tool and asks you to approve the task, showing exactly what will run and with which permissions),
from the web sidebar («Programadas» → +), or from the terminal (`/schedule add <json>`). Three kinds:

| kind | what runs | authorization |
|---|---|---|
| `plugin` | a tool of a plugin that is ON | turning the plugin on |
| `bash` | one fixed command (must finish on its own) | approved once, at creation |
| `prompt` | a full agent turn with your instructions and a profile (`build` / `review` / `plan` / `explore`) | the permission envelope: `strict` (dangerous → denied), `ask` (dangerous → approval request, denied if unanswered within `approval_timeout`, 2 h by default), `yolo` |

Schedules: `every 6h` · `every 30m` · `daily 09:00` · `mon,wed 08:30` · `weekdays 09:00` (local time; `LAMPSON_TZ`
overrides). Synsema's `cron_every` is a pure interval, so a 30 s tick in `web.syn` translates it to wall-clock time;
a run missed while the daemon was down executes when it comes back and is marked as late. State lives in
`.lampson/schedules.json`, logs in `.lampson/schedules/<id>.log`; a `prompt` run also leaves a normal session (`⏰ name`)
with its trace. `notify` = a webhook URL that receives each result as JSON.

**Approving from your phone.** Set `LAMPSON_PUBLIC_URL` (how this Lampson is reached from outside — a tunnel, a VPS,
or a Synsema edge with TLS in front) and `LAMPSON_WEBHOOK_URL` (+ `LAMPSON_WEBHOOK_SECRET`, HMAC-SHA256 in
`X-Lampson-Signature`). Every pending approval — from a scheduled run or from the chat — POSTs `{id, message, why,
expires_at, respond_link_yes, respond_link_no}`; forward the links wherever you read (n8n, a bot, a 6-line `.syn`).
`GET /approve/<id>/<token>?d=yes|no` is public on purpose: the 32-byte one-time token is the authorization, and it
dies with the deadline. `GET /api/approvals` (loopback) lists what is pending, never the tokens.

For a real server use systemd (`synsema serve web.syn`, `Restart=always`) instead of `synsema daemon`, which has no
boot start / crash restart. One box, several projects: one `web.syn` per project on its own port, behind a Synsema
edge that terminates TLS and routes by host (see the Synsema deploy docs).

## Use

```bash
cd /path/to/your/project
lampson                     # terminal REPL; the current directory becomes the workspace
lampson --web               # web UI at http://127.0.0.1:8080
lampson --agent plan        # start in plan (read-only) mode
lampson --yolo              # never ask for dangerous commands (--strict: deny them; --ask: default)
lampson --workspace /other  # pick a project without cd
lampson --help
```

### Headless: `lampson run`

The same agent without a UI: one message in, the answer (or the event stream) out. For apps, bots, scripts and
other agents. The design and roadmap live in [spec/engine.md](spec/engine.md).

```bash
lampson run "what does src/auth do?"                            # final answer on stdout
lampson run --agent plan "review the last commit"               # any built-in or project agent
echo "hola" | lampson run --agent shop --thread whatsapp:+54911… --json   # message from stdin, JSONL out
lampson run --session 20261016-122626 "and the tests?"          # continue a known session
```

- `--thread T` is the conversation's identity outside Lampson (a phone number, a ticket, `cto:task-17`). The
  same agent + thread always lands in the same session, so every customer has their own history.
- `--json` prints one JSON object per line: `session` first, then the loop's events (`assistant`, `tool_call`,
  `tool_result`, `tool_denied`, `usage`, `inbox`, `error`…), each with `agent` and `thread`, and `done` last
  with `{text, steps, usage, stopped, session}`.
- Nobody is there to approve, so anything that would ask is **denied** (the model sees it and says so). The mode
  is the flag (`--ask|--strict|--yolo`), else the agent's, else `strict`.
- Exit code: 0 ok · 1 the turn ended in an error · 2 bad usage (unknown agent, empty message).

**Agents are files.** Besides the built-ins (`build`, `plan`, `review`, `explore`), a project can define its
own in `.lampson/agents/<id>.agent.json` (the file name must match the id):

```json
{
  "id": "shop",
  "description": "Answers the bakery's customers",
  "base": "none",
  "system": "You are the assistant of Sol Bakery. Be brief and kind…",
  "tools": ["plugin_catalog_search", "plugin_orders_*"],
  "permission": "strict",
  "steps": 12,
  "budget_tokens": 60000,
  "model": {"provider": "", "model": ""}
}
```

`base: "lampson"` puts the coding agent's prompt (tools, project rules, AGENTS.md) before `system`; `"none"` uses
only `system`. `tools` is an exact allow-list — built-in tools by name, plugin and MCP tools by full name or a
`prefix_*` — and the model never sees anything else. Project agents also show up in `/agent` and the web.

In the REPL, `/` lists every command (`/agent`, `/ask` `/yolo` `/strict`, `/model`, `/config`,
`/files`, `/procs`, `/logs <name>`, `/stop <name>`, `/kill <pid>`, `/skills`, `/sessions`,
`/resume <id>`, `/tokens`, `/flags`). `!cmd` runs a command yourself.

The prompt is a real line editor (Synsema ≥ 0.6.11, falls back to plain `read_line` without a TTY):
typing `/` opens the command menu (recent ones first, filtered as you type), `Tab` completes the
command and then its arguments (files for `/image`, sessions, providers, processes, plugins, MCP/LSP
servers, flags), `↑↓` browse history or the menu, `Alt+Enter` inserts a newline, `Ctrl+O` shows the
last tool result in full, `Ctrl+U`/`Ctrl+W` clear the line/word, `Esc` closes the menu. Approvals are
an arrow-key menu (`permitir`/`denegar`, or `p`/`d`).

While the model thinks or a slow tool runs (a long `bash`, a sub-agent), a status line shows what is
running, the elapsed time and a bar that fills as you wait (`⠋ pensando  ▰▰▱▱▱▱▱▱▱▱ 12s`); it appears
after 0.4 s so instant tools do not flicker, and anything you type meanwhile lands in the prompt.

The terminal renders the model's markdown (headings, lists, tables, code fences) and shows every tool
result: `edit`/`write` print a line diff (`- red / + green`, line numbers, 2 lines of context); other
tools are collapsed to 15 lines. `/out [n]` prints the n-th last result of the turn in full and
`/verbose` toggles full output for every tool (saved in `.lampson/config.json`).

In the web UI the file tree opens files in an editor (`public/js/editor.js`): syntax colours by file type
(JS/TS, CSS, HTML, JSON, Markdown, Python, Rust, Go, shell, PowerShell, SQL, YAML, Dockerfile… via a
vendored highlight.js, plus Synsema from the TextMate grammar in the `kitecosmic/synsema` repo) and
`Ctrl+S` saves (`POST /api/fs {op:"write"}` → `lib/fs.syn`, only files that already exist, inside the
workspace). Before saving it re-reads the file: if the agent changed it meanwhile you choose to overwrite
or reload instead of clobbering it, and when the agent edits the file you have open and you have no local
changes it refreshes by itself. Unsaved edits survive switching files (kept as drafts until the page is
reloaded, which warns). Files over 200k chars open read-only; binaries (sqlite, images, fonts…) show a notice in the viewer instead of an error in the chat. Code fences in the chat are
highlighted the same way.

The project is mounted as `lampson/workspace` (an NTFS junction on Windows, a symlink elsewhere)
and every tool declares `file("workspace/*")` — that literal, named scope is what makes the
confinement real. Config, sessions and process logs live in the `lampson` folder, never in your project.

### Providers

| `LAMPSON_PROVIDER` | wire | endpoint |
|---|---|---|
| `openai` `deepseek` `kimi` `groq` `grok` `openrouter` `ollama` `glm` `glm-coding` | OpenAI | `{base_url}/chat/completions` |
| `anthropic` `minimax` | Anthropic | `{base_url}/messages` |

`glm` is Z.ai pay-as-you-go and `glm-coding` the GLM Coding Plan subscription: same key, different
endpoint. A Coding Plan key on `glm` answers `429 {"code":"1113","message":"Insufficient balance or no
resource package"}` — pick `glm-coding` instead; the key saved for `glm` is reused (and vice versa).
Both default to `glm-5.3-flash`, Z.ai's first natively multimodal GLM-5 (images, 1M context, 128K output,
faster than `glm-5.3`). Its thinking cannot be switched off, so Lampson sends `thinking.clear_thinking=false`
and echoes each step's `reasoning_content` back in the next request, as Z.ai recommends for tool loops.
Any compatible endpoint: set `LAMPSON_BASE_URL` (and `LAMPSON_WIRE` if the preset can't guess).
Model names are normalized to lowercase for providers whose APIs are case-sensitive (DeepSeek, OpenAI,
Anthropic, Groq, Kimi, Grok, OpenRouter — `DeepSeek-V4-Pro` would be a 400); MiniMax and Ollama keep
theirs. `/model` with no argument (or the model window in the web UI) lists what the provider's API
actually offers (`GET /models`), so you never type a name blind.
The API key is a Synsema `secret()`: the program can pass it as a header but never read or print it.
See `.env.example` for every knob (steps, token budget, compaction threshold, shell).

### Permissions

| level | examples | ask | yolo | strict |
|---|---|---|---|---|
| hardline | `rm -rf /`, formatting disks, fork bombs, force-push to main | blocked | blocked | blocked |
| dangerous | recursive deletes, `git reset --hard`, `sudo`, `curl \| sh`, `DROP TABLE`, writing `.env` | **asks you** | allowed | blocked |
| everything else | read, edit, tests, `git status`… | allowed | allowed | allowed |

Change the mode with the web selector, `/ask` `/yolo` `/strict`, or the launch flags — `.env` only
sets the default. The `bash` child process itself is not confined by Synsema; for a public deployment,
run Lampson in a container.

## Architecture

```
lampson.ps1 / .sh    launcher: resolves the workspace (cli.syn), ensures hub + process, opens terminal or browser
cli.syn              what launchers ask Synsema: ensure/list/hub-start/hub-stop/hub-restart (last line = JSON)
hub.tpl.syn          template of the hub (:8080): workspaces screen + API, supervisor tick, one proxy route per workspace
lib/workspaces.syn   registry (.lampson/workspaces.json), ws/<slug> dirs + junctions, detached processes, health,
                     life policy, folder picker (native dialog / server-side browser)
chat.syn             terminal REPL (colors, ↑↓ menus for approvals / setup / confirmations, `approve` without a TTY)
web.syn              one process per workspace: /w/:slug/api/… → SSE chat, sessions, tree, processes, schedules…
lib/term.syn         browser terminals: one supervisor agent per pty (survives the socket → survives F5),
                     bus bridge term.ctl.<id> / term.out.<id>, replay buffer, idle collection
public/              web UI (no build step, no dependencies; classic scripts served by `static`)
  index.html         markup only: header, the two side panels, the chat; loads css/ and js/ in order
  css/               tokens (fonts, palette, base) · layout (grid, header, panels, chat, composer) · sidebar · chat · panel
  js/core.js         shared state + helpers ($, esc, md, add, api, showPane/showText, inlineConfirm, debounce, empty)
  js/panel.js        THE modal component: one shell, three layouts (browse = search + list + detail, tabs, form)
  js/<view>.js       one file per thing on screen: sessions, chat, tree, terminal, procs, agents, memory, todo,
                     mcp, lsp, plugins, schedules, approvals, config (+ provider), update, events (SSE), app (boot)
lib/
  provider.syn       config from .env · chat(cfg, messages, catalog) · retry with backoff
  loop.syn           run_turn(): LLM → tool calls → permissions → call_tool → results → repeat; doom-loop guard; compaction
  tools.syn          tool registry (allow-list) + JSON-Schema catalog + per-profile subsets
  tools/<x>.syn      one tool per file: read write edit ls find grep bash process skill
  tools/common.sh    shared shell helpers (kill process trees on Windows/unix)
  tools/proc.sh        ports, command line of a pid, kill a foreign pid tree (the managed processes are native)
  agents.syn         profiles (build / plan / review / explore / worker) + `delegate` (sub-agents: batch, background, inbox, steer/stop)
  permission.syn     evaluate(tool, args, mode) → allow | deny | ask
  prompt.syn         system prompt (rules, tools, environment, skills index, AGENTS.md of the project)
  skills.syn         SKILL.md index (harness / project / local)
  session.syn        .lampson/sessions/<id>.json
  tree.syn · git.syn workspace tree, git status
skills/              built-in skills: lampson (how the harness works), synsema, debugging
tests/mock_llm.syn   scripted fake LLM (both wires) for end-to-end runs without an API key
unit.test.syn        unit tests — run them with tests/run.ps1 · tests/run.sh (throwaway workspace)
```

### The loop

```
while steps < max_steps and tokens <= budget
    r = provider.chat(cfg, messages, catalog)        -- last step: no tools → forces a final answer
    messages += assistant(r.text, r.tool_calls)
    if no tool_calls → return
    for each call:
        doom loop (3× identical) → error back to the model
    50% of the token budget → nudge (stop exploring, act); 90% → final answer without tools
        permission.evaluate → deny | ask | allow
        out = call_tool(registry[name], args)          -- least-privilege; errors go back as text
        messages += tool(id, out)                      -- everything is kept, including failures
```

### MCP servers

`lib/mcp.syn` is a stdio MCP client. Config, in the format you already have elsewhere:

```json
{"mcpServers": {"github": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"],
                           "env": {"GITHUB_TOKEN": "…"}}}}
```

- `lampson/.lampson/mcp.json` is **global**: lampson is installed once, so a server declared there is
  available in every repo you open. `workspace/.lampson/mcp.json` is per project (a server with the same
  name overrides the global one). `"disabled": true` keeps an entry without starting it; `"cwd"` defaults
  to the workspace.
- Each server runs inside a supervisor `agent` (like managed processes): `initialize` → `tools/list`,
  then requests travel over the bus (`mcp.req.<server>` / `mcp.res.<server>.<id>`). State on the
  blackboard (`mcp:<server>`), status in `/mcp` and the web sidebar; a server that dies shows `error`.
- Tools appear to the model as `mcp_<server>_<tool>` with the server's JSON Schema. `build`/`worker` see
  all of them; `plan`/`review`/`explore` only those marked `readOnlyHint`. Every call goes through
  `permission.syn`: **ask** by default, allow in yolo, deny in strict — and lands in the session trace.
- Not yet: HTTP/SSE transports, resources/prompts, sampling.

### Computer use

`lib/computer.syn` turns the desktop into one tool, `computer_use`, on top of an external driver
([cua-driver](https://cua.ai/docs/how-to-guides/driver/install): an MCP server over stdio that reads the
accessibility tree of any window and posts input to it in the background — your cursor never moves, focus
never changes). Lampson does **not** install the driver: turn the tool on (`⚙ → Computer use` in the web UI,
`/computer-use on` in the terminal) and both show the official install command while it is missing. The
tool enters the model's catalog — and the `computer-use` skill the index — only when it is on AND the driver
is found (`LAMPSON_COMPUTER_DRIVER` overrides the lookup; `LAMPSON_COMPUTER_USE=1` in `.env` forces it on).

- One tool, many actions: `windows` → `see(pid, window_id)` (element tree; `screenshot=true` adds a PNG) →
  `click element=N` / `type` / `key` / `hotkey` / `scroll` / `drag` / `set_value` → `see` again. Web pages go
  through the driver's typed route: `prepare(pid)` once (an isolated browser by default; the
  `computer_grant_profile` setting lets it attach to your signed-in browser), `browser` → `page` (semantic
  refs) → `navigate` / `page_click` / `page_type` / `page_scroll`; `page_text` reads any browser window with
  no setup at all.
- The driver runs inside a supervisor agent started on the first call (state in `computer:driver` on the
  blackboard, requests over the bus, like MCP servers) and dies with lampson. Screenshots reach the model as
  an image attached to a user message when the provider has vision (only the latest keeps its image), as a
  note otherwise; `max_image_dimension` is the driver's.
- Enforced in code, not only in the prompt: shortcuts that open or close tabs/windows are refused (one tab —
  `navigate` in the tab you have; searches go through `fetch` on DuckDuckGo's HTML endpoint, no API key), a
  tab budget (`computer_max_tabs`, 5 by default), no lock/logout/close-app keys, no shell commands typed into
  terminal windows.
- Permissions: reading (windows, trees, screenshots, page text) never asks; `launch`, `raise` and `prepare`
  ask every time; every other action asks once per run (yolo allows, strict denies). The driver's telemetry
  is switched off through its environment.
- `act(goal, pid+window_id | target_id+tab_id[, text, enter, steps, query])` — the "jev-use" recipe from
  trycua/cua (`lib/computer_judge.syn`, pure and unit-tested): the harness observes, builds a CLOSED list of
  candidates (known role classes — button, checkbox, radio, popup, menu item, link, tab, text field, option —
  enabled, sized, labelled, label ≠ value, outside the title bar; readable stable ids like `button Guardar`,
  never indices; a cap of 32 ranked by overlap with the goal) plus the reserved `reobserve` / `abstain`, asks
  the [decision judge](#the-decision-judge) one `choose … or nothing`, and runs the pick only past a gate
  (p ≥ 0.6 and a 0.15 margin over the runner-up). Otherwise it hands the model its best candidates with their
  `element=N` / `ref`. Controls whose label reads delete/send/buy/close (English and Spanish, whole words)
  are never offered — the model does those by hand, through the normal approval. Text always comes from the
  model (`text`), never from the judge; `enter=true` presses Enter after a text field (search boxes). On a
  page, when the judge hesitates or sees nothing, `act` looks once more with `query=<the goal's keyword>`:
  the full snapshot leaves out what is far from the viewport and sometimes whole fields. The judge never
  decides that the task is done; every result says so and names what it picked and how sure it was.
  `page_select` also asks the judge when no option matches the requested text.
- Measured on 2026-09-28 (Windows, Spanish UI): Jev picked right 30/30 across English and Spanish goals at
  ~0.3 s; searching MercadoLibre was one `act` call (100 %, 0.4 s) and each field of a Google Form ~0.3 s.
  Synsema's local `laya` backend (the `english` checkpoint) chooses by the option's ID and ignores its
  description — hence readable ids — and on a Spanish UI it was wrong with 100 % confidence, so the gate
  does not protect there. `navigate` waits 1.5 s more after refs appear: React pages re-render on
  hydration and swallowed what was typed right away.

### The decision judge

`lib/judge.syn` — a System One model that answers typed questions with probabilities (Synsema's `judge`
block: `whether` / `choose` / `rate`), configured like a provider credential, not as part of any tool:
`judge` = `off | jev | laya` and `judge_model` in `config.json` (`LAMPSON_JUDGE`, `LAMPSON_JUDGE_MODEL` in
`.env`; the first-day names `computer_judge*` are still read), the TypeSafe key as `keys.typesafe` (or
`TYPESAFE_API_KEY`). Set it in ⚙ → Juez de decisión (`GET/POST /w/:slug/api/judge`) or with
`/judge [off|jev|laya] [folder]` in the terminal, which asks for the key or the checkpoint folder.

Synsema reads `SYNSEMA_JUDGE_PROVIDER` / `SYNSEMA_JUDGE_MODEL` / `TYPESAFE_API_KEY` from the process
environment when it starts, and a program cannot change them afterwards, so `settings.judge_env()` turns the
setting into environment for whoever launches a process: `workspaces.start_ws` (the web) and `cli.syn
ensure` → `lampson.ps1|sh` (the terminal). Saving in the web restarts the workspace by itself
(`workspaces.restart_ws_later` → `cli.syn ws-restart`, detached); the terminal applies it on the next
start. `judge.status()` tells configured from live (`restart: true` when they differ). Anything in Lampson
can gate on `judge.on()` and ask with `require judge`; today only computer use does.

### LSP (language servers)

`lib/lsp.syn`, same shape as the MCP client (deepseek-harness `packages/lsp` was the reference: the harness
installs nothing, the user declares a server per language, it starts lazily, and the model gets a closed
set of operations — no raw JSON-RPC). Config:

```json
{"servers": {"typescript": {"command": "npx", "args": ["--yes", "typescript-language-server", "--stdio"],
                            "languages": {".ts": "typescript", ".tsx": "typescriptreact"}}}}
```

- `lampson/.lampson/lsp.json` is global, `workspace/.lampson/lsp.json` per project. Presets (`/lsp add
  <name>`, or the sidebar): typescript, python (pyright), rust (rust-analyzer), go (gopls), css, html.
  `cwd` defaults to the workspace; `env` and `"disabled": true` as in MCP. On Windows a bare `npx`/`npm`
  command is retried as `.cmd`. The typescript preset needs `typescript` in the project's `node_modules`
  (any TS project has it) — verified against a real `typescript-language-server` via `npx`.
- One supervisor `agent` per server; stdio with `Content-Length` framing (`line_mode: false`, byte-exact
  cut); server→client requests (`workspace/configuration`, `client/registerCapability`…) are answered with
  `null`, notifications (diagnostics) ignored. `rootUri` is the real project path (`LAMPSON_WORKSPACE`),
  results come back relative to it (case-insensitive on Windows, `%3A` decoded).
- Tool `lsp(op, path, line, character)` — `symbols` (hierarchical outline with line ranges), `definition`,
  `references` (declaration included), `implementation`, `hover`. Each query opens the document
  transiently (`didOpen` → request → `didClose`), positions are 1-based like the editor. Read-only: allowed
  in every mode and profile. Test: `lsp_test.syn` against `tests/mock_lsp.js`.

### Audio dictation

Click the **microphone** in the web composer. The waveform follows the microphone level
and the counter shows the time recorded. Record for up to one minute and click **Transcribir**.
Lampson processes the recording in the background and appends the text to your draft.
Microphone access requires HTTPS or localhost.

Choose the transcriber in **Settings → Dictado**. OpenAI uses a separate API key
and sends the recording to its transcription API. Lampson selects a dictation model
and offers a selector when the key has access to several compatible models.
Whisper local runs on the Lampson
host with an installed `whisper-cli` and the path to a downloaded Whisper model file.
The Dictado panel links to the [whisper.cpp releases](https://github.com/ggml-org/whisper.cpp/releases)
and the [multilingual model downloads](https://huggingface.co/ggerganov/whisper.cpp/tree/main).
Small Q5 is a 190 MB starting point. Large v3 Turbo Q5 is 574 MB and Large v3 is 3.1 GB.
On Windows, extract the entire executable archive for the host architecture. On macOS,
use `brew install whisper.cpp`. On Linux, use the matching Ubuntu package, Homebrew
or the upstream build instructions. Add the executable to the server's PATH, or set
`LAMPSON_WHISPER_CLI` to its full path in `.env`.
**NVIDIA Parakeet TDT v3 Q4** is another local option for multilingual dictation.
Download the [356 MB model](https://huggingface.co/ggml-org/parakeet-GGUF/blob/main/ggml-parakeet-tdt-0.6b-v3-q4_0.bin)
and configure the path separately from Whisper. It uses `parakeet-cli` from whisper.cpp.
Set `LAMPSON_PARAKEET_CLI` if the executable is outside PATH. Local engines use the
acceleration supported by the installed build and available hardware.
The local recording and transcript files are removed after the transcription.
`LAMPSON_DICTATION_OPENAI_KEY` can supply the remote key without storing it in the web settings.
`LAMPSON_DICTATION_OPENAI_URL` optionally selects an OpenAI-compatible transcription endpoint.

### Voice mode

Open **Modo voz** in the composer to start listening in the current conversation.
Lampson submits after a pause in speech and listens again when the reply finishes.
**Enviar audio** submits immediately.
Returning to chat pauses voice playback while the agent keeps working. Reopen **Modo voz**
in the same conversation to hear the pending reply. Use **Interrumpir** to request a stop.
The voice screen follows the microphone and speaker levels and shows any approval
the agent needs. **Interrumpir** stops playback immediately and requests a stop
if the agent is still working. The conversation stays in the current chat.
Lampson uses the transcriber configured under **Dictado**. On Windows it uses an
installed system voice by default. To use [Piper](https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/CLI.md), set `LAMPSON_VOICE_PIPER_MODEL`
to the path to an ONNX voice with its matching `.onnx.json` alongside it. Set
`LAMPSON_VOICE_PIPER_CLI` if the executable is outside PATH. The Windows voice
language defaults to `es` and can be set with `LAMPSON_VOICE_LANGUAGE`.

See [the voice API](spec/voice.md) to give a device its own microphone, playback
and conversation controls.

### Plugins (your own tools)

`lib/plugins.syn`. Synsema has no dynamic `use` (on purpose: no supply chain inside the process), so a plugin
never loads into lampson — every call is **one child process that ends**, the "safe runner" pattern from
the Synsema sandbox docs. `plugins/<name>/plugin.json`:

```json
{"name": "hello", "description": "greets", "kind": "syn", "entry": "plugin.syn",
 "caps": "file.read=workspace/*", "timeout": 60,
 "tools": [{"name": "greet", "description": "…", "parameters": {"type": "object", "properties": {"who": {"type": "string"}}}, "readonly": true}]}
```

- `kind: "syn"` runs `synsema run --cap-set stdout,time,env=PLUGIN_*[,caps] <entry>`: the ceiling is the
  manifest you approved when you turned it on; a `require` above it in the plugin's code fails with
  *above the host ceiling* — nothing escalates from inside. `kind: "exec"` runs `"command"` as is (no
  language ceiling — which is why enabling is always a human decision).
- The tool call travels by env: `PLUGIN_TOOL`, `PLUGIN_ARGS` (JSON), `PLUGIN_DIR`, `PLUGIN_WORKSPACE`; the plugin
  prints its result to stdout. Exit ≠ 0 or timeout → `ERROR:` for the model.
- Discovery: `plugins/` (global) and `workspace/.lampson/plugins/` (project; same name overrides). State in
  `.lampson/plugins.json` — **off by default**. On/off: web top bar, `/plugins on|off <name>`, or the model's
  `plugin(action=enable)` which always asks. Plugin tools: ask by default, allow in yolo, deny in strict;
  `readonly` ones also reach `plan`/`review`/`explore`. Example: `plugins/example-hello/`.
- The agent can build plugins itself: `plugin(action=create, name, manifest, files)` writes a project plugin,
  validates the manifest and runs `synsema check` on a syn entry — define-and-validate only, like dsh's
  `cordis_define`; turning it on is still yours (`cordis_run`'s approval, here `enable` → ask).
- **Renamed from "lamps" (2026-09-01).** The name now belongs to [lamps.sh](https://lamps.sh) — portable
  capability units with an enforced ceiling, for any MCP agent — and lampson's local, any-language,
  no-ceiling folders are *plugins*. Compat, for now: `workspace/.lampson/lamps/<name>/` is still discovered
  (flagged `legacy` in the UI and `/plugins`), a missing `plugin.json` falls back to `lamp.json`,
  `.lampson/lamps.json` is read when `.lampson/plugins.json` does not exist yet (writes go to the new file),
  the child also gets `LAMP_TOOL`/`LAMP_ARGS`/`LAMP_DIR`/`LAMP_WORKSPACE` (the base ceiling includes
  `env=LAMP_*`), scheduled tasks saved with `type: "lamp"` still run, and `/lamps` is an alias of `/plugins`
  with a hint. The launchers move user folders left in the global `lamps/` to `plugins/` once.

### Keeping the model aware of what it did

Borrowed from the harness that does each part best (see `notes/*.md`):

| Problem | Mechanism | From |
|---|---|---|
| A huge tool result floods the context | **Spill**: results over 10k chars are saved whole to `.lampson/spill/<call>.txt`; the model sees head + tail + the path (`read` is exempt, it pages) | deepseek |
| Old results are re-sent with every call | **Receipts**: before each model call, tool results beyond the last 40k tokens become one line — `[bash result pruned: exit code 0 · 412 lines/18k chars · Full result saved to …]` | hermes / opencode |
| Same call, same args, again and again | **Repeat reminder**: 3rd and 5th identical call (canonical JSON) still run but carry a reminder; the 8th is refused | deepseek / opencode |
| Budget runs out silently | 80 %: a notice appended to the latest tool result (no new user message, cache stays warm); 95 %: last step without tools, summary required | hermes / opencode |
| Edits a file it never read, or one that changed | **Observation gate in code**: `read` records the file hash; `edit`/`write` on an existing file are rejected without it, or if the file changed since | deepseek |
| Loses the plan | `todo` tool (whole-list replacement, one `in_progress` at a time, scoped to the session like the three references); re-injected only after context compaction, active items only | hermes, opencode |
| Reads the whole project before touching anything | **Exploration cap** (ours): after 12 read-only calls in a row (read/ls/find/grep) without an edit/write/command the result carries a warning; after 24 they are refused until it acts (`LAMPSON_EXPLORE_CAP`) | — |

### Sub-agents

`delegate(tasks=[{agent, brief, context}…], background?)` — or `action=list|steer|stop|result`.

- **Batch, in parallel**: each task runs `loop.run_turn` in its own thread (`parallel_map`, 4 at a time,
  max 6 per call) with a fresh history, the profile's toolset and *no* `delegate` (depth 1). The parent
  gets one consolidated report; every child writes `.lampson/agents/<id>.log` (tail it) and `<id>.json`.
- **Background**: returns the ids at once; the child runs inside a Synsema `agent` (own interpreter) and
  its report enters the parent's **inbox**: `loop.run_turn` checks `opts.inbox_fn` before every model call
  and appends pending reports as new `user` messages (never mutating past context — prefix cache intact);
  in the terminal an idle parent gets an automatic turn (max 3 in a row, reset by real input).
  `steer` = text the child reads before its next step; `stop` = cut and return the partial report.
- **Permissions**: a child never asks the user — it runs `strict` (dangerous → denied with the reason;
  it reports the limitation) or `yolo` if `LAMPSON_PERMISSION=yolo`. Reports are self-reports: the
  prompt tells the parent to verify (read the file, run the test) before claiming success.
- **History**: finished sub-agents are pruned (older than 30 min, or beyond the last 10) whenever a new one
  is delegated or the list is shown; the test suite cleans its own.
- **Live UI**: `GET /api/events` is an SSE stream fed by the Synsema bus — process supervisors publish every
  log line and status change (`proc.<name>`), sub-agents their start/steps/end (`subagent.*`) — so the web
  panels and open logs refresh on events, not on timers (timers stay only as a slow fallback).
- Runtime detail: a Synsema `agent` only sees its spawn parameters, the builtins and the *top-level* tasks
  of the entry program, so `chat.syn`/`web.syn` define `task lampson_subagent(spec)` as the child's door.

### Adding a tool

`lib/tools/<name>.syn` exporting `task tool(...)` (its `require` lines at the top of the body) and
`let SPEC` (JSON Schema); register it in `lib/tools.syn` and in the profiles of `lib/agents.syn`.
`synsema check chat.syn` validates the whole graph. There is deliberately no dynamic loading: the
allow-list is a file you can read.

### Skills

A folder with `SKILL.md` (`name:` + `description:` front matter) — the [Agent Skills](https://agentskills.io)
format, so anything published on [skills.sh](https://skills.sh) works as-is. The system prompt carries only
the index; the content enters the context when the model calls `skill(name)`. Search order (later wins):
`~/.agents/skills`, `~/.claude/skills` (global) < `skills/` (harness) < `.claude/skills`, `.agents/skills`,
`skills/` of the project < `.lampson/skills/` of the project (local, not committed).

**Installing external skills** — the agent can do it for you: ask *"install the frontend-design skill from
anthropics/skills"* and it calls `skill(action=install, source, name, scope=global|project)`, which runs the
standard installer below. Installing is **always human-in-the-loop** (it asks even in yolo mode; strict denies
it) because it brings third-party instructions and scripts onto your machine. Global (default) means
`~/.agents/skills`: a Go skill installed once serves every Go project. Or do it yourself:

```bash
npx skills add anthropics/skills --skill frontend-design      # → ./.agents/skills (this project)
npx skills add anthropics/skills --skill frontend-design -g   # → ~/.agents/skills (every project)
npx skills list · npx skills update · npx skills remove
```

The home folders are mounted as junctions/symlinks under `.lampson/skills-global` and
`.lampson/skills-claude` by `lampson.ps1` / `lampson.sh` (a capability cannot point at a dynamic path).

### Testing without an API key

```bash
synsema serve tests/mock_llm.syn
LAMPSON_PROVIDER=openai LAMPSON_WIRE=openai LAMPSON_BASE_URL=http://127.0.0.1:8765/v1 LAMPSON_API_KEY=x lampson
tests/run.sh          # Windows: .\tests\run.ps1
```

The unit tests write into `workspace/`, so the runner mounts a temporary folder for them and
restores your project afterwards; `unit.test.syn` refuses to run on anything else.

## Synsema runtime notes (v0.6.7)

Things that cost time and are handled in the code:

- `file("./*")` behaves like `"*"` (whole disk); `file("dir/*")` confines — hence the `workspace` mount.
- `http_post` with a map body sends `text(map)`, not JSON → always `json_encode` + `Content-Type`.
- Responses expose `status, ok, body, headers` (no `json`); on network error `status 0` + `error`.
- `number()` returns floats → `floor()` for every integer that goes on the wire.
- `run()` hangs forever if the command leaves a descendant holding stdout (Windows inherits handles)
  and its timeout only kills the direct child → the `bash` tool and the `process` tool use `proc_spawn`
  (v0.6.9): events per line, real deadline, `proc_close` kills the whole tree (Job Object / process group).
- Under `serve`, a `proc_spawn` made in a handler dies with the request. A managed process therefore lives
  inside an `agent` (own lifecycle: verified under `run` and `serve`): state on the blackboard
  (`proc:<name>`), stop via `bus_publish("proc.stop.<name>")`, output drained to `.lampson/proc/<name>.log`.
  Processes die with lampson (`/exit` publishes `proc.stop_all`; Ctrl-C under serve → `agent_stop`).
- Git Bash (MSYS) has two process trees: `bash -c "a && npm run dev"` execs its last command, so the
  MSYS pid shows as `cmd`/`node` (never trust the name to decide liveness — compare the WINPID), and native
  grandchildren (`npm.cmd → cmd → node`) are invisible to MSYS `ps` → `kill_tree` (foreign pids only) does
  `taskkill /T /F` per WINPID. The managed log ends with `[process exited with code N]`; `bash` refuses
  server-looking commands and points to `process`.
- `localhost` may resolve to IPv6 while `serve` listens on IPv4 → use `127.0.0.1`.
- Reserved words that bite: `reason task ask stop decide analyze generate show approve confirm`.
- `and`/`or` short-circuit only from Synsema v0.6.10 (before, `contains(m, "k") and m["k"]` exploded — the code still nests `when` for that); a task named `run` shadows the builtin (and a module task named `read`/`write` breaks `read_file`/`write_file` calls in sibling tasks); modules cannot import `../`; `split(s, "")` is an error; `slice` past the end errors.

