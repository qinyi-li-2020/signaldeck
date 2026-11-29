from __future__ import annotations

from typing import List, Optional, Tuple
from pydantic import BaseModel, Field, field_validator


class AnalyzeRequest(BaseModel):
    session_id: str = Field(..., min_length=1)
    video_path: str = Field(..., min_length=1)
    sample_interval_ms: int = Field(default=200, ge=50, le=5000)
    roi_corners: Optional[List[Tuple[float, float]]] = Field(
        default=None,
        description="Optional 4 [x, y] corners (either normalized 0..1 or pixel coordinates) of the LED screen.",
    )

    @field_validator("roi_corners")
    @classmethod
    def validate_corners(cls, value: Optional[List[Tuple[float, float]]]) -> Optional[List[Tuple[float, float]]]:
        if value is not None and len(value) != 4:
            raise ValueError("roi_corners must contain exactly 4 [x, y] points")
        return value


class CurvePoint(BaseModel):
    elapsed_ms: int = Field(..., ge=0)
    weight_g: float
    flow_rate_gps: float


class ExtractionPhases(BaseModel):
    ramp_end_ms: int = Field(..., ge=0)
    peak_ms: int = Field(..., ge=0)
    tail_start_ms: int = Field(..., ge=0)


class BrewSummary(BaseModel):
    total_duration_ms: int = Field(..., ge=0)
    total_weight_g: float
    max_flow_gps: float
    avg_flow_gps: float
    brew_start_offset_ms: int = Field(default=0, ge=0)
    # Deterministic SG-smoothed espresso extraction KPIs
    peak_flow_gps: float = 0.0
    time_to_peak_s: float = 0.0
    active_duration_ms: int = Field(default=0, ge=0)
    mean_flow_gps: float = 0.0
    late_to_mid_flow_ratio: Optional[float] = None
    phases: Optional[ExtractionPhases] = None


class AnalyzeResponse(BaseModel):
    session_id: str
    summary: BrewSummary
    points: List[CurvePoint]


class HealthResponse(BaseModel):
    status: str
    opencv_version: str
