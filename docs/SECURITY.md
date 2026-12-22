# Security

ChatLens shows every Claude chat on your PCs and can run Claude Code on them. Treat a ChatLens server like
remote access to those PCs: whoever can sign in to it can read everything you ever pasted into a chat, and can
make Claude act on your PCs as you. This page explains what is exposed and how to keep it yours.

## What is exposed

| Where | What |
|---|---|
| The ChatLens server (container) | Port 4477, published on **127.0.0.1 only** by `compose.yaml`. Everything else reaches it through your HTTPS proxy. |
| Through the proxy | The web app and its API, the sign-in pages, and the PC agent API `/agent/*`. |
| Each PC | Nothing listens. The agent makes outbound HTTPS requests to the server (or one outbound SSH connection in SSH mode). |
| Locally (`node server.mjs` on your PC) | 127.0.0.1:4477 only, no sign-in, readable only from that PC. |

Built-in protections, whatever the sign-in mode:

- **Host check (DNS rebinding):** requests for a host name other than `CHATLENS_PUBLIC_URL`,
  `CHATLENS_ALLOWED_HOSTS`, `127.0.0.1:<port>` or `localhost:<port>` get a 421 page and are logged.
- **CSRF:** every `/api/*` and sign-in call must carry the header `X-ChatLens: 1`, which forces a CORS preflight
  that is never granted. Pictures (`/img/...`) refuse cross-site requests.
- **PC paths are confined:** a PC can only write inside its own folder on the server, with a strict file-name
  pattern and no `..`.
- **Agent updates are checked:** an agent only takes files whose SHA-256 matches the list the server sent it
  over its authenticated connection, checks that the new agent starts, and swaps them in all at once. So a PC
  runs the agent code your server serves, the same trust as the first install.

## Sign-in modes (`CHATLENS_AUTH`)

| Mode | Use it when | How it works |
|---|---|---|
| `builtin` (default when hosted) | Almost always. | One owner password, hashed with scrypt in `app/state/auth.json`. First set on `/setup` with a one-time code printed in the server log (a new code every start until a password exists), or from `CHATLENS_ADMIN_PASSWORD`. Sessions are random 256-bit cookies (`HttpOnly`, `SameSite=Lax`, `Secure` over HTTPS) stored as hashes, valid 30 days after the last visit. Wrong passwords: 5 per address and 30 in total per 15 minutes, then a wait. Changing the password signs out every other device. |
| `proxy` | A login proxy (Authelia, oauth2-proxy, Cloudflare Access...) already guards the host. | ChatLens checks nothing: every request that reaches it is treated as the owner. The proxy must cover every path except the open ones below, and port 4477 must not be reachable around it. |
| `none` | Only ChatLens on your own PC, bound to 127.0.0.1 (the local default). | No sign-in. ChatLens warns in the log if `none` is used on any other address. |

Behind a proxy, ChatLens takes the client address for throttling from the last `X-Forwarded-For` entry, and
only when the request comes from a private address (your proxy).

## Paths open without signing in

These answer without a session in `builtin` mode, and a login proxy must let them through in `proxy` mode:

| Path | Why it is open | What it gives away |
|---|---|---|
| `/agent/*` | PC agents can't pass a login page; they use their own tokens. | `install.ps1` needs a valid pairing code; `files/*` serves only the agent's own source files (public in this repository); `claim` needs a valid pairing code (re-pairing in place also needs the PC's current key); every other call, including `release` (the agent version and file hashes agents update to), needs a PC token. |
| `/downloads/link/*` | Install links for the Android app (Settings → Notifications → **Copy install link**), to open on a phone that isn't signed in. | The APK, to anyone holding a link, until it expires 24 hours after it was made. Links are signed (HMAC-SHA256 with a random key in `app/state/download-link.key`) and can't be made up or extended; deleting that file and restarting cancels every link. |
| `/.well-known/assetlinks.json` | The Android app checks it to drop the address bar. | Your app's package id and signing-key fingerprint. |
| `/manifest.webmanifest`, `/sw.js`, `/icon.svg`, `/icon-192.png`, `/icon-512.png`, `/icon-maskable-512.png`, `/badge-96.png` | Installing ChatLens as an app. | The app's name and icons. |
| `/healthz` | Health checks. | The word `ok`. |
| `/login`, `/setup`, `/auth/*` | Signing in (`builtin` only). | Nothing without the password or setup code. |

## Transcripts contain secrets

Chats hold whatever went through them: passwords and API keys you pasted, `.env` files and command output
Claude read, private code, hostnames. ChatLens keeps a full copy of every attached PC's transcripts on the server
(`chatlens-data/app/pcs/`) and the assistant can read all of them. Consequences:

- Protect the server, its disk and **its backups** like a password store.
- Removing a PC (Settings → PCs → Remove) deletes its copy from the server. Deleting a chat on a PC deletes it
  from the server on the next sync.
- The assistant sends the parts of transcripts it reads to Claude, under the Claude account you connected.

## What the server can make a PC do

A paired PC's agent takes jobs from the server: continue or start a chat (Claude Code running in that chat's
folder, or a folder you pick, with that PC's Claude login), relay a message into a chat open in the desktop app,
put files back to an earlier message, undo ChatLens's file changes, read and save Claude memory files, rename a
chat, read git status, and restart the desktop app. Replies run with the permission mode chosen in ChatLens,
which starts as **Bypass permissions** (no approval prompts).

So anyone who can sign in to ChatLens, or who controls the server, **can run commands on every attached PC as
you.** Attach only PCs you'd trust that server with, and keep the sign-in strong.

## Full tools and permission modes

- **The assistant's Full tools switch** (on by default) gives the built-in assistant Claude Code's whole toolset
  with no approval prompts: a shell and file edits inside the container, as the container user, with access to
  everything in `/data` (all transcripts, the saved Claude token, push keys) and to the network. Turn it off for a
  read-only assistant that can only search and read chats. Transcripts can contain text written by others (web
  pages, files, tool output); the assistant is told to treat them as history, not instructions, but with Full
  tools on that is a request, not a guarantee.
- **Replies continued on a PC** use the permission mode picked in the reply box: Bypass permissions (default),
  Auto, Accept edits, Plan, Manual (asks for every tool) or Don't ask. In Manual and Accept edits, Claude's
  requests appear as cards in ChatLens; a card nobody answers within 15 minutes is denied.
- **Relayed messages** (to a chat open in the desktop app) arrive labelled as coming from another session, so
  Claude doesn't take them as your approval. **Send as me** takes the chat over so your message counts as yours.

## PC agent tokens

- Pairing codes are random, single-use, expire after 15 minutes, and are kept in memory only (a restart voids
  them).
- Each PC gets a random 256-bit token at pairing. The PC keeps it in plain text in
  `%LOCALAPPDATA%\ChatLens\agent\config.json` (inside your Windows profile); the server keeps only its SHA-256.
- **To revoke a PC:** Settings → PCs → **Remove**. Its token stops working at once, its synced chats are deleted
  from the server, and its agent stops for good the next time it calls (within seconds). If a PC is lost or
  stolen, do this first.
- Anyone with a PC's token can upload chats as that PC and pick up the jobs meant for it, which include your
  messages to its chats.

## Push notifications

- Each device that turns on phone/app notifications stores a push subscription (an endpoint URL at Google,
  Mozilla, Apple or Microsoft, plus keys) in `app/state/push-devices.json`. The server's signing key (VAPID) is in
  `app/state/push-vapid.json`.
- Notification text includes the chat's title, its folder name and, for permission requests, what Claude asks to
  do (for example the command). It is encrypted end to end (RFC 8291), so the push service sees only that a
  message was sent.
- Remove a device under Settings → Notifications → **Devices getting notifications**.

## Recommendations

1. Use `builtin` sign-in with a long, unique password, or `proxy` behind a login proxy with two-factor.
2. Always use HTTPS, and keep port 4477 on 127.0.0.1 as `compose.yaml` does.
3. Turn **Full tools** off unless you need the assistant to act, and prefer Manual or Accept edits over Bypass for
   chats where a mistake would hurt.
4. Remove PCs you no longer use, and remove a lost PC at once.
5. Encrypt backups of `chatlens-data/`, and keep `.env` and the Android signing key private.
6. Keep the server updated (`git pull && docker compose up -d --build`).
7. Rotate the Claude token if it may have leaked: make a new one with `claude setup-token`, paste it in Settings →
   Account → Claude account (it replaces the saved one), and remove any copy of the old one from `.env`.
