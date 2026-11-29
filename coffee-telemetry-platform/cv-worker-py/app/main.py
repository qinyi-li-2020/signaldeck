from __future__ import annotations

import logging
import os

import cv2
from fastapi import FastAPI, HTTPException

from app.pipeline import analyze_video
from app.schemas import AnalyzeRequest, AnalyzeResponse, HealthResponse

log_level = os.getenv("CV_LOG_LEVEL", "INFO").upper()
logging.basicConfig(
    level=getattr(logging, log_level, logging.INFO),
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("cv-worker")

VIDEO_STORAGE_DIR = os.path.abspath(os.getenv("VIDEO_STORAGE_DIR", "/data/videos"))

app = FastAPI(
    title="Coffee Telemetry CV Worker",
    version="1.0.0",
    docs_url="/docs",
)


@app.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(status="ok", opencv_version=cv2.__version__)


@app.post("/internal/analyze", response_model=AnalyzeResponse)
def internal_analyze(req: AnalyzeRequest) -> AnalyzeResponse:
    resolved_path = os.path.abspath(req.video_path)
    # Enforce directory containment when VIDEO_STORAGE_DIR exists in container deployment.
    if os.path.isdir(VIDEO_STORAGE_DIR):
        common = os.path.commonpath([VIDEO_STORAGE_DIR, resolved_path])
        if common != VIDEO_STORAGE_DIR:
            raise HTTPException(status_code=400, detail="video_path must reside inside VIDEO_STORAGE_DIR")

    try:
        return analyze_video(
            session_id=req.session_id,
            video_path=resolved_path,
            sample_interval_ms=req.sample_interval_ms,
            roi_corners=req.roi_corners,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("unexpected error during video analysis", extra={"session_id": req.session_id})
        raise HTTPException(status_code=500, detail=f"cv analysis failed: {exc}") from exc
