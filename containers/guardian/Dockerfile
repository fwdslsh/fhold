FROM oven/bun:1.5.0 AS dependencies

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
RUN bun install --frozen-lockfile --production --linker hoisted --filter @fhold/guardian

FROM oven/bun:1.5.0-slim

ENV HOME=/home/fhold \
    PORT=8080 \
    PATH="/opt/fhold/node_modules/.bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

RUN apt-get update \
    && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends bash ca-certificates curl libbrotli1 ripgrep \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libbrotli1)" ge '1.1.0-2+deb13u1' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libssl3t64)" ge '3.5.10-1~deb13u1' \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' passwd)" ge '1:4.17.5-0+deb13u1' \
    && rm -rf /var/lib/apt/lists/*

COPY --from=dependencies /repo/node_modules /opt/fhold/node_modules

ARG GUARDIAN_VERSION
ARG VCS_REF
ARG BUILD_DATE
ENV GUARDIAN_VERSION=${GUARDIAN_VERSION}
LABEL org.opencontainers.image.title="fhold Guardian" \
    org.opencontainers.image.description="Authenticated MCP access and policy enforcement for fhold" \
    org.opencontainers.image.source="https://github.com/fwdslsh/fhold" \
    org.opencontainers.image.url="https://github.com/fwdslsh/fhold" \
    org.opencontainers.image.revision="${VCS_REF}" \
    org.opencontainers.image.created="${BUILD_DATE}" \
    org.opencontainers.image.version="${GUARDIAN_VERSION}" \
    org.opencontainers.image.licenses="MIT"

WORKDIR /opt/fhold/guardian-app
COPY packages/guardian/package.json ./package.json
COPY packages/guardian/src/assistant-client.ts \
     packages/guardian/src/a2a-agent.ts \
     packages/guardian/src/a2a-push.ts \
     packages/guardian/src/conversation.ts \
     packages/guardian/src/credentials.ts \
     packages/guardian/src/crypto.ts \
     packages/guardian/src/gateway-service.ts \
     packages/guardian/src/http-util.ts \
     packages/guardian/src/audit.ts \
     packages/guardian/src/content-screen.ts \
     packages/guardian/src/moderation.ts \
     packages/guardian/src/server.ts \
     packages/guardian/src/logger.ts \
     packages/guardian/src/mcp-agent.ts \
     packages/guardian/src/oauth.ts \
     packages/guardian/src/rate-limit.ts \
     packages/guardian/src/workspace-access.ts \
     packages/guardian/src/workspace-policy.ts \
     ./src/
COPY containers/guardian/entrypoint.sh /usr/local/bin/fhold-guardian

# Compose runs Guardian as the operator's UID, not fhold. That UID writes only
# Bun's transpiler cache under HOME and the audit log; .config/opencode is a
# read-only mount point. So only those two directories are world-writable.
RUN test -n "$GUARDIAN_VERSION" \
    && usermod -l fhold -d /home/fhold bun \
    && groupmod -n fhold bun \
    && chmod 0755 /usr/local/bin/fhold-guardian \
    && mkdir -p /home/fhold/.config/opencode /opt/fhold/logs \
    && chmod a+rwx /home/fhold /opt/fhold/logs

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD curl -sf http://127.0.0.1:8080/health || exit 1

USER fhold
ENTRYPOINT ["/usr/local/bin/fhold-guardian"]
