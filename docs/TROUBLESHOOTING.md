# Troubleshooting

Server commands run in the folder with `compose.yaml`; PC commands in PowerShell. The server log is the first
place to look: `docker compose logs --tail 100 chatlens`. A PC agent's log is
`%LOCALAPPDATA%\ChatLens\agent\sync.log`.

- [421: "ChatLens doesn't answer to ... yet"](#421-chatlens-doesnt-answer-to--yet)
- [The setup code is lost](#the-setup-code-is-lost)
- [Forgot the password](#forgot-the-password)
- ["ChatLens cannot write its data folder"](#chatlens-cannot-write-its-data-folder)
- [A PC doesn't connect, or its chats don't appear](#a-pc-doesnt-connect-or-its-chats-dont-appear)
- [Notifications don't arrive](#notifications-dont-arrive)
- [The Android app shows an address bar](#the-android-app-shows-an-address-bar)
- [A model is missing from the model menu](#a-model-is-missing-from-the-model-menu)
- [Claude account / token errors](#claude-account--token-errors)

## 421: "ChatLens doesn't answer to ... yet"

ChatLens only answers to the host names it was given (protection against DNS rebinding). The log says
`Refused a request for host "..."`.

1. Put the address you use in `.env`, with `https://` and no path:
   `CHATLENS_PUBLIC_URL=https://chatlens.example.com`. For more names (a LAN name, a second domain), list them
   without `https://` in `CHATLENS_ALLOWED_HOSTS=chatlens.lan:4477,other.example.com`.
2. Apply: `docker compose up -d` (a plain `restart` does not re-read `.env`).

Other causes:

- Your proxy rewrites the `Host` header. It must pass the browser's host through (nginx:
  `proxy_set_header Host $http_host;`).
- You changed `CHATLENS_HOST_PORT` but start the container without the repository's `compose.yaml` (which passes
  it in): set `CHATLENS_HOST_PORT` in the container's environment too, or add `127.0.0.1:<that port>` to
  `CHATLENS_ALLOWED_HOSTS`.
- The address has a port (`https://chatlens.example.com:8443`): `CHATLENS_PUBLIC_URL` must include it.

## The setup code is lost

It is printed at every start until the owner password is set:

```bash
docker compose logs chatlens | grep -A 4 "setup code"
```

If the log was rotated, `docker compose restart chatlens` prints a new code (the old one stops working).

## Forgot the password

Delete the password (and, to sign out every device, the sessions), then restart for a new setup code:

```bash
sudo rm chatlens-data/app/state/auth.json chatlens-data/app/state/sessions.json
docker compose restart chatlens
docker compose logs chatlens | grep -A 4 "setup code"
```

Open ChatLens, enter the code, choose a new password. Chats, PCs and settings are kept. (With
`CHATLENS_ADMIN_PASSWORD` in `.env`, the restart sets that password instead of printing a code.)

## "ChatLens cannot write its data folder"

The container stops at start with:

```
ChatLens cannot write its data folder (EACCES: /data/app/...).
The folder mounted at /data must belong to uid 1000. On the Docker host run:  sudo chown -R 1000:1000 ./chatlens-data   (or set CHATLENS_UID/CHATLENS_GID in .env to your own ids)
```

Docker created `./chatlens-data` as root because it didn't exist before the first start, or the container runs
as a different user than the folder's owner. Fix either way:

```bash
sudo chown -R 1000:1000 ./chatlens-data      # give it to the container's user
docker compose up -d
```

or set `CHATLENS_UID`/`CHATLENS_GID` in `.env` to the folder owner's ids (`stat -c '%u %g' chatlens-data`) and run
`docker compose up -d`.

## A PC doesn't connect, or its chats don't appear

**The install command fails**

- `This pairing code has expired or was already used`: codes last 15 minutes, work once, and are voided by a
  server restart. Press **Add a PC** again.
- `Node.js 20 or newer is required`: install Node.js LTS from <https://nodejs.org>, open a **new** PowerShell
  window and run the command again.
- The command contains `http://` or the wrong host: your proxy isn't sending `X-Forwarded-Proto: https` or the
  original `Host`. Fix the proxy ([INSTALL.md, 6b](INSTALL.md#6b-your-own-reverse-proxy-traefik-nginx-)), make a
  new code, and run the new command.
- `irm` errors about certificates or names: the PC can't reach the server's https address. Try
  `curl.exe -sS https://chatlens.example.com/healthz` on the PC (should print `ok`).

**Installed, but Settings shows the PC offline or "never synced"**

Read the log:

```powershell
Get-Content "$env:LOCALAPPDATA\ChatLens\agent\sync.log" -Tail 30
```

| Log line | Meaning and fix |
|---|---|
| `connected to https://...; remote has N files` | Working. A big history can take minutes on the first pass; chats appear as they arrive. |
| `sync error: cannot reach https://...: ENOTFOUND` / `ECONNREFUSED` / `ETIMEDOUT` | DNS, firewall or proxy problem between the PC and the server. It retries with a growing pause (up to 5 minutes). |
| `sync error: hello: HTTP 403`, or `sync error: Unexpected token '<'` | A login proxy is answering instead of ChatLens. Let `/agent/*` bypass it ([INSTALL.md, 6c](INSTALL.md#6c-behind-a-login-proxy-chatlens_authproxy)). |
| `sync error: put: HTTP 413` | The proxy limits request size. Allow at least 80 MB (nginx: `client_max_body_size 80m;`). |
| `sync error: This PC was removed from ChatLens` | Its key was revoked in Settings. The agent stops; add the PC again. |
| `another sync agent is running; exiting` | Normal when a second copy starts; one agent is already running. |
| `No server configured` | `config.json` is missing next to the agent. Run the Add a PC command again. |

No log at all means the agent never started. Start it by hand, or sign out of Windows and back in (the
Startup shortcut starts it):

```powershell
Start-Process "$env:WINDIR\System32\wscript.exe" -ArgumentList ('"' + "$env:LOCALAPPDATA\ChatLens\agent\sync\start-sync-hidden.vbs" + '"')
```

To watch one pass in the console, first stop the running agent (find it with the `Get-CimInstance` command in
[INSTALL.md, step 9](INSTALL.md#9-attach-your-pcs); the hidden wrapper starts it again within seconds unless you
also stop the `wscript.exe` running `start-sync-hidden.vbs`), then run
`node "$env:LOCALAPPDATA\ChatLens\agent\sync\chatlens-sync.mjs" --once`.

**Connected, but a chat is missing**

- The list mirrors the desktop app's sidebar: on a PC with the desktop app, chats that never appeared in the
  desktop app (for example ones started in a terminal) are hidden. Tick **all transcripts** in the filters under
  the search box (and **archived** for archived chats).
- With several PCs, the list shows one PC at a time: check the PC picker at the top of the sidebar.

## Notifications don't arrive

**Browser banners** (Settings → Notifications → Show notifications in this browser) need a ChatLens tab open
(it can be in the background) and the browser's permission. Nothing shows for the chat you're looking at.

**Phone and app notifications (Web Push):**

1. Settings → Notifications: the line under **This device** says what's wrong:
   - "This browser can't get push notifications": on a phone use the ChatLens app, or add ChatLens to the home
     screen (required on iPhone and iPad) and turn notifications on from there.
   - "The browser is blocking notifications": allow notifications for the site (Chrome: the icon left of the
     address → Permissions; Android: Settings → Apps → ChatLens or Chrome → Notifications), then press
     **Turn on for this device** again.
2. Press **Send a test**. Then look at **Devices getting notifications**: each device shows its last delivery or
   `last send failed: ...`. If a device's subscription expired, press **Turn off** and **Turn on** on that device.
3. If tests arrive but real ones don't: check which kinds are set to Banners, and remember nothing is sent for a
   chat that is open and focused on any of your screens.
4. On Android, battery savers can delay notifications: set the ChatLens app (or Chrome) to "Unrestricted" battery
   use.
5. The server must reach the push services over outbound HTTPS (for example `fcm.googleapis.com` for Chrome and
   Android). The log shows delivery errors.

Push needs HTTPS: it doesn't work at `http://` addresses other than 127.0.0.1.

## The Android app shows an address bar

The app runs full-screen only when your site's `/.well-known/assetlinks.json` names the app's package id and
signing-key fingerprint.

1. Check it from outside: `curl -s https://chatlens.example.com/.well-known/assetlinks.json`. It must print JSON,
   not a 404 or a login page.
   - 404: the build didn't write `chatlens-data/app/state/assetlinks.json`. Re-run `android/build-apk.sh` (with
     `--state-dir` if your layout differs).
   - A login page: let `/.well-known/assetlinks.json` bypass your login proxy.
2. Compare it with the installed app. A mismatch happens when the app was built with another key or package id
   (for example a build run with `sudo` makes a new key in `/root/.chatlens-android`). Rebuild with the original
   `--work-dir` and package id, and install that APK.
3. Chrome remembers the check. After fixing, close the app, then clear Chrome's storage for the site or reinstall
   the app.

## A model is missing from the model menu

The model menu (and the assistant's model picker) comes from Claude Code's own list on a PC, so a new model
appears once that PC has a Claude Code that knows it.

1. Update Claude Code on the PC: run `claude update`, or let the Claude desktop app update itself. ChatLens uses the
   newest of `%USERPROFILE%\.local\bin\claude.exe` and the desktop app's copy (the agent log says which:
   `Claude Code <version> from ...`).
2. The server asks for the list at start, every 6 hours, and soon after a reply reports a different Claude Code
   version. To refresh now, restart: `docker compose restart chatlens` (locally, restart `node server.mjs`).

Hosted, the list comes from the SSH-synced PC if there is one, otherwise from the PC that synced most recently;
until a PC has connected, ChatLens uses a built-in list.

## Claude account / token errors

These concern the **built-in assistant** on the server. Replies in chats continued on a PC use that PC's own
Claude Code login: if those fail, sign in again on the PC (`claude` in a terminal, then `/login`).

| Message | Fix |
|---|---|
| "ChatLens on the server has no working Claude login" | Settings → Account → Claude account: paste a token from `claude setup-token` and press **Save and test**. |
| "That does not look like a Claude token" | Paste the whole `sk-ant-oat01-...` value. Line breaks and spaces from a narrow terminal are removed automatically; other text around it is not. |
| "Claude did not accept that token: ..." | The token is wrong, expired or revoked. Run `claude setup-token` again. |
| Settings shows "Using the token from the server configuration" and ✗ | The `CLAUDE_CODE_OAUTH_TOKEN` in `.env` is bad. Paste a new token in Settings (it takes precedence), or fix `.env` and run `docker compose up -d`. |
| Settings shows "Not connected to a Claude account yet" | No token anywhere yet; paste one as above. |

**Remove saved token** in the same place deletes the token saved in ChatLens; ChatLens then falls back to
`CLAUDE_CODE_OAUTH_TOKEN` from `.env`, if set.
