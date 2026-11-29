# Personal Server Platform

Modular, security-hardened self-hosted web platform running on a single Linux VPS (or locally) via **Docker Compose**, **Caddy 2**, and **PostgreSQL 16**.

## Included Modules

| Module | Stack | Purpose |
| --- | --- | --- |
| **Homepage Hub** (`homepage/`) | React + Vite + Tailwind | Unified telemetry hub, live module previews, Identity/RBAC/Integrations portal, and AI Utility Lab |
| **Auth Service** (`auth-service/`) | Go (distroless, UID 65532) | Standalone cross-subdomain SSO, Argon2id + TOTP 2FA + recovery codes, invite links, audit log, and generic module RBAC |
| **Market Telemetry** (`market-telemetry-platform/`) | Go (distroless) + React | Real-time multi-asset WebSocket charts (Binance 24/7 crypto key-free, Alpaca US equities & news, OANDA v20 Gold/FX/indices), historical analog finder, watchlist risk radar, and AI drawer |
| **Coffee Telemetry** (`coffee-telemetry-platform/`) | Go + Python OpenCV + React | Espresso extraction video upload, automatic orientation + 7-segment scale OCR, flow/weight curves, and bean/bag inventory |
| **AI Utility Gateway** (`ai-gateway/`) | Node 22 + TypeScript | Sandboxed, non-agentic gateway for **Antigravity CLI (`agy`)** and **Codex CLI (`codex`)** with per-user RBAC, weighted daily quotas, SSE streaming, saved session history, and browser-driven OAuth setup |

---

## Quick Start (One-Command Bootstrap)

```bash
git clone <your-repo-url> personal-server
cd personal-server
chmod +x scripts/setup.sh infra/secrets/up.sh ai-gateway/scripts/auth-cli.sh
./scripts/setup.sh
```

`./scripts/setup.sh` generates strong random credentials (`POSTGRES_PASSWORD`, isolated DB role passwords, `AUTH_ADMIN_PASSWORD`, `AUTH_ENCRYPTION_KEY`, and a separate `MARKETS_ENCRYPTION_KEY`) and lets you choose between two secret storage backends:

1. **Simple `.env` Mode** *(zero extra host tools — great for local dev or quick trials)*:
   - Writes `chmod 600 .env`.
   - Start with:
     ```bash
     docker compose up -d --build
     ```
2. **Hardened SOPS + age Mode** *(recommended for production VPS)*:
   - Generates an `age` keypair, `.sops.yaml`, and encrypted `secrets.enc.env` (all git-ignored), then deletes plaintext immediately.
   - Start with:
     ```bash
     sudo ./infra/secrets/up.sh --build
     ```
   - `up.sh` decrypts `secrets.enc.env` strictly into a **1 MiB RAM-only `tmpfs`** (`/run/momology-secrets`) with per-container least-privilege UID directories mounted read-only at `/run/secrets/*`.

> **Production Safety Guard**: When `APP_ENV=production` or `AUTH_COOKIE_SECURE=true`, backend services refuse to boot if placeholder passwords or dev encryption keys are still configured.

---

## Zero-SSH Integration Setup (AI Providers & Market Data Keys)

Once the stack is running, open your homepage (`http://localhost:8090` locally or `https://yourdomain.com` on VPS), sign in as your superadmin account, and open **Username → AI & Feed Integrations** (or **Identity Portal → Integrations**):

### 1. AI Providers (Antigravity CLI & Codex CLI)
- **OpenAI Codex CLI (ChatGPT Plus/Pro)**: Click **Connect** → open the OpenAI Device Login link → enter the one-time code shown in the UI. Completion is detected automatically and available models refresh immediately.
- **Google Gemini (Antigravity CLI)**: Click **Connect** → open the Google OAuth link → sign in and paste the authorization code back into the UI → click **Submit**. Credentials persist inside the container's unlocked GNOME Keyring (`./data/ai-auth/`).
- *(Optional CLI fallback on VPS: `./ai-gateway/scripts/auth-cli.sh agy` or `./ai-gateway/scripts/auth-cli.sh codex`.)*

### 2. Market Data Feeds (Hot-Reloadable, Encrypted)
- **Binance (Crypto)**: Works **24/7 with zero API keys**.
- **Alpaca Markets (US Equities & News)** & **OANDA v20 (XAUUSD, NDQ, FX)**: Enter read-only / paper / practice credentials directly in **Integrations**, click **Test**, then **Save & Hot-Reload**. Keys are encrypted at rest with AES-256-GCM (`MARKETS_ENCRYPTION_KEY`) and live streams connect immediately without restarting containers. *(Keys set in `.env` or `secrets.enc.env` also work automatically as a fallback.)*

---

## Security Architecture

- **Least-Privilege Secret Isolation**:
  - `auth-service` solely owns `momology_auth` DB write access and `AUTH_ENCRYPTION_KEY`.
  - `markets-backend-go` has zero auth DB credentials or TOTP keys; it owns `MARKETS_ENCRYPTION_KEY` for encrypted market API keys and delegates session verification over HTTP to `auth-service`.
  - `ai-gateway` runs as non-root UID `1000` with `cap_drop: ALL`, `no-new-privileges`, scrubbed subprocess environments, and strict deny-all tool policies (`toolPermission: "strict"` for `agy`, `--sandbox read-only --ephemeral` for `codex`).
- **Network Segmentation**: Dedicated Docker bridge networks (`internal`, `auth_net`, `markets_net`, `ai_net`, `edge_net`).
- **Cloudflare Origin TLS & Optional Basic Auth**: Drop-in templates live in [caddy/tls.d/cloudflare_origin.caddy.example](./caddy/tls.d/cloudflare_origin.caddy.example) and [caddy/auth.d/basic_auth.caddy.example](./caddy/auth.d/basic_auth.caddy.example).

---

## Local Development

### Node / Frontends & AI Gateway (`fnm` + `pnpm`)
```bash
fnm use
pnpm install
pnpm run dev:coffee
pnpm run build:all
pnpm run test:ai
```

### Python CV Worker (`conda`)
```bash
cd coffee-telemetry-platform/cv-worker-py
conda env create -f environment.yml
conda activate coffee-cv
pytest -v
```

---

## License

Licensed under the [MIT License](./LICENSE).
