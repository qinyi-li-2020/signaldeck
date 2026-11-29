# Coffee Telemetry Platform (Module 1)

Timemore Black Mirror Basic 2 video telemetry & curve archiving module for `personal-server`.

- **Orchestration & Gateway**: Managed from the parent [personal-server/docker-compose.yml](../docker-compose.yml) and [personal-server/caddy/Caddyfile](../caddy/Caddyfile) via [compose.yaml](./compose.yaml).
- **Frontend (`frontend-react/`)**: Managed by the root `pnpm` workspace (`pnpm run dev:coffee`, `pnpm run build:coffee` from `personal-server/`).
- **Python CV Worker (`cv-worker-py/`)**: Uses dedicated Conda environment `coffee-cv` ([environment.yml](./cv-worker-py/environment.yml)).
- **Go Core Backend (`backend-go/`)**: Go 1.23 + Chi + `pgx/v5` + `sqlc` + embedded `golang-migrate`.

### Local CV Tuning & Testing
```bash
cd cv-worker-py
conda activate coffee-cv
pytest -v
python scripts/tune_cv.py --video path/to/brew.mp4 --save-debug-dir ./debug_frames
```

### Regenerating `sqlc` Queries
```bash
cd backend-go
sqlc generate
```
