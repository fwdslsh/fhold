ARG FHONE_BUILTIN_SPEECH=1

FROM node:26.15.1-bookworm-slim AS node-runtime
ARG NPM_VERSION=12.2.3
# Use npm's supported self-upgrade at build time, without altering its bundle.
# Keep npm's patched upstream bundle intact; do not override private packages.
RUN npm install --global "npm@${NPM_VERSION}" \
    && test "$(npm --version)" = "${NPM_VERSION}"

# Build the unchanged upstream scheduler with a patched supported Go runtime.
# Keep the compiler runtime explicit; no vendor code is patched.
FROM golang:1.27.5-bookworm AS scheduler-build
ARG SUPERCRONIC_VERSION=v0.2.52
RUN CGO_ENABLED=0 GOTOOLCHAIN=local go install \
    -ldflags="-X main.Version=${SUPERCRONIC_VERSION}" \
    "github.com/aptible/supercronic@${SUPERCRONIC_VERSION}"

FROM oven/bun:1.5.0 AS bun-runtime

FROM bun-runtime AS fhone-plugin
ARG FHONE_BUILTIN_SPEECH
ADD --checksum=sha256:a97fb4377e9e61507b4e87f6fe08653b092fd157bede574ef283dc7ac9a2dd16 https://github.com/fwdslsh/fhone/releases/download/v0.0.1-beta.2/fhone-opencode-plugin-0.0.1-beta.2.tgz /tmp/fhone.tgz
RUN mkdir -p /fhone \
    && tar --extract --gzip --file=/tmp/fhone.tgz --strip-components=1 --directory=/fhone
RUN case "$FHONE_BUILTIN_SPEECH" in \
      1) cd /fhone \
         && bun install --production --ignore-scripts --no-save \
         && bun -e 'require("sherpa-onnx-node")' ;; \
      0) ;; \
      *) echo 'FHONE_BUILTIN_SPEECH must be 0 or 1' >&2; exit 1 ;; \
    esac && chmod -R a+rX,a-w /fhone

FROM bun-runtime AS manifests
ARG TARGETARCH
WORKDIR /repo
COPY package.json bun.lock ./
COPY packages/lib/package.json ./packages/lib/package.json
COPY packages/skeleton/package.json ./packages/skeleton/package.json
COPY packages/guardian/package.json ./packages/guardian/package.json
COPY packages/cli/package.json ./packages/cli/package.json
COPY packages/portal/package.json ./packages/portal/package.json
COPY packages/electron/package.json ./packages/electron/package.json
COPY packages/claude-desktop/package.json ./packages/claude-desktop/package.json
COPY containers/assistant/tools/package.json ./containers/assistant/tools/package.json
COPY containers/assistant/claude-tools/package.json ./containers/assistant/claude-tools/package.json
COPY containers/assistant/codex-tools/package.json ./containers/assistant/codex-tools/package.json
COPY plugins/fhold/package.json ./plugins/fhold/package.json
FROM manifests AS native-tools
ARG ASSISTANT_EDITION=aio
# Separate dependency graph: Slim never copies native clients or their dependencies.
RUN mkdir -p node_modules \
    && case "$ASSISTANT_EDITION" in \
      aio) bun install --frozen-lockfile --production --linker hoisted --filter @fhold/claude-tools --filter @fhold/codex-tools ;; \
      claude|codex) bun install --frozen-lockfile --production --linker hoisted --filter "@fhold/${ASSISTANT_EDITION}-tools" ;; \
      slim) ;; \
      *) echo "Unknown Assistant edition: $ASSISTANT_EDITION" >&2; exit 1 ;; \
    esac

FROM manifests AS tools-core
ARG TARGETARCH
RUN bun install --frozen-lockfile --production --linker hoisted --filter @fhold/assistant-tools \
    && rm -rf node_modules/@opencode/cli-linux-x64-musl \
              node_modules/@opencode/cli-linux-x64-baseline \
              node_modules/@opencode/cli-linux-x64-baseline-musl \
              node_modules/@opencode/cli-linux-arm64-musl \
    && case "${TARGETARCH}" in \
      amd64) rm -rf node_modules/@img/sharp-libvips-linux-arm64 \
                    node_modules/@img/sharp-libvips-linuxmusl-arm64 \
                    node_modules/@img/sharp-linux-arm64 \
                    node_modules/@img/sharp-linuxmusl-arm64 \
                    node_modules/@img/sharp-libvips-linuxmusl-x64 \
                    node_modules/@img/sharp-linuxmusl-x64 ;; \
      arm64) rm -rf node_modules/@img/sharp-libvips-linux-x64 \
                    node_modules/@img/sharp-libvips-linuxmusl-x64 \
                    node_modules/@img/sharp-linux-x64 \
                    node_modules/@img/sharp-linuxmusl-x64 \
                    node_modules/@img/sharp-libvips-linuxmusl-arm64 \
                    node_modules/@img/sharp-linuxmusl-arm64 ;; \
      *) echo "unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac

# Both native harnesses install the same immutable upstream marketplace.
# Retain the release's bundled CLI: local marketplaces do not install dependencies.
ADD --checksum=sha256:86f1d7c553f1b931e16bae2826fb67285cefe7c3de62c56017e05b654dd4042b \
    https://codeload.github.com/itlackey/akm-plugins/tar.gz/6e619b8d5abcf54e6f0c0ddf51b297cba65547d2 /tmp/akm-claude.tar.gz
RUN mkdir -p /akm-marketplace/claude \
    && plugin_root=akm-plugins-6e619b8d5abcf54e6f0c0ddf51b297cba65547d2/claude \
    && tar -xzf /tmp/akm-claude.tar.gz -C /akm-marketplace/claude --strip-components=2 \
      "$plugin_root/.claude-plugin" "$plugin_root/.codex-plugin" "$plugin_root/commands" "$plugin_root/hooks" \
      "$plugin_root/shared" "$plugin_root/skills" "$plugin_root/package.json" "$plugin_root/README.md" \
      "$plugin_root/bun.lock" "$plugin_root/node_modules" \
    && tar -xzf /tmp/akm-claude.tar.gz -C /akm-marketplace --strip-components=1 \
      akm-plugins-6e619b8d5abcf54e6f0c0ddf51b297cba65547d2/.agents/plugins/marketplace.json \
      akm-plugins-6e619b8d5abcf54e6f0c0ddf51b297cba65547d2/.claude-plugin/marketplace.json \
      akm-plugins-6e619b8d5abcf54e6f0c0ddf51b297cba65547d2/LICENSE
# The published Codex catalog selects a Git source. This image distributes the
# same verified files locally, using Codex's native local marketplace source.
RUN bun -e 'const file = "/akm-marketplace/.agents/plugins/marketplace.json"; const catalog = await Bun.file(file).json(); const plugin = catalog.plugins.find(p => p.name === "akm"); if (!plugin) throw new Error("AKM marketplace entry missing"); plugin.source = {source: "local", path: "./claude"}; await Bun.write(file, JSON.stringify(catalog, null, 2) + "\n");'
# Node's official Linux binaries require libatomic on both native architectures.
RUN apt-get update && apt-get install -y --no-install-recommends libatomic1 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
ENV PATH="/repo/node_modules/.bin:${PATH}"
# AKM owns acquisition and integrity verification. Bake its native runtime into
# its ordinary cache, without retaining a build-only setup config or installing
# anything at container startup. Local embeddings are upstream-supported on x64;
# ARM64 uses native keyword search or an operator's remote embedding endpoint.
RUN export AKM_CACHE_DIR=/akm-cache AKM_CONFIG_DIR=/tmp/akm-build/config \
      AKM_DATA_DIR=/tmp/akm-build/data AKM_STATE_DIR=/tmp/akm-build/state \
    && bun -e "import { ensureRuntimeBinary } from 'akm-cli/dist/integrations/harnesses/opencode/runtime/binary.js'; await ensureRuntimeBinary();" \
    && if [ "${TARGETARCH}" = amd64 ]; then \
      akm setup --yes --embedding local --dir /tmp/akm-build/bundle --format json -q > /tmp/akm-setup.json \
      && bun -e "import assert from 'node:assert/strict'; const result = await Bun.file('/tmp/akm-setup.json').json(); assert.equal(result.semanticAssets, 'ready', JSON.stringify(result));"; \
    fi
FROM tools-core AS tools
ARG ASSISTANT_EDITION=aio
COPY --from=native-tools /repo/node_modules /native-tools/node_modules
ENV PATH="/native-tools/node_modules/.bin:${PATH}"
# Copy frequently edited sources after the download layers so their changes
# do not invalidate the marketplace and AKM runtime caches.
COPY packages/skeleton /repo/packages/skeleton
COPY packages/lib/src/control-plane/seed-manifest.ts packages/lib/src/control-plane/assistant-editions.ts /repo/packages/lib/src/control-plane/
COPY scripts/bake-assistant-assets.mjs /repo/scripts/bake-assistant-assets.mjs
# One source of built-in skills, exposed through AKM and each native plugin.
COPY plugins /fhold-plugins
COPY containers/assistant/build-edition.mjs /repo/containers/assistant/build-edition.mjs
RUN bun /repo/containers/assistant/build-edition.mjs "$ASSISTANT_EDITION" \
    && bun /repo/scripts/bake-assistant-assets.mjs /repo/packages/skeleton /assistant-defaults "$ASSISTANT_EDITION" \
    && mkdir -p /fhold-bundle/skills /native-defaults/claude /native-defaults/codex \
    && cp -R /assistant-defaults/system/assistant/skills/. /fhold-bundle/skills/ \
    && cp -R /fhold-bundle/skills /fhold-plugins/fhold/skills \
    && if [ "$ASSISTANT_EDITION" = aio ] || [ "$ASSISTANT_EDITION" = claude ]; then \
      CLAUDE_CONFIG_DIR=/native-defaults/claude claude plugin marketplace add /akm-marketplace \
      && CLAUDE_CONFIG_DIR=/native-defaults/claude claude plugin install akm@akm-plugins \
      && CLAUDE_CONFIG_DIR=/native-defaults/claude claude plugin marketplace add /fhold-plugins \
      && CLAUDE_CONFIG_DIR=/native-defaults/claude claude plugin install fhold@fhold-plugins; \
    fi \
    && if [ "$ASSISTANT_EDITION" = aio ] || [ "$ASSISTANT_EDITION" = codex ]; then \
      CODEX_HOME=/native-defaults/codex codex plugin marketplace add /akm-marketplace \
      && CODEX_HOME=/native-defaults/codex codex plugin add akm@akm-plugins \
      && CODEX_HOME=/native-defaults/codex codex plugin marketplace add /fhold-plugins \
      && CODEX_HOME=/native-defaults/codex codex plugin add fhold@fhold-plugins \
      && chmod a+r /native-defaults/codex/config.toml; \
    fi \
    && if [ "$ASSISTANT_EDITION" = slim ]; then rm -rf /akm-marketplace/* /akm-marketplace/.[!.]*; fi

# Playwright supports Noble on both architectures. Its security repositories
# supply patched graphics/XML libraries absent from the Debian 13 browser stack.
FROM ubuntu:24.04 AS runtime-base
ARG FHONE_BUILTIN_SPEECH

RUN set --; if [ "$FHONE_BUILTIN_SPEECH" = 1 ]; then set -- bzip2; fi \
    && apt-get update \
    && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends \
      bash ca-certificates curl git libatomic1 libnss-wrapper tzdata tini tree util-linux \
      ripgrep jq python3 python3-venv python3-pip sqlite3 zip unzip \
      poppler-utils file less procps "$@" \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc6)" ge '2.39-0ubuntu8.13' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' login)" ge '1:4.13+dfsg1-4ubuntu3.4' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' passwd)" ge '1:4.13+dfsg1-4ubuntu3.4' \
    && rm -rf /var/lib/apt/lists/*

COPY --from=scheduler-build /go/bin/supercronic /usr/local/bin/supercronic
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
# Copy only the locked browser packages before installing Chromium. BuildKit
# reuses this layer when AKM/agent dependencies change but Playwright does not.
COPY --from=tools-core /repo/node_modules/playwright /opt/fhold/tools/node_modules/playwright
COPY --from=tools-core /repo/node_modules/playwright-core /opt/fhold/tools/node_modules/playwright-core
# Install the locked upstream browser and its system libraries before USER fhold.
# A shared immutable cache survives home mounts and works on both native arches.
RUN node /opt/fhold/tools/node_modules/playwright/cli.js install --with-deps chromium \
    && ln -s "$(node -e 'process.stdout.write(require("/opt/fhold/tools/node_modules/playwright").chromium.executablePath())')" /usr/local/bin/chromium \
    && chmod -R a+rX /opt/ms-playwright \
    && chmod -R a-w /opt/ms-playwright \
    && rm -rf /var/lib/apt/lists/*
# A private session bus and the native Secret Service provider are shared by
# all editions. Start only the secrets component, without desktop/PAM services.
# Keep these OS tools after the browser layer so that it remains reusable.
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssh-client dbus gnome-keyring libsecret-tools libglib2.0-bin sudo \
    && rm -rf /var/lib/apt/lists/*
FROM runtime-base
ARG ASSISTANT_EDITION=aio
LABEL dev.fwdslsh.fhold.edition="${ASSISTANT_EDITION}"
COPY --from=tools /repo/node_modules /opt/fhold/tools/node_modules
COPY --from=native-tools /repo/node_modules /opt/fhold/native/node_modules
COPY --from=tools /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s bun /usr/local/bin/bunx
# Keep the compatible, pinned upstream npm/npx installed in the Node stage,
# not Debian's npm or a second package manager installation at startup.
COPY --from=node-runtime /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
COPY --from=tools /selected-tools.json /opt/fhold/tools/package.json
COPY containers/assistant/tools/a2a-peer.ts /opt/fhold/tools/a2a-peer.ts
COPY containers/assistant/entrypoint.sh /usr/local/bin/fhold-assistant
COPY containers/assistant/healthcheck.sh /usr/local/bin/fhold-healthcheck
COPY --chmod=0555 containers/assistant/keyring.sh /usr/local/bin/fhold-keyring
COPY containers/assistant/fhold-task.mjs /usr/local/bin/fhold-task
COPY --chmod=0555 containers/assistant/crontab.sh /usr/local/bin/crontab
COPY containers/assistant/fhold-recovery.mjs /usr/local/bin/fhold-recovery
COPY containers/assistant/recovery /usr/local/bin/recovery
COPY --from=tools /assistant-defaults /assistant-defaults
COPY containers/assistant/fhold-remote.mjs /usr/local/bin/fhold-remote
COPY containers/assistant/fhold-remote-setup.mjs /usr/local/bin/fhold-remote-setup
COPY containers/assistant/fhold-codex-recall.mjs /usr/local/bin/fhold-codex-recall.mjs
COPY --from=tools /akm-marketplace /akm-marketplace
COPY --from=tools /fhold-plugins /fhold-plugins
COPY plugins/fhold /opt/fhold/tools/plugins/fhold
COPY --from=tools /fhold-bundle /fhold-bundle
COPY --from=tools /native-defaults /native-defaults
COPY --from=tools /akm-cache /assistant-defaults/akm-cache
COPY --from=fhone-plugin /fhone /opt/fhold/fhone
COPY --chmod=755 containers/assistant/fhold-fhone-pair.sh /usr/local/bin/fhold-fhone-pair
# Native system configuration exists before the non-root entrypoint starts.
COPY --from=tools /assistant-defaults/system/assistant/ /etc/opencode/
COPY --from=tools /assistant-defaults/system/codex/ /etc/codex/

ARG PLATFORM_VERSION
ARG VCS_REF
ARG BUILD_DATE
ENV PLATFORM_VERSION=${PLATFORM_VERSION}
LABEL org.opencontainers.image.title="fhold Assistant" \
    dev.fwdslsh.fhold.recovery-partial-resume="1" \
    org.opencontainers.image.description="A home for your personal AI: OpenCode, persistent knowledge and recurring work" \
    org.opencontainers.image.source="https://github.com/fwdslsh/fhold" \
    org.opencontainers.image.url="https://github.com/fwdslsh/fhold" \
    org.opencontainers.image.revision="${VCS_REF}" \
    org.opencontainers.image.created="${BUILD_DATE}" \
    org.opencontainers.image.version="${PLATFORM_VERSION}" \
    org.opencontainers.image.licenses="MIT"

RUN test -n "$PLATFORM_VERSION" \
    && usermod -l fhold -d /home/fhold ubuntu \
    && groupmod -n fhold ubuntu \
    && gpasswd -d fhold sudo \
    && useradd --uid 1101 --create-home --home-dir /var/lib/fhold-credentials --shell /usr/sbin/nologin fhold-credentials \
    && chmod 0700 /var/lib/fhold-credentials \
    && chmod -R a-w /fhold-bundle /fhold-plugins /akm-marketplace /etc/opencode /etc/codex \
    && chmod -R a+rX /assistant-defaults /fhold-bundle /fhold-plugins /akm-marketplace /etc/opencode /etc/codex \
    && ln -s /fhold-plugins/fhold/scripts/activity.mjs /usr/local/bin/fhold-keepalive \
    && chmod 0555 /fhold-plugins/fhold/scripts/activity.mjs \
    && for command in opencode akm akm-web playwright; do \
      test -x "/opt/fhold/tools/node_modules/.bin/$command" || exit 1; \
      ln -s "/opt/fhold/tools/node_modules/.bin/$command" "/usr/local/bin/$command" || exit 1; \
    done \
    && for command in codex claude; do \
      if jq -e --arg tool "$command" '.harnesses | index($tool) != null' /opt/fhold/tools/package.json >/dev/null; then \
        test -x "/opt/fhold/native/node_modules/.bin/$command" || exit 1; \
        ln -s "/opt/fhold/native/node_modules/.bin/$command" "/usr/local/bin/$command" || exit 1; \
      fi; \
    done \
    && ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && chmod 0755 /usr/local/bin/fhold-assistant /usr/local/bin/fhold-task /usr/local/bin/fhold-recovery /usr/local/bin/fhold-remote /usr/local/bin/fhold-remote-setup /usr/local/bin/fhold-codex-recall.mjs /usr/local/bin/fhold-healthcheck \
    && ln -s fhold-remote /usr/local/bin/fhold-remote.mjs \
    && mkdir -p /home/fhold /etc/opencode /etc/akm /opt/akm/cache /opt/akm/data/state /stash /work \
    && chown -R fhold:fhold /home/fhold /etc/akm /opt/akm /stash /work \
    && chmod -R a+rwX /home/fhold /etc/akm /opt/akm /stash /work

ENV HOME=/home/fhold \
    XDG_RUNTIME_DIR=/tmp/fhold-session \
    DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/fhold-session/bus \
    OPENCODE_CONFIG_DIR=/etc/opencode \
    OPENCODE_CONFIG=/home/fhold/.config/opencode/opencode.json \
    OPENCODE_DISABLE_EMBEDDED_WEB_UI=true \
    OPENCODE_PORT=4096 \
    AKM_CONFIG_DIR=/etc/akm \
    AKM_CACHE_DIR=/opt/akm/cache \
    AKM_DATA_DIR=/opt/akm/data \
    AKM_STATE_DIR=/opt/akm/data/state \
    FH_SCHEDULER_ENABLED=1 \
    DISABLE_AUTOUPDATER=1 \
    BUN_OPTIONS="--no-env-file --config=/dev/null" \
    TZ=UTC \
    PATH="/home/fhold/.local/bin:/usr/local/bin:/usr/bin:/bin:/opt/fhold/tools/node_modules/.bin"

WORKDIR /work
EXPOSE 4096
# OpenCode starts after the AKM migration, which may take up to 10 minutes once.
HEALTHCHECK --interval=30s --timeout=10s --start-period=11m --retries=5 \
  CMD fhold-healthcheck

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/fhold-assistant"]
USER fhold
