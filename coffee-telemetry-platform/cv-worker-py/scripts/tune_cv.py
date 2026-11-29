#!/usr/bin/env python3
"""
Local tuning CLI for testing & calibrating Timemore Black Mirror Basic 2 videos.

Examples:
  python scripts/tune_cv.py --video sample.mp4 --save-debug-dir ./debug_frames
  python scripts/tune_cv.py --video sample.mp4 --roi-corners "[[0.1,0.3],[0.9,0.28],[0.92,0.55],[0.08,0.56]]" --v-thresh 175
"""

from __future__ import annotations

import argparse
import json
import os
import sys

# Ensure parent directory is on sys.path when executed directly
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.pipeline import PipelineConfig, analyze_video
from app.seven_seg import SevenSegConfig


def parse_box(text: str) -> tuple[float, float, float, float]:
    parts = [float(p.strip()) for p in text.split(",")]
    if len(parts) != 4:
        raise argparse.ArgumentTypeError("ROI box must have 4 comma-separated floats: x1,y1,x2,y2")
    return (parts[0], parts[1], parts[2], parts[3])


def main() -> None:
    parser = argparse.ArgumentParser(description="Tune 7-segment CV thresholds and ROI boxes on a brew video.")
    parser.add_argument("--video", required=True, help="Path to local brew video (.mp4 / .mov)")
    parser.add_argument("--sample-interval-ms", type=int, default=200, help="Frame sampling interval in ms (default: 200)")
    parser.add_argument("--roi-corners", type=str, default=None, help='Optional JSON 4-point array, e.g. "[[0.1,0.3],[0.9,0.3],[0.9,0.6],[0.1,0.6]]"')
    parser.add_argument("--flow-roi", type=parse_box, default=(0.62, 0.30, 0.86, 0.63), help="Relative flow ROI x1,y1,x2,y2")
    parser.add_argument("--weight-roi", type=parse_box, default=(0.52, 0.58, 0.86, 0.94), help="Relative weight ROI x1,y1,x2,y2")
    parser.add_argument("--v-thresh", type=int, default=165, help="HSV Value threshold (default: 165)")
    parser.add_argument("--max-saturation", type=int, default=185, help="HSV max Saturation for white LEDs (default: 185)")
    parser.add_argument("--seg-fill-thresh", type=float, default=0.28, help="Segment fill ratio threshold (default: 0.28)")
    parser.add_argument("--save-debug-dir", type=str, default=None, help="Directory to write annotated rectified debug frames")
    parser.add_argument("--output-json", type=str, default=None, help="Optional path to save full JSON output")
    args = parser.parse_args()

    corners = json.loads(args.roi_corners) if args.roi_corners else None
    cfg = PipelineConfig(
        flow_roi=args.flow_roi,
        weight_roi=args.weight_roi,
        seven_seg=SevenSegConfig(
            v_thresh=args.v_thresh,
            max_saturation=args.max_saturation,
            seg_fill_thresh=args.seg_fill_thresh,
        ),
    )

    result = analyze_video(
        session_id="local-tuning",
        video_path=args.video,
        sample_interval_ms=args.sample_interval_ms,
        roi_corners=corners,
        pipeline_cfg=cfg,
        debug_dir=args.save_debug_dir,
    )

    payload = result.model_dump()
    if args.output_json:
        with open(args.output_json, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2)
        print(f"Saved full output to {args.output_json}")

    print("=== Summary ===")
    print(json.dumps(payload["summary"], indent=2))
    print(f"=== Points ({len(payload['points'])} total, showing first 10) ===")
    for pt in payload["points"][:10]:
        print(f"  {pt['elapsed_ms']:6d} ms | weight={pt['weight_g']:6.1f} g | flow={pt['flow_rate_gps']:5.2f} g/s")


if __name__ == "__main__":
    main()
