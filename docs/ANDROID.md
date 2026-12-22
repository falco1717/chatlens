# The ChatLens Android app

ChatLens works in any phone browser, and you can add it to the home screen. The Android app is the same
ChatLens in a full-screen window with no address bar, with notifications that arrive like any app's. It is a
[Trusted Web Activity](https://developer.chrome.com/docs/android/trusted-web-activity) (TWA): a small APK that
opens **your** server's address in Chrome's engine. Because it is tied to your address and your signing key,
you build it yourself, on the Docker host, with `android/build-apk.sh`.

## Requirements

- ChatLens running and reachable at its `https://` address ([INSTALL.md](INSTALL.md)). The app is built for
  one address; a plain `http://` or a path after the host is refused.
- On the build machine (normally the Docker host): **Docker**, **openssl** and **bash**, and a ChatLens state
  folder to write into (the script checks that `chatlens-data/app/state` exists).
- About 1.5 GB of disk for the first build.

Nothing is installed on the host itself. The build runs in a throwaway `eclipse-temurin:17-jdk` container,
which on the first run downloads:

- Debian packages for Node.js, npm, curl, unzip and python3 (inside the container);
- the Android command-line tools, then `platform-tools`, `platforms;android-34` and `build-tools;34.0.0`;
- Bubblewrap (`@bubblewrap/cli` 1.21.0, Google's TWA builder) and Gradle's dependencies.

The SDK and Gradle caches are kept in the Docker volumes `chatlens-android-sdk` and `chatlens-android-gradle`,
so later builds are much faster (about 1 GB is downloaded the first time).

## Build

From the repository folder on the server, as the user that owns `chatlens-data`:

```bash
bash android/build-apk.sh --url https://chatlens.example.com
```

`--url` can be left out when `.env` has `CHATLENS_PUBLIC_URL`. At the end it prints:

```
  APK:        .../chatlens-data/app/state/downloads/chatlens.apk (...)
  assetlinks: .../chatlens-data/app/state/assetlinks.json (fingerprint AB:CD:...)
  Check:      curl -s https://chatlens.example.com/.well-known/assetlinks.json
  Back up /home/me/.chatlens-android/chatlens.keystore and .../keystore.pass: without them no future build can update an install.
```

Run the `curl` line: it must print the JSON with your package id and fingerprint. ChatLens serves both files
straight from its state folder, with no restart.

### Options

| Option | Default | Meaning |
|---|---|---|
| `--url URL` | `CHATLENS_PUBLIC_URL` from the environment or `./.env` | The `https://host[:port]` the app opens. |
| `--package-id ID` | the host name reversed plus `.app` (`chatlens.example.com` gives `com.example.chatlens.app`) | The Android package id. One per server; keep it the same for every build. Also `CHATLENS_PACKAGE_ID`. |
| `--data-dir DIR` | `./chatlens-data` | The folder `compose.yaml` mounts at `/data`. |
| `--state-dir DIR` | `DIR/app/state` | ChatLens's state folder directly, for other layouts (e.g. `/opt/chatlens/data/state` with `deploy/example/`). Overrides `--data-dir`. |
| `--work-dir DIR` | `~/.chatlens-android` | Where the generated project and the **signing key** live. Keep it out of the data folder. |
| `--version NAME` | `1.0.0` | Version name shown in Android's app info. |
| `--version-code N` | `1` | Whole number that must go up for every build you want installed over an older one. |
| `--clean` | | Throw away the generated project first (the key is kept). Use it if a build fails half-way. |

`bash android/build-apk.sh --help` prints the same list.

## Where things go

| File | Where | Notes |
|---|---|---|
| The APK | `chatlens-data/app/state/downloads/chatlens.apk` | Served at `/downloads/chatlens.apk` to signed-in users (Settings → Notifications → Android app → **Download**), and through 24-hour install links (**Copy install link**). |
| Digital Asset Links | `chatlens-data/app/state/assetlinks.json` | Served at `/.well-known/assetlinks.json`, open without sign-in. It proves the app and the site belong together, which is what removes the address bar. |
| Signing key | `~/.chatlens-android/chatlens.keystore` | Made on the first build (RSA 2048, valid about 27 years). |
| Key password | `~/.chatlens-android/keystore.pass` | Random, made on the first build. |
| Generated project | `~/.chatlens-android/project/` | Can be deleted; `--clean` does. |

**Back up `chatlens.keystore` and `keystore.pass` now.** Android only installs an update signed with the same
key. If you lose it, every phone has to uninstall the app and install a newly signed one.

If you run the script with `sudo`, `~` becomes root's home and a new key is made in `/root/.chatlens-android`.
Pass `--work-dir /home/you/.chatlens-android` to keep using the same key.

## Install it on a phone

1. On the phone, open ChatLens in Chrome and sign in.
2. Open **Settings → Notifications** and press **Download** next to **Android app**.

   Or, from a computer where you are signed in, press **Copy install link** there instead and send the link to
   the phone (a message to yourself, a QR code...). It downloads the APK without signing in, for 24 hours; anyone
   who has the link in that time can download the app (it still only works with your server and password).
   Behind a login proxy (`CHATLENS_AUTH=proxy`), let `/downloads/link/*` through it
   ([INSTALL.md, 6c](INSTALL.md#6c-behind-a-login-proxy-chatlens_authproxy)).
3. Open the downloaded `ChatLens.apk`. Android asks to allow installs from Chrome (or your browser) the first
   time: allow it, go back, and install. Play Protect may warn about an app it doesn't know; the app is the one
   you just built.
4. Open **ChatLens** from the app drawer. Sign in if asked. There should be no address bar; if there is, see
   [Troubleshooting](TROUBLESHOOTING.md#the-android-app-shows-an-address-bar).

To install on someone else's phone, send them the APK file or an install link; it only works with your server and your password.

## Notifications in the app

1. In the app, open **Settings → Notifications → Phone and app notifications**.
2. Press **Turn on for this device** and allow notifications (Android 13 and later ask).
3. Press **Send a test**. A notification should arrive within a few seconds, even with the app closed.
4. Choose which kinds you want: permission requests, questions and plans, finished tasks.

The device appears under **Devices getting notifications** as "ChatLens app on Android". Nothing is sent for a
chat that is on screen. If a test doesn't arrive, see
[Troubleshooting](TROUBLESHOOTING.md#notifications-dont-arrive).

## Updating the app

The app shows your server's current ChatLens, so server updates need no new APK. Rebuild only to change the
address, name or icons, or after a ChatLens release that changes the app itself:

```bash
bash android/build-apk.sh --url https://chatlens.example.com --version 1.0.1 --version-code 2
```

Use the **same work folder (same key)** and the **same package id**, and raise `--version-code` every time.
Then download and install the new APK on each phone; Android installs it over the old one and keeps the sign-in.
