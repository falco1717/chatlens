# Installing ChatLens on a server

This guide sets up ChatLens on a Linux server with Docker, reachable over HTTPS from your browser and
phone, with one or more Windows PCs attached. Plan on 20 to 30 minutes. If you only want ChatLens on
one PC, the [local quick start](../README.md#quick-start-local-on-one-pc) is all you need.

In this guide `chatlens.example.com` stands for your own domain. Linux commands run on the server;
Windows commands run in PowerShell on the PC.

**Contents:** [Prerequisites](#1-prerequisites) · [Get the code](#2-get-the-code) ·
[.env](#3-create-env) · [Data folder](#4-create-the-data-folder) · [Start](#5-start-chatlens) ·
[Try it first](#try-it-before-dns-and-https) · [HTTPS](#6-https) · [Owner password](#7-create-the-owner-password) ·
[Claude account](#8-connect-a-claude-account-for-the-built-in-assistant) · [Attach PCs](#9-attach-your-pcs) ·
[Notifications](#10-turn-on-notifications) · [Android app](#11-android-app) · [Updating](#updating) ·
[Backups](#backups) · [Uninstalling](#uninstalling) · [SSH sync mode](#optional-ssh-sync-mode)

## 1. Prerequisites

**The server**

- Linux with Docker Engine and the Compose plugin **2.24 or newer**. Check with `docker compose version`
  (older versions reject the `required: false` line in `compose.yaml`).
- `git`, and a few GB of disk: the image is about 1.5 GB, and ChatLens keeps a copy of every attached PC's
  transcripts.
- The container is limited to 2 GB of memory (`mem_limit` in `compose.yaml`).

**A domain name**

- A DNS record (A, or AAAA for IPv6) pointing a name such as `chatlens.example.com` at the server.
- For the built-in Caddy option: ports 80 and 443 reachable from the internet (Caddy needs both to get
  a certificate). If you already run a reverse proxy, you'll use that instead.

**Each Windows PC you attach**

- Windows 10 or 11 with **Node.js 20 or newer** (the LTS installer from <https://nodejs.org>; check with
  `node --version`).
- **Claude Code installed and signed in** (`claude` at `%USERPROFILE%\.local\bin\claude.exe`, or the Claude
  desktop app, which keeps its own copy). Chats sync without it, but continuing a chat on that PC runs
  Claude Code there with that PC's login.
- Outbound HTTPS to the server. Nothing has to be opened on the PC's network.

## 2. Get the code

```bash
git clone https://github.com/falco1717/chatlens.git
cd chatlens
```

Everything below runs in this folder (the one with `compose.yaml`).

> **Another ChatLens on this host?** Docker Compose names an install's containers, network and volumes after
> its *project name*. `.env.example` sets it to `chatlens` (`COMPOSE_PROJECT_NAME`); without that line it is the
> folder name. Two installs with the same project name are one install to Compose: starting the second one
> **replaces the first one's containers**. For a second ChatLens (a test copy, say), clone into its own folder
> and give it its own `COMPOSE_PROJECT_NAME` and `CHATLENS_HOST_PORT` in step 3 *before* the first
> `docker compose up`. `docker compose ls` shows the project names already in use.

## 3. Create .env

```bash
cp .env.example .env
nano .env        # or any editor
```

`.env` stays private (it is in `.gitignore`). The settings in it:

| Setting | What to put |
|---|---|
| `COMPOSE_PROJECT_NAME` | `chatlens`. **Change it if another ChatLens already runs on this host** (see the note in [step 2](#2-get-the-code)); otherwise starting this one replaces it. |
| `CHATLENS_PUBLIC_URL` | **Required for phones and PCs.** Your address with `https://` and no path, e.g. `https://chatlens.example.com`. The value in `.env.example` is a placeholder: replace it. ChatLens refuses requests for any other host name (421), and PCs connect back to this address. No DNS or HTTPS yet? Comment it out and [try it first](#try-it-before-dns-and-https). |
| `CHATLENS_ALLOWED_HOSTS` | Optional extra names, comma separated, as `host[:port]` without `https://`, e.g. `chatlens.lan:4477`. |
| `CHATLENS_AUTH` | `builtin` (default): ChatLens's own password page. `proxy`: only if a login proxy (Authelia, oauth2-proxy, Cloudflare Access...) protects ChatLens; see [6c](#6c-behind-a-login-proxy-chatlens_authproxy). Never `none` on a server. |
| `CHATLENS_ADMIN_PASSWORD` | Optional: set the owner password on first start instead of using the setup code (8+ characters). Delete the line after the first start. |
| `CLAUDE_CODE_OAUTH_TOKEN` | Optional: the built-in assistant's Claude login. Easier to paste it in Settings later ([step 8](#8-connect-a-claude-account-for-the-built-in-assistant)). |
| `CHATLENS_PUSH_SUBJECT` | Optional: a contact for push services, `mailto:you@example.com`. |
| `TZ` | Your time zone, e.g. `America/Chicago`. |
| `CHATLENS_UID`, `CHATLENS_GID` | The user the container runs as (default 1000). Set these to the output of `id -u` and `id -g` if yours aren't 1000. |
| `CHATLENS_HOST_PORT` | Host port for `http://127.0.0.1:4477` (published on 127.0.0.1 only). Change it if 4477 is taken, e.g. by another ChatLens. Wherever this guide says `127.0.0.1:4477` on the server, use your port. |
| `COMPOSE_FILE` | Uncomment to add Caddy for HTTPS ([6a](#6a-caddy-automatic-https-recommended)). |
| `CHATLENS_SERVER_NAME`, `CHATLENS_PC_NAME`, `CHATLENS_CONTEXT` | Optional wording for the assistant's instructions. |

Every variable is described in [CONFIGURATION.md](CONFIGURATION.md).

## 4. Create the data folder

```bash
mkdir -p chatlens-data
```

Create it **yourself, as the user whose ids are in `CHATLENS_UID`/`CHATLENS_GID`** (default 1000), before the
first start. If Docker creates it, it belongs to root and ChatLens stops with
`ChatLens cannot write its data folder`. Fix that with:

```bash
sudo chown -R 1000:1000 ./chatlens-data     # or your CHATLENS_UID:CHATLENS_GID
```

Everything ChatLens keeps lives in this folder (see [Backups](#backups)).

## 5. Start ChatLens

If you'll use Caddy for HTTPS, do [6a](#6a-caddy-automatic-https-recommended) first (it's two lines in `.env`), then:

```bash
docker compose up -d --build
docker compose logs chatlens
```

The first build takes a few minutes. The log ends with a box like this:

```
================================================================
  ChatLens first-time setup
  Open https://chatlens.example.com/setup and enter this one-time setup code:

      ABCD-EFGH-JKLM

  (A new code is printed each time ChatLens starts until the owner password is set.)
================================================================
```

Keep it for [step 7](#7-create-the-owner-password). Check that the server is up with
`curl -s http://127.0.0.1:4477/healthz` (prints `ok`; use your `CHATLENS_HOST_PORT` instead of 4477 if you set
one). The log line `ChatLens listening on port 4477 inside the container` names the container's own port, which
stays 4477; the same line gives the address on the server, `http://127.0.0.1:<CHATLENS_HOST_PORT>`.

### Try it before DNS and HTTPS

You can look around before the domain and certificate are ready:

1. In `.env`, comment out the placeholder: `# CHATLENS_PUBLIC_URL=https://chatlens.example.com`. Leave `COMPOSE_FILE`
   commented out too (Caddy needs the real domain). Run `docker compose up -d --build`.
2. Open ChatLens at `http://127.0.0.1:4477` (your `CHATLENS_HOST_PORT`): in a browser on the server itself, or
   from your own computer through an SSH tunnel:

   ```bash
   ssh -N -L 4477:127.0.0.1:4477 you@your-server     # then open http://127.0.0.1:4477 on this computer
   ```

3. Do steps 7 and 8 as written. In step 9, **Add a PC** builds the command from the browser's address
   (`http://127.0.0.1:4477`), so it only works on a PC where that address reaches the server: the one running the
   tunnel. Settings warns that the address is not HTTPS; that is expected here. Phones, Web Push and other PCs
   need the HTTPS address.

When DNS and HTTPS are ready, set `CHATLENS_PUBLIC_URL` (step 6) and run `docker compose up -d`. A PC paired
through the tunnel keeps connecting to `http://127.0.0.1:4477`; run **Add a PC**'s new command on it once to move
it to the HTTPS address (it re-pairs in place).

## 6. HTTPS

ChatLens listens on `127.0.0.1:4477` only. Phones, other computers and your PCs reach it through an HTTPS
reverse proxy. Pick one of the three options.

### 6a. Caddy: automatic HTTPS (recommended)

Caddy gets and renews a Let's Encrypt certificate for you.

1. Make sure the DNS record points at this server and ports 80 and 443 are open.
2. In `.env`, set `CHATLENS_PUBLIC_URL=https://chatlens.example.com` and uncomment
   `COMPOSE_FILE=compose.yaml:deploy/caddy/compose.caddy.yaml`.
3. Start (or restart) with `docker compose up -d --build`.
4. Watch the certificate arrive: `docker compose logs -f caddy` (Ctrl+C to stop watching).
5. Open `https://chatlens.example.com`.

Instead of `COMPOSE_FILE` you can name both files each time:
`docker compose -f compose.yaml -f deploy/caddy/compose.caddy.yaml up -d --build`.
`deploy/caddy/Caddyfile` needs no edits: it takes the domain from `CHATLENS_PUBLIC_URL` and streams replies
unbuffered. Certificates are kept in the `caddy-data` Docker volume.

### 6b. Your own reverse proxy (Traefik, nginx, ...)

Whatever the proxy, it must:

- send every path to ChatLens (`http://127.0.0.1:4477`, or `http://chatlens:4477` on a shared Docker network);
- **let `/agent/*` through with no login of its own**: PCs authenticate with their own tokens;
- pass the `Host` header unchanged (it must match `CHATLENS_PUBLIC_URL` or `CHATLENS_ALLOWED_HOSTS`);
- set `X-Forwarded-Proto: https` and `X-Forwarded-For` (used for the pairing command, secure cookies and
  sign-in throttling);
- not buffer server-sent events (replies stream as `text/event-stream`; ChatLens sends
  `X-Accel-Buffering: no` and a ping every 10 seconds);
- accept request bodies of at least 80 MB (a PC uploads a transcript of up to 64 MB in one request;
  attachments go up in parts of at most 25 MB, also larger videos).

**Traefik:** `deploy/example/` has a compose file that joins an external `proxy` network and a file-provider
route (`traefik-chatlens.yml`). With `CHATLENS_AUTH=builtin`, delete the router's `middlewares` lines and the
`chatlens-agent` router. Traefik passes the host and forwarded headers and doesn't limit body size by default.

**nginx:**

```nginx
server {
    listen 443 ssl;
    server_name chatlens.example.com;
    ssl_certificate     /etc/letsencrypt/live/chatlens.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/chatlens.example.com/privkey.pem;

    client_max_body_size 80m;              # transcripts from PCs, attachments

    location / {
        proxy_pass http://127.0.0.1:4477;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;               # streamed replies
        proxy_read_timeout 1h;
    }
}
```

### 6c. Behind a login proxy (`CHATLENS_AUTH=proxy`)

If Authelia, oauth2-proxy, Cloudflare Access or similar already guards your services, you can let it do the
sign-in: set `CHATLENS_AUTH=proxy` in `.env` and run `docker compose up -d`. ChatLens then trusts every
request that reaches it, so the proxy must cover **everything except** these paths, which must pass with no
login:

| Path | Why |
|---|---|
| `/agent/*` | **Required.** PC agents (installer, files, sync, jobs) use their own tokens. |
| `/.well-known/assetlinks.json` | The Android app opens without an address bar only if this is reachable. |
| `/manifest.webmanifest`, `/sw.js`, `/icon.svg`, `/icon-192.png`, `/icon-512.png`, `/icon-maskable-512.png`, `/badge-96.png` | Installing ChatLens as an app (browsers fetch the manifest without cookies). |
| `/healthz` | Optional, for monitoring. It only says `ok`. |
| `/downloads/link/*` | Optional: lets **Copy install link** (Android app) work on a phone that isn't signed in. ChatLens checks each link's signature and 24-hour expiry itself. |

An Authelia example:

```yaml
access_control:
  rules:
    - domain: chatlens.example.com
      resources:
        - '^/agent/.*$'
        - '^/\.well-known/assetlinks\.json$'
        - '^/(manifest\.webmanifest|sw\.js|icon\.svg|icon-192\.png|icon-512\.png|icon-maskable-512\.png|badge-96\.png|healthz)$'
      policy: bypass
    - domain: chatlens.example.com
      policy: two_factor
```

With Cloudflare Access, add a Bypass policy for the same paths. Make sure port 4477 can't be reached any other
way (`compose.yaml` publishes it on 127.0.0.1 only). In proxy mode there is no setup code or password; skip
step 7.

## 7. Create the owner password

Open `https://chatlens.example.com`. It goes to `/setup`. Enter the setup code from the log and a password of
8 characters or more. You're signed in, and this browser stays signed in for 30 days after your last visit.
Sign in on other devices with the same password at `/login`. Change it later in **Settings → Account →
ChatLens sign-in**; changing it signs out every other device.

Lost the code? `docker compose logs chatlens` shows it again, and every restart prints a new one until a
password is set.

## 8. Connect a Claude account for the built-in assistant

ChatLens's own assistant (the panel that searches and reads your chats) runs on the server and needs a Claude
login there. Chats you continue on a PC use that PC's login instead.

1. On any computer with Claude Code, run `claude setup-token` and sign in with your Claude account.
2. Copy the token it prints (it starts with `sk-ant-oat01-`).
3. In ChatLens open **Settings** (the gear) → **Account** → **Claude account**, paste it and press
   **Save and test**. It should say "Connected with a token saved in ChatLens... ✓ Working."

The token is kept in `chatlens-data/app/state/claude-auth.json` (readable by the container user only) and is
never shown again. No restart is needed. Instead, you can put it in `.env` as `CLAUDE_CODE_OAUTH_TOKEN=...`
and run `docker compose up -d`; a token saved in Settings wins over `.env`.

## 9. Attach your PCs

For each Windows PC:

1. In ChatLens open **Settings → PCs** and press **Add a PC**.
2. Copy the command it shows. It looks like this and contains a single-use code that expires after 15 minutes:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -Command "irm 'https://chatlens.example.com/agent/install.ps1?code=...' | iex"
   ```

3. On the PC, open PowerShell (a normal window, not as administrator) and paste the command.
4. Keep Settings open: it says "✓ *PC name* is connected" when the PC checks in. Its chats appear in the list as
   they sync, within seconds for a small history and a few minutes for a large one.

The command uses `CHATLENS_PUBLIC_URL` when it is set. Without it, it is built from the address your browser
used; if that shows the wrong address or `http://`, your proxy isn't passing `Host` or `X-Forwarded-Proto`
([6b](#6b-your-own-reverse-proxy-traefik-nginx-)).

**Running the command again** on a PC that already has the agent for this server re-pairs it in place: the
running agent is stopped (it finishes cleanly when asked; an older one is stopped after 20 seconds), its files
and access key are replaced, and the PC keeps its entry and synced chats in Settings → PCs. Use this to repair
an agent or to give it a new key. Other settings in its `config.json` are kept.

**What the command installs** (no administrator rights, nothing outside your user profile):

| What | Where |
|---|---|
| The agent: `sync\chatlens-sync.mjs`, `sync\start-sync-hidden.vbs` and six files in `lib\` (downloaded from your server) | `%LOCALAPPDATA%\ChatLens\agent\` |
| Its settings: server address, PC id and access key | `%LOCALAPPDATA%\ChatLens\agent\config.json` |
| Start at sign-in, hidden | Startup shortcut `ChatLens Agent` (`shell:startup`) running `wscript.exe ...\start-sync-hidden.vbs` |
| Log (rotated at 5 MB to `sync.log.1`) | `%LOCALAPPDATA%\ChatLens\agent\sync.log` |

The agent copies `%USERPROFILE%\.claude\projects` (transcripts, subagent runs, memory notes) one way to the
server, publishes which sessions are running, reads the desktop app's chat titles and folders, and runs Claude
Code on the PC when you continue a chat from ChatLens. It never changes your chats. The `.vbs` wrapper
restarts it if it exits.

Check on it:

```powershell
Get-Content "$env:LOCALAPPDATA\ChatLens\agent\sync.log" -Tail 20
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object CommandLine -like '*ChatLens\agent*' | Select-Object ProcessId, CommandLine
```

A healthy log has `connected to https://chatlens.example.com; remote has N files`.

**Removing a PC:** press **Remove** next to it in Settings → PCs. That deletes its synced chats from the server
and revokes its key; the agent notices within seconds and stops for good. Then delete it from the PC:

```powershell
Remove-Item "$([Environment]::GetFolderPath('Startup'))\ChatLens Agent.lnk"
Remove-Item -Recurse -Force "$env:LOCALAPPDATA\ChatLens\agent"
```

`%LOCALAPPDATA%\ChatLens\undo` holds snapshots for undoing ChatLens's file changes; delete it too unless you also
run ChatLens locally on that PC.

## 10. Turn on notifications

Settings → **Notifications** has two kinds:

- **In this browser:** turn on **Show notifications in this browser** and allow notifications when the browser
  asks. These need a ChatLens tab open (it can be in the background). Choose Banners, Badge only or Off for
  permission requests, questions and finished tasks.
- **Phone and app notifications (Web Push):** sent by the server, so they arrive with ChatLens closed. On each
  device press **Turn on for this device**, allow notifications, then **Send a test**. Nothing is sent for a chat
  you have on screen.
  - Android: use the ChatLens app ([step 11](#11-android-app)) or Chrome.
  - iPhone and iPad: add ChatLens to the Home Screen from Safari's Share menu, open it from there, then turn
    notifications on inside it.
  - Push needs HTTPS (any option in step 6). The list under **Devices getting notifications** shows each device's
    last delivery or error and lets you remove it.

## 11. Android app

An installable Android app (a full-screen Trusted Web Activity of your ChatLens, with notifications) is built on
the server with one script. See [ANDROID.md](ANDROID.md).

## Updating

**Server:**

```bash
cd chatlens
git pull
docker compose up -d --build
```

Open pages reload by themselves when the new version starts. Your data, password and paired PCs are kept.
Pairing codes that weren't used yet are not (make a new one).

**PC agents** update themselves. The server announces an agent version (a hash of the agent files it serves);
an agent installed by **Add a PC** that sees a different version waits until it has had nothing to do for 10
seconds (no reply running, no Claude process of its own still open), then:

1. downloads the new files into `%LOCALAPPDATA%\ChatLens\agent\.update\` and checks each one against the hash
   the server announced;
2. checks that the new agent starts (`node chatlens-sync.mjs --selftest`);
3. renames the files into place, all or none (the old ones wait in `.previous\` until the new agent has
   connected once), and restarts; the Startup launcher starts the new version a second later.

The log shows `updating the agent from <old> to <new>`, then `now running agent version <new>`. A failed try
is logged and retried after 10 minutes, then 20, 40 and so on up to 12 hours (`update-state.json` beside the
agent remembers this). A new version that crashes on three starts in a row, before it reaches the server, is
replaced by the previous files again and not tried for a day. To keep an agent on its current files, add
`"autoUpdate": false` to its `config.json`.

Agents installed before self-updating existed (their folder has no `lib\agentupdate.mjs`) need the command run
once more: **Add a PC** and run the new command on that PC. It re-pairs in place (see
[step 9](#9-attach-your-pcs)). An agent run from a git working copy (the [SSH sync mode](#optional-ssh-sync-mode))
never updates itself; update it with `git pull`.

## Backups

Back up `chatlens-data/` and `.env`. For a consistent copy, stop the container briefly:

```bash
docker compose stop chatlens
sudo tar -czf chatlens-backup-$(date +%F).tgz chatlens-data .env
docker compose start chatlens
```

| In `chatlens-data/` | What |
|---|---|
| `app/state/` | Owner password hash (`auth.json`), sign-in sessions, paired PCs and their key hashes (`pcs.json`), the saved Claude token (`claude-auth.json`), assistant conversations, per-chat settings, chapters, sidebar state, push keys and devices, uploads, and the Android `downloads/chatlens.apk` and `assetlinks.json` |
| `app/pcs/<id>/` | Each paired PC's copy of its chats. Optional in a backup: PCs upload them again |
| `app/home/` | The assistant's Claude Code home inside the container |
| `app/workspace/` | The assistant's scratch folder |
| `bridge/` | Jobs in flight. Not needed |
| `sync/` | Only in SSH sync mode: that PC's copy of its chats |

The backup contains your transcripts and a Claude token: store it encrypted.

**The Android signing key is not in `chatlens-data`.** It is in `~/.chatlens-android/` of the user who ran the
build (`chatlens.keystore` and `keystore.pass`). Back both up: without them no later build can update an
installed app.

## Uninstalling

```bash
cd chatlens
docker compose down -v --rmi local   # stops ChatLens (and Caddy), deletes Caddy's certificate volumes and the built image
sudo rm -rf chatlens-data       # deletes every synced transcript and setting
docker volume rm chatlens-android-sdk chatlens-android-gradle 2>/dev/null; rm -rf ~/.chatlens-android
```

Then remove the agent from each PC as in [step 9](#9-attach-your-pcs).

## Optional: SSH sync mode

Before PCs could be added from Settings, a PC's agent synced over SSH into a folder on the server. It still
works, for one PC, and needs key-based SSH from the PC and `python3` on the server. New installs should use
**Add a PC** instead.

1. On the server, the mirror and job folders must be writable by both your SSH user and the container user
   (simplest: SSH in as the user that owns `chatlens-data`). With the top-level `compose.yaml` they are
   `chatlens-data/sync` and `chatlens-data/bridge`.
2. On the PC, clone the repository and create `%LOCALAPPDATA%\ChatLens\config.json`:

   ```json
   { "host": "me@server.example.com",
     "remoteRoot": "/home/me/chatlens/chatlens-data/sync",
     "receiver": "/home/me/chatlens/sync/receiver.py",
     "bridge": "/home/me/chatlens/chatlens-data/bridge" }
   ```

3. Test one pass: `node sync\chatlens-sync.mjs --once` (from the clone).
4. Start it at sign-in: a shortcut in `shell:startup` to `wscript.exe "<clone>\sync\start-sync-hidden.vbs"`.
   Its log is `%LOCALAPPDATA%\ChatLens\sync.log`.

The PC shows in Settings → PCs as "SSH link".
