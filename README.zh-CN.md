# SignalDeck

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

[English](./README.md) | **简体中文**

**SignalDeck** 是一个模块化、安全加固的自托管个人遥测与 AI 工具平台，基于 **Docker Compose**、**Caddy 2** 与 **PostgreSQL 16** 构建，可在单台 Linux VPS 或本地一键部署。

---

## 核心模块一览

| 模块 | 技术栈 | 核心功能 |
| --- | --- | --- |
| **首页门户** (`homepage/`) | React · Vite · Tailwind | 统一遥测总览、模块实时快照、身份认证/RBAC/集成管理面板与 AI 实验台 |
| **认证中心** (`auth-service/`) | Go（distroless，UID `65532`） | 独立跨子域名 SSO、Argon2id + TOTP 双因素认证与恢复备用码、一次性邀请链接、安全审计日志与通用模块 RBAC |
| **多资产行情终端** (`market-telemetry-platform/`) | Go（distroless）· React | 多资产实时 WebSocket K 线（Binance 加密货币 24/7 免密钥、Alpaca 美股与新闻、OANDA v20 黄金/指数/外汇）、7 日走势微图、历史相似形态量化匹配、自选组合风险雷达与 AI 分析抽屉 |
| **咖啡萃取实验室** (`coffee-telemetry-platform/`) | Go · Python OpenCV · React | 意式浓缩萃取视频上传、自动方向矫正与 7 段数码管电子秤 OCR、流速/粉液重曲线分析与咖啡豆/豆袋库存管理 |
| **AI 工具网关** (`ai-gateway/`) | Node 22 · TypeScript | 面向 **Antigravity CLI (`agy`)** 与 **Codex CLI (`codex`)** 的沙箱化非 Agent 网关，支持按用户 RBAC 授权、加权每日配额、SSE 流式输出、会话历史持久化与浏览器端 OAuth 一键配置 |

---

## 系统架构

```mermaid
flowchart LR
  Browser["浏览器 (HTTPS / WSS)"] --> Caddy["Caddy 2 反向代理"]

  subgraph edge_net["edge_net / internal"]
    Caddy --> Home["静态前端 SPA（首页 / 行情 / 咖啡）"]
    Caddy --> Auth["auth-service (:8082)\nDistroless UID 65532"]
    Caddy --> Markets["markets-backend-go (:8081)\nDistroless UID 65532"]
    Caddy --> Coffee["coffee-backend-go (:8080)"]
    Caddy --> AI["ai-gateway (:8085)\nNode UID 1000 · agy + codex"]
  end

  Coffee --> CV["coffee-cv-worker (:8000)\nPython OpenCV"]
  Markets -. "HTTP 会话校验" .-> Auth
  AI -. "HTTP 会话校验" .-> Auth

  Auth -->|"auth_net"| PG[("PostgreSQL 16\n独立数据库与最小权限角色")]
  Markets -->|"markets_net"| PG
  Coffee -->|"internal"| PG
  AI -->|"ai_net"| PG
```

---

## 环境依赖

- **Docker Engine** 与 **Docker Compose v2** (`docker compose`)
- **`openssl`**（用于 `./scripts/setup.sh` 自动生成高强度随机密钥）
- *（可选，推荐用于生产 VPS）* **`sops`** 与 **`age`**，用于加密密钥库及纯内存 `tmpfs` 挂载

---

## 快速开始（一键引导脚本）

```bash
git clone https://github.com/qinyi-li-2020/signaldeck.git
cd signaldeck
chmod +x scripts/setup.sh infra/secrets/up.sh ai-gateway/scripts/auth-cli.sh
./scripts/setup.sh
```

`./scripts/setup.sh` 会自动生成强随机凭据（`POSTGRES_PASSWORD`、各模块独立数据库密码、`AUTH_ADMIN_PASSWORD`、`AUTH_ENCRYPTION_KEY` 以及独立的 `MARKETS_ENCRYPTION_KEY`），并提供两种密钥管理模式：

1. **轻量 `.env` 模式** *（无需安装额外工具，适合本地开发或快速试用）*：
   - 自动生成受限权限的 `chmod 600 .env`（已加入 `.gitignore`）。
   - 启动服务：
     ```bash
     docker compose up -d --build
     ```
2. **加固 SOPS + age 模式** *（推荐用于公网 VPS 生产环境）*：
   - 自动生成 `age` 密钥对、`.sops.yaml` 和加密文件 `secrets.enc.env`（均已加入 `.gitignore`），并立即删除明文临时文件。
   - 启动服务：
     ```bash
     sudo ./infra/secrets/up.sh --build
     ```
   - `up.sh` 会将 `secrets.enc.env` 仅解密至 **1 MiB 纯内存 `tmpfs`**（默认 `/run/momology-secrets`，可通过 `SECRETS_DIR` 自定义），并按容器 UID 隔离为只读 `/run/secrets/*` 挂载。
   - *（可选）* 可参考 [infra/secrets/momology.service.example](./infra/secrets/momology.service.example) 配置 systemd 开机自动解密启动。

> **生产安全保护**：当 `APP_ENV=production` 或 `AUTH_COOKIE_SECURE=true` 时，如果仍检测到占位符密码或默认开发加密密钥，后端服务将主动拒绝启动。

### 本地访问端口与生产子域名对照

| 模块 | 本地默认地址 | 生产子域名示例 |
| --- | --- | --- |
| **首页门户与管理中心** | `http://localhost:8090` | `https://yourdomain.com` |
| **多资产行情终端** | `http://localhost:8089` | `https://markets.yourdomain.com` |
| **咖啡萃取实验室** | `http://localhost:8088` | `https://coffee.yourdomain.com` |

---

## 零 SSH 网页端集成配置（AI 订阅与行情密钥）

服务启动后，访问首页（本地 `http://localhost:8090` 或生产域名），使用超级管理员账号登录，点击右上角 **用户名 → AI 与行情密钥配置**（或直接访问 `/#integrations`）：

### 1. AI 服务认证（Antigravity CLI 与 Codex CLI）
- **OpenAI Codex CLI（ChatGPT Plus/Pro）**：点击 **连接账号** → 打开 OpenAI 设备授权页 → 输入界面显示的一次性设备码。网页端审批完成后系统会自动检测并刷新可用模型列表。
- **Google Gemini（Antigravity CLI）**：点击 **连接账号** → 打开 Google OAuth 授权链接 → 登录并将返回的授权码粘贴回网页输入框 → 点击 **提交**。凭据将安全持久化在容器内已解锁的 GNOME Keyring（`./data/ai-auth/`）中。
- *（亦支持 VPS 命令行备用方式：`./ai-gateway/scripts/auth-cli.sh agy` 或 `./ai-gateway/scripts/auth-cli.sh codex`。）*

### 2. 行情数据源 API 密钥（AES-256 加密 · 零重启热重载）
- **Binance（加密货币）**：**24/7 免 API 密钥**开箱即用。
- **Alpaca Markets（美股与新闻）** 与 **OANDA v20（黄金 XAUUSD、纳指 NDQ、外汇）**：直接在 **外部集成** 面板填写只读 / Paper / Practice 凭据，点击 **测试连接**，再点击 **保存并热重载**。密钥通过独立的 `MARKETS_ENCRYPTION_KEY` 以 AES-256-GCM 加密存储，保存后实时行情与新闻流立即生效，无需重启容器。*（通过 `.env` 或 `secrets.enc.env` 配置的密钥同样会自动作为回退生效。）*

---

## 安全架构设计

- **最小权限密钥隔离**：
  - `auth-service` 独占认证数据库（`AUTH_DB_NAME`，默认 `momology_auth`）写权限与 `AUTH_ENCRYPTION_KEY`。
  - `markets-backend-go` 不持有认证库凭据或 TOTP 密钥，仅使用独立的 `MARKETS_ENCRYPTION_KEY` 加密行情接口密钥，并通过内网 HTTP 委托 `auth-service` 校验会话。
  - `ai-gateway` 以非 root UID `1000` 运行，启用 `cap_drop: ALL`、`no-new-privileges`、子进程环境变量清洗及全拒绝工具策略（`agy` 强制 `toolPermission: "strict"`，`codex` 强制 `--sandbox read-only --ephemeral`）。
- **网络分段隔离**：使用独立的 Docker 桥接网络（`internal`、`auth_net`、`markets_net`、`ai_net`、`edge_net`）。
- **Cloudflare 源站证书与可选 Basic Auth**：配置模板位于 [caddy/tls.d/cloudflare_origin.caddy.example](./caddy/tls.d/cloudflare_origin.caddy.example) 和 [caddy/auth.d/basic_auth.caddy.example](./caddy/auth.d/basic_auth.caddy.example)。

---

## 本地开发

### Node / 前端与 AI 网关（`fnm` + `pnpm`）
```bash
fnm use
pnpm install
pnpm run dev:home      # 启动首页门户开发服务
pnpm run dev:markets   # 启动行情终端开发服务
pnpm run dev:coffee    # 启动咖啡实验室开发服务
pnpm run dev:ai        # 启动 AI 网关开发服务
pnpm run build:all     # 全量类型检查并构建所有 JS/TS 项目
pnpm run test:ai       # 运行 AI 网关单元测试
```

### Python 计算机视觉服务（`conda`）
```bash
cd coffee-telemetry-platform/cv-worker-py
conda env create -f environment.yml
conda activate coffee-cv
pytest -v
```

---

## 扩展新模块

1. 新建 `<new-module>/` 目录及其 `compose.yaml`（如需共享 PostgreSQL 或内部网络，通过 `include: [../compose.infra.yaml]` 引入）。
2. 在根目录 [docker-compose.yml](./docker-compose.yml) 的 `include:` 中注册 `./<new-module>/compose.yaml`。
3. 在 [caddy/Caddyfile](./caddy/Caddyfile) 中添加路由或子域名；如有前端页面，同时加入 [pnpm-workspace.yaml](./pnpm-workspace.yaml) 与 [caddy/Dockerfile](./caddy/Dockerfile)。
4. 直接在 **身份中心 → 用户与权限** 中为新模块分配权限（`auth-service` 原生支持任意小写模块命名空间）。

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
