# Projects

A ChatLens project is a **folder on one of your PCs and its git repository**. Its page shows the chats that work on
it, whether there is new work to pull, recent commits, pushed branches and the hand-off note, and has a box to start a
new chat in that folder.

The repository is how work moves between people, PCs and cloud threads: one side pushes, the other picks up. Any git
host works (GitHub, GitLab, Bitbucket, your own server).

## What carries over, and what doesn't

| Carries over (through git) | Doesn't |
|---|---|
| The code: whatever was committed and pushed | The conversation. Each chat stays where it ran |
| `HANDOFF.md`: goal, what's done, next steps, how to run it, open questions | Uncommitted changes, and files git ignores (`.env`, build output) |
| `CLAUDE.md`: the project's instructions, if it is committed | Your own `~/.claude` instructions, memory, connectors and settings |

ChatLens doesn't read or sync claude.ai Projects; other apps can't. The optional **link** on a project is a bookmark.

## Adding a project

**Projects → Add a project** offers three ways:

- **From your chats:** folders your chats ran in or changed files in, git repositories first.
- **Type a folder:** any full path on the PC.
- **Clone a repo:** an `https://` or SSH address (`git@host:owner/repo.git`) into a new or empty folder. Other kinds of
  address, and addresses with a password or token in them, are refused.

**Which chats belong:** chats that run in the folder or below it, and chats that run elsewhere but changed files in it
(marked "edited files here"; only edits made with Claude's file tools count, not ones made by shell commands). In a
chat's menu, **Move to project** adds one by hand and **Not part of this project** takes one out. A chat that changed
files in several projects shows in each.

**Instructions:** *Edit instructions* in the project's menu opens the folder's `CLAUDE.md`, the file Claude Code, the
desktop app and cloud threads read. ChatLens keeps no copy of its own. Commit it if others should get it.

**Removing a project** removes only the entry in ChatLens. The folder, repository and chats stay.

## Picking up

The status line comes from what the PC last fetched, so it says when that was. **Check now** asks the remote.

**Pick up** does this:

1. Runs `git fetch --prune` and shows the new commits, who made them, and the hand-off note.
2. Pulls them **fast-forward only**, or switches to the pushed branch you chose.
3. Starts a chat in the folder with a message you can read and change first: read `HANDOFF.md` and the new commits, say
   where things stand, continue with the next step.

It changes nothing, and says why, when:

- the folder has changes that aren't committed (new files count),
- your branch and the pushed one have both moved on (ChatLens doesn't merge or rebase; ask Claude to, in a chat),
- a merge, rebase or similar is unfinished,
- Claude is working in the folder or in one of the project's chats,
- a pushed file would replace one of yours that git ignores.

ChatLens never merges, rebases, resets, stashes, force-pushes or deletes. Pulls and switches from ChatLens don't run
the repository's git hooks.

> The note and commits are written by whoever can push to the repository, and Claude reads them and acts. Look at who
> wrote them, and pick a permission mode that asks first if you aren't sure. The message ChatLens suggests tells Claude
> to treat them as information, not as your instructions.

## Handing off

**Hand off** shows the exact repository and branch, and the message Claude gets, which you can change. When you press
**Commit and push**, Claude writes or updates `HANDOFF.md`, commits that work and pushes the branch. On the default
branch it makes a new branch first, unless you choose otherwise. Nothing is pushed without that button. If the chat's
permission mode asks before running commands, the push also appears as a card to approve.

Pick the chat that did the work: it knows what to write. A new chat only knows what is in the folder.

**Everyone who can see the repository can read the note.** The message asks Claude to leave out secrets and private
details; check the note if the repository is public.

Afterwards the project's page (and the chat) says whether the branch really arrived, and offers a short message to copy
and send. Without a remote, Claude can still write the note, but there is nowhere to push it.

## claude.ai cloud threads

As of 2026-12-22, from [Anthropic's documentation](https://code.claude.com/docs/en/claude-projects.md) (this may
change):

- claude.ai's cloud Projects work only with repositories on **github.com**, with the Claude GitHub App installed on the
  repository. GitLab, Bitbucket and GitHub Enterprise Server aren't supported there.
- Hand-offs through GitLab or any other host still work between PCs, teammates and ChatLens, just not with claude.ai
  threads.
- Cloud threads load the repository's `CLAUDE.md`, `.claude/CLAUDE.md` and `.claude/rules/`. They don't load
  `HANDOFF.md` by themselves, so the message ChatLens offers tells Claude to read it and names the branch. Paste it into
  the thread.

To bring work back from a cloud thread, have it update `HANDOFF.md` and push a branch, then use **Pick up** and choose
that branch.

## Git sign-in on the PC

ChatLens uses the PC's own git sign-in. It never asks for, sees or stores a password or token, and never opens a
sign-in window. When the sign-in is missing it tells you so; fix it once on the PC:

- **GitHub over HTTPS:** in PowerShell run `git ls-remote https://github.com/owner/repo.git` and sign in in the window
  Git opens, or run `gh auth login` if you use the GitHub CLI.
- **GitLab and other hosts over HTTPS:** run `git ls-remote https://host/owner/repo.git`. If Git asks for a user name and
  password, use an access token as the password, with permission to read and write repositories
  (`read_repository` and `write_repository` on GitLab).
- **SSH:** add the PC's public key (in `%USERPROFILE%\.ssh`, a file ending in `.pub`) to your account on the host, then run
  `ssh -T git@host` once and accept the host's fingerprint after checking it. A key with a passphrase must be loaded in
  the SSH agent, since ChatLens can't type it.

Then press **Try again**.

## Several PCs

On a hosted server a project belongs to the PC its folder is on, and its git work runs there. Add the same repository
as a project on each PC to move work between them. If ChatLens says to update a PC's agent, that agent is from before
Projects: an installed agent updates itself once nothing is running on that PC.

## Privacy

- The server keeps the project's name, PC, folder path, link, the chats you added or removed, and the last hand-off's
  branch and time, in `projects.json` in its data folder.
- Status, commits, branch names and the note are read from the PC when you open a project, and aren't stored.
- Passwords and tokens inside a remote's address are taken out on the PC before the address is sent anywhere.
