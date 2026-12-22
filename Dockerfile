# ChatLens container. glibc base: the Agent SDK pulls its
# linux-x64 Claude binary as an optional npm package.
FROM node:24-bookworm-slim

# Tools for Claude's shell when "Full tools" is on.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git curl ca-certificates python3 openssh-client jq less procps ripgrep \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server.mjs ./
COPY lib ./lib
COPY public ./public
# served to PCs while they pair (Settings > PCs > Add a PC)
COPY sync ./sync

# Everything ChatLens keeps lives under /data (mount one folder there; see compose.yaml).
# Missing subfolders are made on first start.
RUN mkdir -p /data && chown node:node /data

# uid 1000 (the usual first user on the host), so bind-mounted data stays writable.
# compose.yaml can run it as another uid (CHATLENS_UID/CHATLENS_GID).
USER node
ENV NODE_ENV=production \
    CHATLENS_HOSTED=1 \
    CHATLENS_HOST=0.0.0.0 \
    CHATLENS_PORT=4477 \
    CHATLENS_PROJECTS_DIR=/data/sync/projects \
    CHATLENS_DESKTOP_FILE=/data/sync/desktop.json \
    CHATLENS_LIVE_FILE=/data/sync/live.json \
    CHATLENS_BRIDGE_DIR=/data/bridge \
    CHATLENS_DATA_DIR=/data/app/state \
    CHATLENS_WORKSPACE=/data/app/workspace \
    HOME=/data/app/home
EXPOSE 4477
# /healthz answers "ok" without signing in and says nothing else.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${CHATLENS_PORT}/healthz" >/dev/null || exit 1
CMD ["node", "server.mjs"]
