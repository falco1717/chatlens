# Configuration reference

Every setting ChatLens reads, in one place. Most installs only need the first few rows of the
server table (`CHATLENS_PUBLIC_URL`, `CHATLENS_AUTH`), which `.env.example` already lists.

- **Docker (hosted):** put server settings in `.env` next to `compose.yaml` (start from
  `cp .env.example .env`). Apply a change with `docker compose up -d`.
- **Local (on your PC):** set them in the shell before `node server.mjs`, for example in PowerShell
  `$env:CHATLENS_PORT = '4500'; node server.mjs`.
- **PC agent:** it reads `config.json` in its own folder; environment variables override the file.

## Server

"Image default" is what the Docker image sets (see `Dockerfile`); you normally leave those alone.

| Variable | Default (local) | Image default | What it does |
|---|---|---|---|
| `CHATLENS_PUBLIC_URL` | (none) | (none) | The full address you open ChatLens at, e.g. `https://chatlens.example.com`. ChatLens answers requests for this host name, prints it with the setup code, puts it in the **Add a PC** command (so new PCs connect to it) and in Android install links, and the Caddy override uses it as its site address. Without it, those use the address of the browser's request. |
| `CHATLENS_ALLOWED_HOSTS` | (none) | (none) | More host names to answer to, comma separated, as `host` or `host:port` (no `https://`). `127.0.0.1:<CHATLENS_PORT>` and `localhost:<CHATLENS_PORT>` are always allowed, and the same with `CHATLENS_HOST_PORT` when it is set. Any other host gets a 421 page. |
| `CHATLENS_AUTH` | `none` on 127.0.0.1, else `builtin` | `builtin` | Who checks that a visitor is the owner: `builtin` (ChatLens's own password page), `proxy` (a login proxy in front already did; ChatLens lets every request through), `none` (no sign-in; only for 127.0.0.1). An unknown value falls back to `builtin`. See [SECURITY.md](SECURITY.md). |
| `CHATLENS_ADMIN_PASSWORD` | (none) | (none) | `builtin` only: sets the owner password on first start instead of the setup code. At least 8 characters. Ignored once a password exists; remove it afterwards. |
| `CLAUDE_CODE_OAUTH_TOKEN` | (none) | (none) | The Claude login for ChatLens's built-in assistant on the server (`claude setup-token`). A token saved in **Settings → Account → Claude account** takes precedence. Not needed locally (the assistant uses your Claude Code login). |
| `ANTHROPIC_API_KEY` | (none) | (none) | Alternative to the token above: the assistant then uses an API key (billed per use). |
| `CHATLENS_PUSH_SUBJECT` | `mailto:admin@localhost` | same | Contact the push services see for this server's notifications: `mailto:you@example.com` or an `https://` URL. |
| `CHATLENS_SERVER_NAME` | the computer's name | `the server` | How messages and the assistant's instructions name the server. |
| `CHATLENS_PC_NAME` | `the user's PC (<name>)` | `the user's PC` | How the assistant's instructions name your PC. |
| `CHATLENS_CONTEXT` | (none) | (none) | Extra text added to the assistant's instructions (anything it should know about your setup). |
| `CHATLENS_PROJECTS_HOME` | (none) | (none) | Local only: the folder your projects live in, mentioned to the assistant when Full tools is on. |
| `CHATLENS_PORT` | `4477` | `4477` | Port ChatLens listens on (inside the container). To publish a different host port use `CHATLENS_HOST_PORT` instead. |
| `CHATLENS_HOST_PORT` | (none) | (none; `compose.yaml` passes it) | The port Docker publishes ChatLens on. When set, `127.0.0.1:<port>` and `localhost:<port>` are answered too. |
| `CHATLENS_HOST` | `127.0.0.1` | `0.0.0.0` | Address ChatLens listens on. Anything other than loopback turns on `builtin` sign-in unless `CHATLENS_AUTH` says otherwise. |
| `CHATLENS_HOSTED` | (unset) | `1` | `1` = server mode: chats come from attached PCs (Settings → PCs) instead of this computer's own folders, and replies run on those PCs. |
| `CHATLENS_DATA_DIR` | `./data` | `/data/app/state` | ChatLens's own state: password hash, sessions, conversations, settings, paired PCs, push keys, uploads, the key that signs Android install links. Paired PCs' chat mirrors go next to it, in `../pcs/`. |
| `CHATLENS_WORKSPACE` | `./workspace` | `/data/app/workspace` | Scratch folder the built-in assistant works in. |
| `CHATLENS_BRIDGE_DIR` | `<data>/bridge` | `/data/bridge` | Hosted: queue of "run this on the PC" jobs and their output. |
| `CHATLENS_PROJECTS_DIR` | `~/.claude/projects` | `/data/sync/projects` | Local: the Claude Code transcripts to show. Hosted: where the optional SSH sync mode mirrors a PC (its `desktop.json`, `live.json` and `last-sync.json` sit in the parent folder). |
| `CHATLENS_DESKTOP_DIR` | `%APPDATA%\Claude\claude-code-sessions` | (unused) | Local: the Claude desktop app's session files (titles, folders, sidebar). |
| `CHATLENS_DESKTOP_FILE` | (none) | (unused) | Local only: read desktop-app metadata from one JSON file (as the PC agent writes it) instead of `CHATLENS_DESKTOP_DIR`. Hosted servers read each PC's own `desktop.json` (the SSH-synced PC's sits next to `CHATLENS_PROJECTS_DIR`) and ignore this. |
| `CHATLENS_BG_CAP_MS` | `7200000` (2 h) | same | Local: how long a chat's Claude process may keep running background work after a reply before ChatLens stops it. |
| `CHATLENS_PROMPT_TIMEOUT_MS` | `900000` (15 min) | same | Local: how long a permission card waits for your answer before the request is denied. |
| `HOME`, `CLAUDE_CONFIG_DIR` | your home | `HOME=/data/app/home` | Where the assistant's Claude Code keeps its `.claude` folder (its own sessions, and `.credentials.json` if you sign in inside the container). |

### Docker Compose settings (`.env`, used by `compose.yaml`, not by ChatLens)

| Variable | Default | What it does |
|---|---|---|
| `CHATLENS_UID`, `CHATLENS_GID` | `1000` | The user the container runs as. It must own `./chatlens-data` (`id -u`, `id -g` show yours). |
| `CHATLENS_HOST_PORT` | `4477` | Host port published on 127.0.0.1. `compose.yaml` also passes it to ChatLens, so `http://127.0.0.1:<port>` works without adding it to `CHATLENS_ALLOWED_HOSTS`. |
| `TZ` | `UTC` | Time zone (IANA name) for log times and the assistant. |
| `COMPOSE_PROJECT_NAME` | `chatlens` in `.env.example` (else the folder name) | The name Compose gives this install's containers, network and volumes. Two installs with the same name are one to Compose: starting one replaces the other's containers. Give a second ChatLens on the same host its own name (and its own `CHATLENS_HOST_PORT`). |
| `COMPOSE_FILE` | `compose.yaml` | Set to `compose.yaml:deploy/caddy/compose.caddy.yaml` to add Caddy for automatic HTTPS. |

### Android build (`android/build-apk.sh`)

| Variable | Option | What it does |
|---|---|---|
| `CHATLENS_PUBLIC_URL` | `--url` | The https address the app opens (also read from `./.env`). |
| `CHATLENS_PACKAGE_ID` | `--package-id` | Android package id; default made from the host name (`chatlens.example.com` gives `com.example.chatlens.app`). |

The other options (`--data-dir`, `--state-dir`, `--work-dir`, `--version`, `--version-code`, `--clean`)
are described in [ANDROID.md](ANDROID.md).

## PC agent (Windows)

A PC added from **Settings → PCs → Add a PC** keeps its settings in
`%LOCALAPPDATA%\ChatLens\agent\config.json` (`{"server": ..., "pcId": ..., "token": ...}`), written by the
installer. An agent run from a repository checkout (SSH mode) reads `%LOCALAPPDATA%\ChatLens\config.json`.

| Variable | `config.json` key | Default | What it does |
|---|---|---|---|
| `CHATLENS_SERVER` | `server` | (none) | HTTPS mode: ChatLens's address. |
| `CHATLENS_TOKEN` | `token` | (none) | HTTPS mode: this PC's access key (made when it was paired; the server keeps only a hash). |
| `CHATLENS_SYNC_HOST` | `host` | (none) | SSH mode: SSH destination, e.g. `me@server.example.com` (key-based login). Used only when no `server`/`token` is set. |
| `CHATLENS_SYNC_ROOT` | `remoteRoot` | `/opt/chatlens/sync` | SSH mode: mirror folder on the server (mount it into the container at `/data/sync`). |
| `CHATLENS_SYNC_RECEIVER` | `receiver` | `/opt/chatlens/receiver.py` | SSH mode: path of `sync/receiver.py` on the server. |
| `CHATLENS_SYNC_BRIDGE` | `bridge` | `/opt/chatlens/bridge` | SSH mode: job folder on the server (the container's `/data/bridge`). |
| `CHATLENS_SSH` | (none) | `C:\Windows\System32\OpenSSH\ssh.exe`, else `ssh` | SSH mode: the ssh client to use. |
| `CHATLENS_CLAUDE` | `claude` | the newest Claude Code on the PC | A specific `claude.exe` for replies. By default the agent picks the newest of `~\.local\bin\claude.exe` and the copies the desktop app keeps in `%APPDATA%\Claude\claude-code\`. When it finds neither, it runs `claude` from `PATH` (the log says `Claude Code ... from PATH`). |
| `CHATLENS_AGENT_NAME` | `name` | the PC's host name | The name this PC has in Settings → PCs. Normally unset: the installer and the agent both use the host name Node reports (`[System.Net.Dns]::GetHostName()`, not the upper-case `%COMPUTERNAME%`). Set it when the installer runs to give a test agent its own name; the installer saves it in `config.json`. |
| `CHATLENS_SYNC_CONFIG` | (none) | see above | Read the config from another file (an agent started this way never updates itself). |
| `CHATLENS_AUTO_UPDATE` | `autoUpdate` | on for installed agents | `0` / `false`: an agent installed by **Add a PC** stays on its current files instead of updating itself when the server's agent changes ([INSTALL.md, Updating](INSTALL.md#updating)). Agents run from a git working copy never update themselves. |
| `CHATLENS_BG_CAP_MS` | (none) | `7200000` | As on the server (above), for replies run on this PC. |
| `CHATLENS_PROMPT_TIMEOUT_MS` | (none) | `900000` | As on the server (above), for replies run on this PC. |
| `CLAUDE_CODE_DISABLE_AUTO_MEMORY` | (none) | (none) | Claude Code's own switch; ChatLens only reads it to show the Auto memory setting. |

The installer (`/agent/install.ps1`) reads three variables, meant for testing: `CHATLENS_AGENT_DIR` installs into
another folder instead of `%LOCALAPPDATA%\ChatLens\agent`, `CHATLENS_AGENT_STARTUP=0` adds no Startup shortcut, and
`CHATLENS_AGENT_NAME` names the PC (above).
Beside the agent, `update-state.json` remembers failed self-updates (and `.update\` / `.previous\` exist briefly
during one).

The agent also uses the standard Windows folders: `%USERPROFILE%\.claude` (transcripts, live sessions),
`%APPDATA%\Claude` (desktop app) and `%LOCALAPPDATA%\ChatLens` (its log, lock and undo snapshots).

**A test agent with its own home.** To try an agent without touching your real chats, point those folders at a
test folder in the PowerShell window before you paste the **Add a PC** command. The agent started by the
installer inherits them (the agent and the Claude Code it runs read `USERPROFILE`/`HOME` for `.claude`):

```powershell
$t = "$env:TEMP\chatlens-test"; New-Item -ItemType Directory -Force "$t\.claude\projects", "$t\AppData\Roaming", "$t\AppData\Local" | Out-Null
$env:USERPROFILE = $t; $env:HOME = $t; $env:APPDATA = "$t\AppData\Roaming"; $env:LOCALAPPDATA = "$t\AppData\Local"
$env:CHATLENS_AGENT_DIR = "$t\agent"; $env:CHATLENS_AGENT_STARTUP = '0'; $env:CHATLENS_AGENT_NAME = 'test-pc'
# now paste the Add a PC command in this window
```

Its chats are whatever you put in `$t\.claude\projects`. With `USERPROFILE` moved, the agent finds no
`~\.local\bin\claude.exe` or desktop-app copy there and runs `claude` from `PATH`; that Claude Code is then
signed out (its login lives in the real home) unless you sign it in under the test home or set `CHATLENS_CLAUDE`.
With `CHATLENS_AGENT_STARTUP=0` nothing restarts it after you sign out; to remove it, stop the `wscript.exe` and
`node.exe` processes whose command line contains `$t\agent`, then delete `$t` and remove the PC in Settings.
