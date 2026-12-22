#!/usr/bin/env bash
# Builds the ChatLens Android app: a signed Trusted Web Activity (a full-screen Chrome view of
# your ChatLens, with notifications) for your own server. Everything runs in Docker (Bubblewrap,
# JDK 17 and the Android SDK, cached in Docker volumes); the first build downloads ~1 GB.
#
# Run it on the Docker host, from the repository:
#
#   bash android/build-apk.sh --url https://chatlens.example.com
#
# Options (or the environment variable in brackets):
#   --url URL          ChatLens's public https address [CHATLENS_PUBLIC_URL, also read from ./.env]
#   --package-id ID    Android package id, unique per server [CHATLENS_PACKAGE_ID]
#                      (default: made from the host name, e.g. com.example.chatlens.app)
#   --data-dir DIR     the folder compose.yaml mounts at /data [default: ./chatlens-data];
#                      the app goes to DIR/app/state/downloads/chatlens.apk and the
#                      signing fingerprint to DIR/app/state/assetlinks.json
#   --state-dir DIR    ChatLens's state folder directly (CHATLENS_DATA_DIR inside the
#                      container), for other layouts; overrides --data-dir
#   --work-dir DIR     where the generated project and the SIGNING KEY live
#                      [default: ~/.chatlens-android]; keep it out of the data folder
#   --version NAME     app version name [1.0.0]; --version-code N  app version code [1]
#                      (raise the code for every build you want installed over an older one)
#   --clean            discard the generated project first (the signing key is kept)
#
# Afterwards, Settings > Notifications > Android app > Download in ChatLens serves the APK, and
# the server publishes assetlinks.json, which lets the app open without an address bar.
# With ChatLens's built-in sign-in, /.well-known/assetlinks.json is already open to everyone,
# so no proxy exception is needed (behind a login proxy, CHATLENS_AUTH=proxy, let that path
# through without the login). Back up the signing key: without it no later build can update
# an installed app.
set -Eeuo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
die() { printf '  x %s\n' "$*" >&2; exit 1; }

URL="${CHATLENS_PUBLIC_URL:-}"
PACKAGE_ID="${CHATLENS_PACKAGE_ID:-}"
DATA_DIR="${REPO}/chatlens-data"
STATE_DIR=""
WORK_DIR="${HOME}/.chatlens-android"
VERSION_NAME="1.0.0"
VERSION_CODE="1"
CLEAN=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --url) URL="${2:?}"; shift 2 ;;
    --package-id) PACKAGE_ID="${2:?}"; shift 2 ;;
    --data-dir) DATA_DIR="${2:?}"; shift 2 ;;
    --state-dir) STATE_DIR="${2:?}"; shift 2 ;;
    --work-dir) WORK_DIR="${2:?}"; shift 2 ;;
    --version) VERSION_NAME="${2:?}"; shift 2 ;;
    --version-code) VERSION_CODE="${2:?}"; shift 2 ;;
    --clean) CLEAN=1; shift ;;
    -h|--help) awk 'NR == 1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) die "Unknown option: $1 (see --help)" ;;
  esac
done

# The address: from --url, the environment, or the repository's .env.
if [[ -z "${URL}" && -f "${REPO}/.env" ]]; then
  URL="$(sed -n 's/^[[:space:]]*CHATLENS_PUBLIC_URL[[:space:]]*=[[:space:]]*//p' "${REPO}/.env" | tail -1 | tr -d "\"'\r")"
fi
[[ -n "${URL}" ]] || die "Give ChatLens's public address: --url https://chatlens.example.com"
[[ "${URL}" =~ ^https://([A-Za-z0-9.-]+)(:[0-9]+)?/?$ ]] || die "The address must be https://host (no path): ${URL}"
HOST="${BASH_REMATCH[1]}${BASH_REMATCH[2]}"
HOST_ONLY="${BASH_REMATCH[1]}"

# Package id: the host name reversed (chatlens.example.com -> com.example.chatlens.app).
if [[ -z "${PACKAGE_ID}" ]]; then
  PACKAGE_ID="$(echo "${HOST_ONLY}" | tr 'A-Z' 'a-z' | awk -F. '{ for (i = NF; i > 0; i--) printf "%s%s", $i, (i > 1 ? "." : "") }' \
    | sed -E 's/[^a-z0-9.]/_/g; s/(^|\.)([0-9])/\1x\2/g').app"
  [[ "${PACKAGE_ID}" == *.*.* ]] || PACKAGE_ID="app.chatlens.${PACKAGE_ID}"
fi
[[ "${PACKAGE_ID}" =~ ^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$ ]] || die "Not a valid Android package id: ${PACKAGE_ID}"
[[ "${VERSION_CODE}" =~ ^[0-9]+$ ]] || die "--version-code must be a whole number"

STATE_DIR="${STATE_DIR:-${DATA_DIR}/app/state}"
OUT_APK="${STATE_DIR}/downloads/chatlens.apk"
ASSETLINKS="${STATE_DIR}/assetlinks.json"
ICON_DIR="${REPO}/public"
KEYSTORE="${WORK_DIR}/chatlens.keystore"
PASS_FILE="${WORK_DIR}/keystore.pass"
SDK_VOLUME="chatlens-android-sdk"
GRADLE_VOLUME="chatlens-android-gradle"

command -v docker >/dev/null || die "docker is required"
command -v openssl >/dev/null || die "openssl is required"
for f in icon-192.png icon-512.png icon-maskable-512.png manifest.webmanifest; do [[ -f "${ICON_DIR}/${f}" ]] || die "missing ${ICON_DIR}/${f}"; done
[[ -d "${STATE_DIR}" ]] || die "No ChatLens state folder at ${STATE_DIR}. Start ChatLens once first, or pass --data-dir / --state-dir."
mkdir -p "${STATE_DIR}/downloads" 2>/dev/null && [[ -w "${STATE_DIR}/downloads" ]] \
  || die "Cannot write ${STATE_DIR}/downloads. It belongs to the container's user: run this as that user, or with sudo."

echo "  Building ChatLens for https://${HOST} as ${PACKAGE_ID} (version ${VERSION_NAME}, code ${VERSION_CODE})"
mkdir -p "${WORK_DIR}/project" "${WORK_DIR}/icons"
chmod 700 "${WORK_DIR}"
cp "${ICON_DIR}"/icon-192.png "${ICON_DIR}"/icon-512.png "${ICON_DIR}"/icon-maskable-512.png "${ICON_DIR}"/manifest.webmanifest "${WORK_DIR}/icons/"

if [[ ! -f "${PASS_FILE}" ]]; then
  ( umask 077; openssl rand -base64 24 | tr -d '/+=' | head -c 28 > "${PASS_FILE}" )
fi
KS_PASS="$(cat "${PASS_FILE}")"

# The icons and manifest are served to Bubblewrap from inside the build container, so the
# build doesn't depend on the server being up or reachable from the build host.
docker run --rm \
  -v "${WORK_DIR}:/work" -v "${SDK_VOLUME}:/sdk" -v "${GRADLE_VOLUME}:/root/.gradle" \
  -e KS_PASS="${KS_PASS}" -e HOST="${HOST}" -e PACKAGE_ID="${PACKAGE_ID}" \
  -e VERSION_NAME="${VERSION_NAME}" -e VERSION_CODE="${VERSION_CODE}" -e CLEAN="${CLEAN}" \
  -e HOST_OWNER="$(id -u):$(id -g)" -w /work \
  eclipse-temurin:17-jdk bash -euo pipefail -c '
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq >/dev/null
    apt-get install -y -qq curl unzip nodejs npm python3 >/dev/null
    export ANDROID_HOME=/sdk ANDROID_SDK_ROOT=/sdk
    if [ ! -d /sdk/cmdline-tools/latest ]; then
      mkdir -p /sdk/cmdline-tools
      curl -sSL -o /tmp/tools.zip https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
      unzip -q /tmp/tools.zip -d /sdk/cmdline-tools && mv /sdk/cmdline-tools/cmdline-tools /sdk/cmdline-tools/latest
    fi
    export PATH="/sdk/cmdline-tools/latest/bin:/sdk/platform-tools:$PATH"
    ln -sfn /sdk/cmdline-tools/latest/bin /sdk/bin; ln -sfn /sdk/cmdline-tools/latest/lib /sdk/lib
    yes | sdkmanager --licenses >/dev/null 2>&1 || true
    sdkmanager --install "platform-tools" "platforms;android-34" "build-tools;34.0.0" >/dev/null 2>&1
    npm install -g @bubblewrap/cli@1.21.0 --silent >/dev/null 2>&1
    mkdir -p /root/.bubblewrap
    printf "{ \"jdkPath\": \"/opt/java/openjdk\", \"androidSdkPath\": \"/sdk\" }\n" > /root/.bubblewrap/config.json

    # The signing key, made once and kept outside the project.
    if [ ! -f /work/chatlens.keystore ]; then
      keytool -genkeypair -v -keystore /work/chatlens.keystore -alias chatlens -keyalg RSA -keysize 2048 -validity 10000 \
        -storepass "$KS_PASS" -keypass "$KS_PASS" -dname "CN=ChatLens" >/dev/null 2>&1
    fi
    keytool -list -v -keystore /work/chatlens.keystore -alias chatlens -storepass "$KS_PASS" \
      | sed -n "s/.*SHA256: *//p" | head -1 > /work/fingerprint.txt

    (cd /work/icons && python3 -m http.server 8765 --bind 127.0.0.1 >/dev/null 2>&1 &) ; sleep 1

    cd /work/project
    if [ "$CLEAN" = "1" ]; then find /work/project -mindepth 1 -delete; fi
    cat > twa-manifest.json <<MANIFEST
{
  "packageId": "${PACKAGE_ID}",
  "host": "${HOST}",
  "name": "ChatLens",
  "launcherName": "ChatLens",
  "display": "standalone",
  "themeColor": "#1f1e1d",
  "themeColorDark": "#1f1e1d",
  "navigationColor": "#1f1e1d",
  "navigationColorDark": "#1f1e1d",
  "navigationDividerColor": "#1f1e1d",
  "navigationDividerColorDark": "#1f1e1d",
  "backgroundColor": "#1f1e1d",
  "enableNotifications": true,
  "startUrl": "/?source=twa",
  "iconUrl": "http://127.0.0.1:8765/icon-512.png",
  "maskableIconUrl": "http://127.0.0.1:8765/icon-maskable-512.png",
  "appVersionName": "${VERSION_NAME}",
  "appVersionCode": ${VERSION_CODE},
  "splashScreenFadeOutDuration": 300,
  "enableSiteSettingsShortcut": true,
  "alphaDependencies": { "enabled": false },
  "additionalTrustedOrigins": [],
  "retainedBundles": [],
  "displayOverride": [],
  "fingerprints": [],
  "shortcuts": [],
  "signingKey": { "path": "/work/chatlens.keystore", "alias": "chatlens" },
  "fallbackType": "customtabs",
  "webManifestUrl": "http://127.0.0.1:8765/manifest.webmanifest",
  "fullScopeUrl": "https://${HOST}/",
  "minSdkVersion": 23,
  "orientation": "default",
  "features": {},
  "isChromeOSOnly": false,
  "isMetaQuest": false,
  "generatorApp": "chatlens-build-script"
}
MANIFEST
    bubblewrap update --skipVersionUpgrade 2>&1 | tail -5
    export BUBBLEWRAP_KEYSTORE_PASSWORD="$KS_PASS" BUBBLEWRAP_KEY_PASSWORD="$KS_PASS"
    bubblewrap build --skipPwaValidation 2>&1 | tail -25
    chown -R "$HOST_OWNER" /work/project /work/fingerprint.txt /work/chatlens.keystore
  '

APK_SRC="$(find "${WORK_DIR}/project" -name 'app-release-signed.apk' | head -1)"
[[ -n "${APK_SRC}" ]] || die "No signed APK was produced; re-run with --clean or read the output above."
FP="$(cat "${WORK_DIR}/fingerprint.txt")"
[[ -n "${FP}" ]] || die "Could not read the signing fingerprint."
cp "${APK_SRC}" "${OUT_APK}.tmp" && mv "${OUT_APK}.tmp" "${OUT_APK}"; chmod 644 "${OUT_APK}"
cat > "${ASSETLINKS}.tmp" <<JSON
[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"android_app","package_name":"${PACKAGE_ID}","sha256_cert_fingerprints":["${FP}"]}}]
JSON
mv "${ASSETLINKS}.tmp" "${ASSETLINKS}"; chmod 644 "${ASSETLINKS}"
echo "  APK:        ${OUT_APK} ($(du -h "${OUT_APK}" | cut -f1))"
echo "  assetlinks: ${ASSETLINKS} (fingerprint ${FP})"
echo "  Check:      curl -s https://${HOST}/.well-known/assetlinks.json"
echo "  Back up ${KEYSTORE} and ${PASS_FILE}: without them no future build can update an install."
