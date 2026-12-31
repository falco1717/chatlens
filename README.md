# ChatLens

A web UI over every Claude Code and Claude desktop chat on your Windows PCs, with Claude built in. Read,
search and continue any chat from any browser or your phone, approve what Claude asks for, and get notified
when it's done. It looks and works like the Code tab of the Claude desktop app.

> **Screenshot:** not included yet. (Maintainers: add one as `docs/screenshot.png` and show it here.)

## Features

- **Every chat in one list.** All Claude Code sessions on the PC (terminal and desktop app), in a sidebar like the
  desktop app's: by folder, pinned chats, your sections, status under each name (working, waiting for you,
  unread). Several PCs can be attached: a picker at the top of the sidebar switches between
  them, and the list, search, new chats and Projects follow the PC you picked.
- **Full transcripts.** Messages, tool calls with their output, subagent runs, compaction summaries, thinking.
  Normal, Focus, Thinking and Verbose views, chapters, and full-text or regex search across every chat.
- **Continue any chat from anywhere.** Your reply runs on the PC that owns the chat, in the same session, folder
  and history (`claude --resume`). Pick the model (the menu comes from Claude Code's own list, so new models show
  up without a ChatLens update), effort, Fast mode and permission mode (Bypass permissions, Auto, Accept edits,
  Plan, Manual, Don't ask). Send more messages while Claude works, stop it, start a new chat in any folder, fork,
  rewind or edit a message.
- **Cards for Claude's requests.** Permission requests, multiple-choice questions and plans to review appear as
  cards you can answer, as in the desktop app.
- **Projects.** Put a folder and its git repository (GitHub, GitLab, your own server, any host) on one page with the
  chats that work on it, see in plain words whether there is new work to pull, and pass work on: **Pick up** pulls
  what was pushed and starts a chat that continues from the hand-off note; **Hand off** has Claude write the note,
  commit and push. See [docs/PROJECTS.md](docs/PROJECTS.md).
- **Panes.** Changes (the diff of what Claude edited), the plan, and background tasks.
- **Claude desktop app integration.** A chat open in the desktop app gets your message relayed into its window
  live, or taken over with **Send as me** so your message counts as yours. Chats started in ChatLens can be added
  to the desktop app's sidebar. Titles, folders and sections come from the desktop app.
- **Built-in assistant.** Ask Claude about your chats ("what did I work on this week?", "where did we leave the
  migration?"). It searches and reads transcripts and links to the exact messages. With **Full tools** it can also
  act (shell, file edits).
- **Live view.** Sessions running on a PC right now show as working or idle, and an open chat follows new
  messages as they arrive.
- **Notifications.** In the browser, and as Web Push on phones and computers with ChatLens closed: permission
  requests, questions, finished tasks. An **Android app** (a Trusted Web Activity of your server) can be built
  with one script.
- **Attachments, usage, mobile.** Attach files and pictures (up to 25 MB each) and videos such as .mov and .mp4 (up to
  500 MB; Claude gets up to 12 stills from each, no sound), see your plan's usage limits, and use it on a phone or tablet (installable as an app).
- **Pictures Claude made.** Pictures a reply names (renders, charts, screenshots saved on the PC) show under it, on the phone
  too: ChatLens fetches them from the PC over its own link, and nothing is uploaded anywhere else.
- **Self-hosting.** One Docker Compose file, built-in sign-in, optional automatic HTTPS with Caddy, PCs attached
  from Settings with a one-line PowerShell command.

## How it fits together

ChatLens runs either **locally** on one PC (it reads that PC's Claude folders directly and runs Claude Code
there) or **hosted** on a server, with one agent on each PC:

```
  Windows PC (one or more)                              Linux server (Docker)
 +-----------------------------------+                 +-----------------------------------------+
 | ChatLens agent (Node.js)          |  HTTPS, out     |  HTTPS proxy (Caddy / Traefik / nginx)  |
 |  reads ~/.claude/projects,        | --------------> |        |                                |
 |  running sessions, desktop app    |  /agent/*       |        v                                |   browser,
 |  runs claude.exe for your replies | <-- jobs ------ |  ChatLens container  <------------------+-- phone,
 +-----------------------------------+                 |   index, assistant, sign-in, push       |   Android app
                                                       |   ./chatlens-data  (state, PC mirrors)  |
  optional, older: agent --ssh--> sync/receiver.py --> |   /data/sync  (one PC's mirror)         |
                                                       +-----------------------------------------+
```

- The agent copies transcripts **one way**, as they grow, and publishes which sessions are running. When you
  reply in ChatLens, the server queues a job; the PC's agent picks it up and runs Claude Code there, streaming the
  result back. The PC opens no ports.
- `server.mjs` is the HTTP API and event streams; `lib/indexer.mjs` keeps an in-memory index of transcripts;
  `lib/agent.mjs` is the built-in assistant (Claude Agent SDK); `lib/pcs.mjs` pairs PCs and serves `/agent/*`;
  `sync/chatlens-sync.mjs` is the PC agent; `lib/auth.mjs` is the sign-in.

## Projects

A ChatLens project is a folder on a PC plus its git repository. The repository is the hand-off point: someone (a
teammate, you on another PC, a claude.ai cloud thread) pushes, and a chat on this PC picks up from there, and the
reverse. **What carries over is the work and a note, `HANDOFF.md`, not the conversation**, and nothing syncs with
claude.ai's own Projects. ChatLens itself only ever fetches, fast-forwards, switches to a pushed branch or clones; it
doesn't touch a folder with uncommitted work, and nothing is pushed until you press **Commit and push** in the
hand-off window. Details, limits and git sign-in: **[docs/PROJECTS.md](docs/PROJECTS.md)**.

## Quick start: local, on one PC

Needs Node.js 20+ and Claude Code installed and signed in (the CLI at `%USERPROFILE%\.local\bin\claude.exe`, or the
Claude desktop app). In PowerShell:

```powershell
git clone https://github.com/falco1717/chatlens.git
cd chatlens
npm ci
node server.mjs
```

Wait for `indexed N chats`, then open <http://127.0.0.1:4477>. (`.\ChatLens.cmd` does the last step and opens the
browser for you.) It listens on 127.0.0.1 only, has no sign-in, uses your Claude Code login, and keeps its own
data in `.\data`. Stop it with Ctrl+C.

## Quick start: hosted, with Docker

On a Linux server with Docker Compose 2.24+ and a domain pointing at it:

```bash
git clone https://github.com/falco1717/chatlens.git && cd chatlens
cp .env.example .env            # set CHATLENS_PUBLIC_URL; uncomment COMPOSE_FILE for automatic HTTPS;
                                # another ChatLens on this host? change COMPOSE_PROJECT_NAME first
mkdir -p chatlens-data
docker compose up -d --build
docker compose logs chatlens    # the one-time setup code
```

Open your address, enter the setup code and choose a password, paste a Claude token
(Settings → Account), and attach PCs (Settings → PCs → Add a PC). The full walk-through, with HTTPS
options, is in **[docs/INSTALL.md](docs/INSTALL.md)**.

## Documentation

- [INSTALL.md](docs/INSTALL.md): hosted install step by step, HTTPS, attaching PCs, notifications, updating,
  backups, uninstalling
- [ANDROID.md](docs/ANDROID.md): building and installing the Android app
- [PROJECTS.md](docs/PROJECTS.md): projects, picking up and handing off work through git, sign-in to GitHub and GitLab
  on the PC
- [SECURITY.md](docs/SECURITY.md): what is exposed, sign-in modes, PC tokens, recommendations
- [CONFIGURATION.md](docs/CONFIGURATION.md): every environment variable, server and PC agent
- [TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md): common problems and exact fixes

## Security

**Read [SECURITY.md](docs/SECURITY.md) before hosting.** Transcripts contain whatever went through your chats,
often passwords, tokens and private code, and ChatLens keeps a copy of all of them. Anyone who can sign in to a
hosted ChatLens can read them and **run Claude Code on every attached PC as you** (replies start in Bypass
permissions; the assistant's Full tools has a shell in the container). Use the built-in sign-in or a login proxy,
always over HTTPS, and never publish port 4477 directly.

## Limits

- **The PC side is Windows only.** The agent installer is PowerShell, and the agent reads `%APPDATA%\Claude` and
  uses Windows tools. The server runs anywhere Docker does (or locally on the Windows PC).
- **The desktop app keeps its own view of an open chat.** Messages relayed into it show live in its window, but
  arrive labelled as coming from another session, so Claude won't treat them as your approval. Turns sent with
  **Send as me** show in the desktop window only after the chat is reopened or the app restarts (ChatLens can
  restart it for you when no chat is busy).
- Relaying finds the desktop chat by its name; two open chats with the same name are refused.
- **A chat opened in the desktop app while ChatLens is replying in it** stops there at that moment. ChatLens says so
  above the reply box, never relays a message into that old copy, and offers the refresh once the reply is done.
  Background work Claude left running keeps running too, unless you go on with the chat in the desktop app.
- **Background work a desktop chat left running** is not stopped without asking: sending as you, editing or rewinding
  offers to stop it, relay instead or wait, and refreshing the desktop app waits for it (or **Refresh anyway**).
- Chats started in ChatLens appear in the desktop app's sidebar only with **Settings → Desktop app → Add chats
  started here to the desktop app**.
- Desktop-only features such as Share, Open in, multi-select and drag-to-section are not included.
- Only one PC can use the older SSH sync mode; add other PCs from Settings.

## License

MIT, see [LICENSE](LICENSE).
