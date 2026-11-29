# 咖啡冲煮遥测与曲线归档平台 — 架构与技术设计文档 (v1.0)

> **文档用途**：本规范用于指导全栈工程初始化与代码落地（交付 Antigravity 执行）。  
> **系统定位**：个人可扩展全栈 Web 平台的第一个核心业务模块（泰摩黑镜 Basic 2 咖啡秤视频解析、重量/流速双曲线生成与时间戳历史归档），底层架构需兼容未来高并发、低延迟业务模块的横向扩展。

---

## 1. 系统目标与核心原则

1. **业务闭环**：本地录制无蓝牙咖啡秤（泰摩黑镜 Basic 2）冲煮视频 -> 附带录制时间戳上传至云端 -> 云端异步抽帧与 7 段数码管视觉识别 -> 生成“重量/时间”与“流速/时间”双曲线并持久化 -> Web 端按时间戳翻阅、多曲线叠加对比及按需回放原视频。
2. **职责解耦**：
   - **Go** 作为核心后端，独占 PostgreSQL 读写权限，负责 Web API、高并发请求承接、文件落盘与异步任务调度。
   - **Python** 作为无状态内部视觉微服务，仅负责 OpenCV/FFmpeg 图像处理与数据清洗，通过内网 HTTP 返回结构化 JSON。
3. **可扩展性**：单机全栈 VPS（Docker Compose）起步，异步队列通过接口抽象，后期可无缝替换为 Redis / Kafka / RocketMQ；数据库采用版本化迁移与 `JSONB` 扩展字段。

---

## 2. 技术栈选型清单

| 层级 | 选型 | 职责与说明 |
| :--- | :--- | :--- |
| **反向代理与网关** | **Caddy 2** | 唯一公网入口（80/443），自动申请/续期 HTTPS，托管前端静态产物，反代 `/api/*` 至 Go，处理大视频上传缓冲。 |
| **前端应用** | **React 18 + TypeScript + Vite** | 单页应用（SPA），Tailwind CSS 布局，**Apache ECharts** 渲染双 Y 轴动态曲线与多场次曲线叠加对比。 |
| **核心后端** | **Go 1.23+ (Chi 或 Gin)** | 核心 Web API、视频流式接收与 `Range` 回放、状态机流转、内置轻量异步 Worker 池。 |
| **视觉计算服务** | **Python 3.11+ (FastAPI + OpenCV + NumPy + FFmpeg)** | 独立内网容器，执行视频抽帧、透视矫正、7 段数码管识别、中值滤波与汇总指标计算。 |
| **关系型数据库** | **PostgreSQL 16** | 持久化冲煮会话元数据、时间戳与时序采样点位。 |
| **数据访问与迁移** | **`pgx/v5` + `sqlc` + `golang-migrate`** | 编译期强类型 SQL 生成（零反射损耗）+ 严格版本化 Schema 迁移。 |
| **媒体文件存储** | **VPS 本地磁盘卷 (`/data/videos`)** | 原始 `.mp4` 存宿主机挂载卷，PostgreSQL 仅存相对路径，避免数据库膨胀。 |
| **容器编排** | **Docker + Docker Compose** | 统一编排 `caddy`、`backend-go`、`cv-worker-py`、`postgres` 四个容器及内部桥接网络。 |

---

## 3. 系统架构与数据流

```text
[Client / Browser]
        │  HTTPS (443)
        ▼
┌──────────────────────────────────────────────────────────┐
│  Caddy (Reverse Proxy + Static Hosting)                  │
│   ├── /            ──> React SPA (Static Files)          │
│   └── /api/v1/*    ──> Go Core Backend (:8080)           │
└─────────────────────────────┬────────────────────────────┘
                              │
                              ▼
┌──────────────────────────────────────────────────────────┐
│  Go Core Backend (:8080)                                 │
│   ├── REST API (Upload / List / Curve / Video Stream)    │
│   ├── Bounded Channel + Worker Pool (Job Queue Interface)│
│   └── Data Access Layer (pgx/v5 + sqlc)                  │
└──────┬──────────────────────┬─────────────────────┬──────┘
       │                      │                     │
       │ Local Volume         │ Internal HTTP       │ TCP (:5432)
       │ /data/videos/*.mp4   │ POST /internal/     │
       ▼                      │      analyze        ▼
┌──────────────┐      ┌───────▼───────────┐  ┌─────────────┐
│  VPS Disk    │<─────│ Python CV Service │  │ PostgreSQL  │
│ (Read/Write) │ Read │ (FastAPI+OpenCV)  │  │     16      │
└──────────────┘      └───────────────────┘  └─────────────┘
```

### 核心异步任务流转

1. **上传与入队**：前端 `POST /api/v1/brews`（`multipart/form-data`）提交视频文件与 `recorded_at`（ISO-8601 带时区时间戳）及可选元数据。Go 流式落盘至 `/data/videos/<session_id>.mp4`，向 `brew_sessions` 写入 `status = 'queued'`，立即返回 `202 Accepted`。
2. **后台调度与崩溃恢复**：Go 后台固定数量 Worker（默认 1~2 个，防止单机 CPU 打满）从内存有界 Channel 消费 `session_id`。**服务启动时**，自动扫描数据库中 `status IN ('queued', 'processing')` 的记录并重新入队，防止容器重启丢任务。
3. **视觉解析**：Worker 将状态更新为 `processing`，携带 `session_id`、`video_path`（以及可选的屏幕四角标定坐标 `roi_corners`）调用 Python 内网接口 `POST http://cv-worker:8000/internal/analyze`。
4. **结果落盘**：Python 返回清洗后的时间序列点位数组与汇总指标；Go 在**单个数据库事务**内使用 `CopyFrom` 批量写入 `brew_curve_points`，更新 `brew_sessions.summary` 并将 `status` 置为 `completed`（失败则记入 `error_message` 并置为 `failed`）。
5. **按需回放**：日常翻阅曲线仅查 PostgreSQL；用户点击“查看原视频”时，Go 通过 `http.ServeContent` 按 `video_path` 流式输出，原生支持 HTTP `Range` 进度条拖动。

---

## 4. 推荐 Monorepo 目录结构

```text
coffee-telemetry-platform/
├── docker-compose.yml
├── .env.example
├── caddy/
│   └── Caddyfile
├── backend-go/
│   ├── Dockerfile
│   ├── go.mod
│   ├── sqlc.yaml
│   ├── migrations/
│   │   ├── 000001_init_brew_tables.up.sql
│   │   └── 000001_init_brew_tables.down.sql
│   ├── internal/
│   │   ├── config/          # 环境变量加载
│   │   ├── db/              # sqlc 生成代码 + queries/*.sql
│   │   ├── queue/           # Queue 接口定义 + 内存 Channel Worker 实现
│   │   ├── cvclient/        # 调用 Python CV 服务的 HTTP Client
│   │   ├── handler/         # HTTP 路由与处理器 (upload, list, detail, video stream)
│   │   └── service/         # 业务逻辑编排
│   └── cmd/server/main.go
├── cv-worker-py/
│   ├── Dockerfile
│   ├── requirements.txt
│   └── app/
│       ├── main.py          # FastAPI 入口 (/internal/analyze, /health)
│       ├── pipeline.py      # 抽帧、透视矫正、ROI 切分、滤波
│       ├── seven_seg.py     # 7 段数码管识别算法
│       └── schemas.py       # Pydantic 请求/响应模型
└── frontend-react/
    ├── Dockerfile           # 多阶段构建，产出静态文件供 Caddy 托管
    ├── package.json
    └── src/
        ├── api/             # REST API 客户端
        ├── components/      # ECharts 双轴曲线组件、上传弹窗、视频播放器
        └── pages/           # 冲煮列表与详情页、多曲线对比页
```

---

## 5. 数据库 Schema 设计（PostgreSQL）

迁移文件 `000001_init_brew_tables.up.sql`：

```sql
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE brew_sessions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title           TEXT NOT NULL,
    recorded_at     TIMESTAMPTZ NOT NULL,               -- 本地录制开始时间戳（含时区）
    video_path      TEXT NOT NULL,                      -- 相对路径，如 videos/<uuid>.mp4
    status          TEXT NOT NULL DEFAULT 'queued',     -- queued | processing | completed | failed
    error_message   TEXT,
    summary         JSONB NOT NULL DEFAULT '{}'::jsonb, -- total_duration_ms, total_weight_g, max_flow_gps, avg_flow_gps, bean, grind 等
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_brew_status CHECK (status IN ('queued', 'processing', 'completed', 'failed'))
);

CREATE INDEX idx_brew_sessions_recorded_at ON brew_sessions (recorded_at DESC);
CREATE INDEX idx_brew_sessions_status ON brew_sessions (status) WHERE status IN ('queued', 'processing');

CREATE TABLE brew_curve_points (
    id              BIGSERIAL PRIMARY KEY,
    session_id      UUID NOT NULL REFERENCES brew_sessions(id) ON DELETE CASCADE,
    elapsed_ms      INTEGER NOT NULL,                   -- 相对冲煮起点的毫秒数（用于多曲线时间轴对齐）
    weight_g        NUMERIC(7, 1) NOT NULL,             -- 实时重量 (g)
    flow_rate_gps   NUMERIC(6, 2) NOT NULL,             -- 实时流速 (g/s)
    CONSTRAINT uq_session_elapsed UNIQUE (session_id, elapsed_ms)
);

CREATE INDEX idx_brew_curve_points_session_elapsed ON brew_curve_points (session_id, elapsed_ms ASC);
```

---

## 6. 接口契约 (API Contracts)

### 6.1 对外 REST API（Go Core Backend）

所有业务路由统一挂载在 `/api/v1` 下，便于未来扩展其他模块（如 `/api/v1/beans` 等）。

| Method | Path | 说明 |
| :--- | :--- | :--- |
| `POST` | `/api/v1/brews` | `multipart/form-data` 上传视频 (`file`)、`recorded_at`、`title`（可选）、`metadata`（JSON 字符串，可选）。返回 `202 Accepted` 及 `{ "id", "status": "queued" }`。 |
| `GET` | `/api/v1/brews` | 分页获取历史冲煮列表（按 `recorded_at DESC` 排序），支持 `?limit=20&offset=0`。仅返回主表与 `summary`，不返回明细点位。 |
| `GET` | `/api/v1/brews/{id}` | 获取单次冲煮详情，包含 `session` 元数据与完整 `points` 数组（按 `elapsed_ms ASC` 排序）。 |
| `GET` | `/api/v1/brews/{id}/video` | 按需流式返回原始视频（支持 HTTP `Range` 请求头）。 |
| `DELETE` | `/api/v1/brews/{id}` | 删除冲煮记录（级联删除点位）并同步清理磁盘上的对应视频文件。 |
| `GET` | `/api/v1/health` | 健康检查（校验 Postgres 与 CV 服务连通性）。 |

### 6.2 内部微服务契约（Go -> Python CV Service）

- **Endpoint**: `POST http://cv-worker:8000/internal/analyze`
- **Request Body**:

```json
{
  "session_id": "550e8400-e29b-41d4-a716-446655440000",
  "video_path": "/data/videos/550e8400-e29b-41d4-a716-446655440000.mp4",
  "sample_interval_ms": 200,
  "roi_corners": null
}
```

- **Response Body (200 OK)**:

```json
{
  "session_id": "550e8400-e29b-41d4-a716-446655440000",
  "summary": {
    "total_duration_ms": 145000,
    "total_weight_g": 240.5,
    "max_flow_gps": 8.4,
    "avg_flow_gps": 1.66
  },
  "points": [
    { "elapsed_ms": 0, "weight_g": 0.0, "flow_rate_gps": 0.0 },
    { "elapsed_ms": 200, "weight_g": 1.2, "flow_rate_gps": 6.0 }
  ]
}
```

---

## 7. 视觉处理管线规范（Python CV Service）

针对**泰摩黑镜 Basic 2**（黑底高亮 LED 7 段数码管，固定 1 位小数）的提取逻辑：

1. **抽帧策略**：按固定时间间隔（默认 `200ms`，即 5 FPS）读取视频帧并记录精确 `pts_time`，避免全帧率处理浪费算力。
2. **屏幕矫正与切分**：支持传入或自动检测屏幕四角做透视变换（`cv2.getPerspectiveTransform`），将倾斜画面拉正后按固定相对坐标裁切出**流速区域**与**重量区域**。
3. **二值化与 7 段码识别**：提取 HSV 空间高亮度（Value 通道）区域过滤黑底反光；采用传统 7 段码笔画亮度检测（或模板匹配）识别 `0-9` 及负号，**严禁引入重型深度学习 OCR 模型**。
4. **滤波与清洗**：
   - 固定小数位处理（识别为整数后除以 `10.0`），避免小数点漏检导致 10 倍数值跳变。
   - 对原始序列应用窗口为 3 的中值滤波（Median Filter）消除数码管刷新瞬间的重影毛刺。
   - 自动截断注水开始前长时间的 `0.0g` 静音段，以首次重量变化作为 `elapsed_ms = 0` 的起点。

---

## 8. 基础设施与部署配置要点

1. **Caddy 配置**：
   - 显式放宽上传体积限制（如支持单文件最大 `500MB`）及代理读取超时，防止高清视频上传中断。
   - 仅暴露 `80` / `443` 端口到公网；`postgres` (`5432`)、`backend-go` (`8080`)、`cv-worker-py` (`8000`) 均仅在 Docker 内部网络通信，不映射到宿主机公网接口。
2. **共享卷挂载**：
   - `backend-go` 以读写模式挂载 `./data/videos:/data/videos`。
   - `cv-worker-py` 以只读模式挂载 `./data/videos:/data/videos:ro`，遵循最小权限原则。
3. **队列扩展接口（Go）**：
   - 在 `internal/queue` 中定义 `JobQueue` 接口（`Enqueue(ctx, sessionID)` / `Start(ctx)`），当前用内存 Channel 实现；未来引入 Redis / Kafka 时仅替换实现类，不改动 Handler 与 Service 层。

---

## 9. 分阶段落地计划（供 Antigravity 按序执行）

- **Phase 1：基础底座与数据库**
  - 初始化 Monorepo 目录、`docker-compose.yml`、`Caddyfile` 与 PostgreSQL 迁移脚本。
  - 配置 `sqlc.yaml` 并生成 Go 数据访问层代码。
- **Phase 2：Go 核心后端与任务队列**
  - 实现视频流式上传落盘、PostgreSQL 状态写入、内存 Channel Worker 池（含重启恢复逻辑）、历史查询 API 及视频 `Range` 流式回放接口。
- **Phase 3：Python CV 视觉服务**
  - 搭建 FastAPI 服务与 `/internal/analyze` 接口；先实现可跑通的 Mock/基础抽帧框架与 7 段数码管识别管线，并提供本地单测脚本方便用真实录屏视频调优阈值与 ROI 坐标。
- **Phase 4：React 前端交互界面**
  - 搭建上传表单（自动读取或手动选择录制时间戳）、历史冲煮侧边栏列表、ECharts 重量/流速双 Y 轴图表、多场次曲线叠加对比功能及按需原视频播放器。