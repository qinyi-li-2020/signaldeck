# Stage 1: Build TypeScript AI Gateway
FROM node:22-slim AS builder

WORKDIR /app
COPY package.json tsconfig.json ./
RUN npm install --no-audit --no-fund
COPY src ./src
RUN npm run build

# Stage 2: Hardened non-root runtime with Antigravity CLI (`agy`) & Codex CLI (`codex`)
FROM node:22-slim AS runner

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    dbus \
    dbus-x11 \
    gnome-keyring \
    libsecret-1-0 \
    libsecret-tools \
    python3-minimal \
  && rm -rf /var/lib/apt/lists/*

# Install Codex CLI globally via npm (old @google/gemini-cli is intentionally removed)
RUN npm install -g --no-audit --no-fund @openai/codex \
  && npm cache clean --force

# Install official Antigravity CLI (`agy`) native binary into /usr/local/bin
RUN curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir /usr/local/bin \
  && chmod 0755 /usr/local/bin/agy \
  && agy --version \
  && rm -rf /root/.cache/antigravity

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=builder /app/dist ./dist
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
COPY scripts/pty-runner.py /usr/local/bin/pty-runner.py
RUN chmod 0755 /usr/local/bin/docker-entrypoint.sh /usr/local/bin/pty-runner.py

# Pre-create persistent auth & ephemeral work directories owned by non-root UID 1000 (`node`)
RUN mkdir -p /var/lib/ai-auth/antigravity /var/lib/ai-auth/codex /tmp/ai-work \
  && chown -R node:node /var/lib/ai-auth /tmp/ai-work /app

ENV NODE_ENV=production
ENV PORT=8085
ENV AI_AUTH_DIR=/var/lib/ai-auth
ENV AI_WORK_ROOT=/tmp/ai-work
ENV AGY_CLI_DISABLE_AUTO_UPDATE=true

USER node
EXPOSE 8085

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8085/api/ai/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "dist/server.js"]
