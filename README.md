# SignalDeck

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**English** | [简体中文](./README.zh-CN.md)

**SignalDeck** is a modular, security-hardened, self-hosted personal telemetry and AI platform designed to run on a single Linux VPS (or locally) via **Docker Compose**, **Caddy 2**, and **PostgreSQL 16**.

---

## Highlights & Included Modules

| Module | Stack | Purpose |
| --- | --- | --- |
| **Homepage Hub** (`homepage/`) | React · Vite · Tailwind | Unified telemetry hub, live module previews, Identity/RBAC/Integrations portal, and AI Utility Lab |
| **Auth Service** (`auth-service/`) | Go (distroless, UID `65532`) | Standalone cross-subdomain SSO, Argon2id + TOTP 2FA + backup codes, one-time invite links, security audit log, and generic per-module RBAC |
| **Market Telemetry** (`market-telemetry-platform/`) | Go (distroless) · React | Real-time WebSocket charts (Binance 24/7 crypto key-free, Alpaca US equities & news, OANDA v20 Gold/FX/indices), 7D watchlist sparklines, quantitative historical analog finder, watchlist risk radar, and grounded AI drawer |
| **Coffee Telemetry** (`coffee-telemetry-platform/`) | Go · Python OpenCV · React | Espresso extraction video upload, automatic orientation + 7-segment scale OCR, flow/weight telemetry curves, and bean/bag inventory |
| **AI Utility Gateway** (`ai-gateway/`) | Node 22 · TypeScript | Sandboxed, non-agentic gateway for **Antigravity CLI (`agy`)** and **Codex CLI (`codex`)** with per-user RBAC, weighted daily quotas, SSE streaming, saved session history, and browser-driven OAuth setup |

---

## Architecture

```mermaid
flowchart LR
  Browser["Browser (HTTPS / WSS)"] --> Caddy["Caddy 2 Reverse Proxy"]

  subgraph edge_net["edge_net / internal"]
    Caddy --> Home["Static SPAs (Home / Markets / Coffee)"]
    Caddy --> Auth["auth-service (:8082)\nDistroless UID 65532"]
    Caddy --> Markets["markets-backend-go (:8081)\nDistroless UID 65532"]
    Caddy --> Coffee["coffee-backend-go (:8080)"]
    Caddy --> AI["ai-gateway (:8085)\nNode UID 1000 · agy + codex"]
  end

  Coffee --> CV["coffee-cv-worker (:8000)\nPython OpenCV"]
  Markets -. "HTTP session check" .-> Auth
  AI -. "HTTP session check" .-> Auth

  Auth -->|"auth_net"| PG[("PostgreSQL 16\nIsolated DBs & Roles")]
  Markets -->|"markets_net"| PG
  Coffee -->|"internal"| PG
  AI -->|"ai_net"| PG
```

---

## Prerequisites

- **Docker Engine** & **Docker Compose v2** (`docker compose`)
- **`openssl`** (used by `./scripts/setup.sh` to generate random secrets)
- *(Optional, recommended for VPS production)* **`sops`** and **`age`** for encrypted secret management with RAM-only `tmpfs` mounting

---

## Quick Start (One-Command Bootstrap)

```bash
git clone https://github.com/qinyi-li-2020/signaldeck.git
cd signaldeck
chmod +x scripts/setup.sh infra/secrets/up.sh ai-gateway/scripts/auth-cli.sh
./scripts/setup.sh
```

`./scripts/setup.sh` generates strong random credentials (`POSTGRES_PASSWORD`, isolated DB role passwords, `AUTH_ADMIN_PASSWORD`, `AUTH_ENCRYPTION_KEY`, and a distinct `MARKETS_ENCRYPTION_KEY`) and lets you choose between two secret storage modes:

1. **Simple `.env` Mode** *(zero extra host tools — best for local dev or quick trials)*:
   - Writes `chmod 600 .env` (git-ignored).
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
   - `up.sh` decrypts `secrets.enc.env` strictly into a **1 MiB RAM-only `tmpfs`** (`/run/momology-secrets`, configurable via `SECRETS_DIR`) with per-container least-privilege UID directories mounted read-only at `/run/secrets/*`.
   - *(Optional)* Enable auto-start on VPS reboot using [infra/secrets/momology.service.example](./infra/secrets/momology.service.example).

> **Production Safety Guard**: When `APP_ENV=production` or `AUTH_COOKIE_SECURE=true`, backend services refuse to boot if placeholder passwords or dev encryption keys are still configured.

### Local Endpoints vs. Production Subdomains

| Module | Local Default | Production Subdomain Example |
| --- | --- | --- |
| **Homepage Hub & Admin Portal** | `http://localhost:8090` | `https://yourdomain.com` |
| **Market Telemetry Terminal** | `http://localhost:8089` | `https://markets.yourdomain.com` |
| **Coffee Telemetry Lab** | `http://localhost:8088` | `https://coffee.yourdomain.com` |

---

## Zero-SSH Integration Setup (AI Providers & Market Data Keys)

Once the stack is running, open your homepage (`http://localhost:8090` locally or `https://yourdomain.com` on VPS), sign in as your superadmin account, and open **Username → AI & Feed Integrations** (or navigate directly to `/#integrations`):

### 1. AI Providers (Antigravity CLI & Codex CLI)
- **OpenAI Codex CLI (ChatGPT Plus/Pro)**: Click **Connect** → open the OpenAI Device Login link → enter the one-time code displayed in the UI. Approval is detected automatically and your account's available models refresh immediately.
- **Google Gemini (Antigravity CLI)**: Click **Connect** → open the Google OAuth link → sign in and paste the authorization code back into the UI → click **Submit**. Credentials persist inside the container's unlocked GNOME Keyring (`./data/ai-auth/`).
- *(Optional CLI fallback on VPS: `./ai-gateway/scripts/auth-cli.sh agy` or `./ai-gateway/scripts/auth-cli.sh codex`.)*

### 2. Market Data Feeds (Encrypted & Hot-Reloadable)
- **Binance (Crypto)**: Streams **24/7 with zero API keys**.
- **Alpaca Markets (US Equities & News)** & **OANDA v20 (XAUUSD, NDQ & FX)**: Enter read-only / paper / practice credentials directly in **Integrations**, click **Test**, then **Save & Hot-Reload**. Keys are encrypted at rest with AES-256-GCM (`MARKETS_ENCRYPTION_KEY`) and live WebSocket/REST streams reconnect immediately without restarting containers. *(Keys provided via `.env` or `secrets.enc.env` also work automatically as a fallback.)*

---

## Security Architecture

- **Least-Privilege Secret Isolation**:
  - `auth-service` solely owns the auth database (`AUTH_DB_NAME`, default `momology_auth`) and `AUTH_ENCRYPTION_KEY`.
  - `markets-backend-go` has zero auth DB credentials or TOTP keys; it owns a separate `MARKETS_ENCRYPTION_KEY` for encrypted market API keys and delegates session validation over HTTP to `auth-service`.
  - `ai-gateway` runs as non-root UID `1000` with `cap_drop: ALL`, `no-new-privileges`, scrubbed subprocess environments, and strict deny-all tool policies (`toolPermission: "strict"` for `agy`, `--sandbox read-only --ephemeral` for `codex`).
- **Network Segmentation**: Dedicated Docker bridge networks (`internal`, `auth_net`, `markets_net`, `ai_net`, `edge_net`).
- **Cloudflare Origin TLS & Optional Basic Auth**: Drop-in templates live in [caddy/tls.d/cloudflare_origin.caddy.example](./caddy/tls.d/cloudflare_origin.caddy.example) and [caddy/auth.d/basic_auth.caddy.example](./caddy/auth.d/basic_auth.caddy.example).

---

## Local Development

### Node / Frontends & AI Gateway (`fnm` + `pnpm`)
```bash
fnm use
pnpm install
pnpm run dev:home      # Homepage Hub
pnpm run dev:markets   # Market Telemetry frontend
pnpm run dev:coffee    # Coffee Telemetry frontend
pnpm run dev:ai        # AI Utility Gateway
pnpm run build:all     # Type-check & build all JS/TS packages
pnpm run test:ai       # Run AI Gateway unit tests
```

### Python CV Worker (`conda`)
```bash
cd coffee-telemetry-platform/cv-worker-py
conda env create -f environment.yml
conda activate coffee-cv
pytest -v
```

---

## Adding a New Module

1. Create `<new-module>/` with its own `compose.yaml` (including `../compose.infra.yaml` if it uses shared PostgreSQL or networks).
2. Add `- ./<new-module>/compose.yaml` under `include:` in root [docker-compose.yml](./docker-compose.yml).
3. Register its routes or subdomain in [caddy/Caddyfile](./caddy/Caddyfile) and (if it has a web UI) add the package to [pnpm-workspace.yaml](./pnpm-workspace.yaml) and [caddy/Dockerfile](./caddy/Dockerfile).
4. Grant per-module RBAC permissions directly in **Identity Portal → Users & RBAC** (`auth-service` accepts any lowercase module slug automatically).

---

## License

Licensed under the [MIT License](./LICENSE).
