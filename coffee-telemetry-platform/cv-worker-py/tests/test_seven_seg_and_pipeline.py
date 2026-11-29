from __future__ import annotations

import os
from pathlib import Path

import cv2
import numpy as np
from fastapi.testclient import TestClient

from app.main import app
from app.pipeline import (
    RECTIFIED_HEIGHT,
    RECTIFIED_WIDTH,
    analyze_video,
    compute_espresso_kpis,
    detect_flow_weight_stack,
    detect_frames_orientation,
    detect_video_orientation,
    median_filter_3,
    rotate_frame,
)
from app.schemas import CurvePoint
from app.seven_seg import SEGMENT_PATTERNS, recognize_seven_seg_number

# Map digit -> canonical 7-segment bit tuple for synthetic rendering
DIGIT_TO_SEG = {
    0: (1, 1, 1, 1, 1, 1, 0),
    1: (0, 1, 1, 0, 0, 0, 0),
    2: (1, 1, 0, 1, 1, 0, 1),
    3: (1, 1, 1, 1, 0, 0, 1),
    4: (0, 1, 1, 0, 0, 1, 1),
    5: (1, 0, 1, 1, 0, 1, 1),
    6: (1, 0, 1, 1, 1, 1, 1),
    7: (1, 1, 1, 0, 0, 0, 0),
    8: (1, 1, 1, 1, 1, 1, 1),
    9: (1, 1, 1, 1, 0, 1, 1),
}


def draw_seven_seg_digit(canvas: np.ndarray, x: int, y: int, w: int, h: int, digit: int, color=(248, 248, 248)) -> None:
    segs = DIGIT_TO_SEG[digit]
    t = max(3, int(min(w, h) * 0.16))
    mid = y + h // 2
    # a, b, c, d, e, f, g
    coords = [
        ((x + t, y), (x + w - t, y + t)),                      # a
        ((x + w - t, y + t), (x + w, mid - t // 2)),           # b
        ((x + w - t, mid + t // 2), (x + w, y + h - t)),       # c
        ((x + t, y + h - t), (x + w - t, y + h)),              # d
        ((x, mid + t // 2), (x + t, y + h - t)),               # e
        ((x, y + t), (x + t, mid - t // 2)),                   # f
        ((x + t, mid - t // 2), (x + w - t, mid + t // 2)),    # g
    ]
    for on, (p1, p2) in zip(segs, coords):
        if on:
            cv2.rectangle(canvas, p1, p2, color, -1)


def render_seven_seg_number(text: str, width: int = 220, height: int = 120) -> np.ndarray:
    img = np.full((height, width, 3), 12, dtype=np.uint8)
    dh = max(24, int(height * 0.62))
    dw = max(12, int(dh * 0.45))
    gap = max(4, int(dw * 0.30))
    chars = [c for c in text if c != "."]
    total_w = len(chars) * dw + max(0, len(chars) - 1) * gap
    cur_x = max(4, width - total_w - max(6, int(width * 0.06)))
    y = (height - dh) // 2

    dot_after_idx = text.find(".") - 1 if "." in text else -1
    char_idx = 0
    for ch in text:
        if ch == ".":
            continue
        if ch == "-":
            mid = y + dh // 2
            bar_t = max(2, dh // 16)
            cv2.rectangle(img, (cur_x + 2, mid - bar_t), (cur_x + dw - 2, mid + bar_t), (248, 248, 248), -1)
        else:
            draw_seven_seg_digit(img, cur_x, y, dw, dh, int(ch))
        if char_idx == dot_after_idx:
            cv2.circle(img, (cur_x + dw + gap // 2, y + dh - 3), max(2, dh // 24), (248, 248, 248), -1)
        cur_x += dw + gap
        char_idx += 1

    return img


def render_scale_panel(timer_str: str, flow_val: float, weight_val: float) -> np.ndarray:
    panel = np.full((RECTIFIED_HEIGHT, RECTIFIED_WIDTH, 3), 18, dtype=np.uint8)
    # Render Timemore Black Mirror Basic 2 front display bezel layout:
    #   - Top-Right:    Flow rate  [0.62..0.86, 0.30..0.63] -> x: 409..567, y: 72..151
    #   - Bottom-Right: Weight     [0.52..0.86, 0.58..0.94] -> x: 343..567, y: 139..225
    #   - Bottom-Left:  Timer      (decoy digits outside weight_roi)
    flow_img = render_seven_seg_number(f"{flow_val:.1f}", width=140, height=56)
    weight_img = render_seven_seg_number(f"{weight_val:.1f}", width=210, height=62)
    timer_img = render_seven_seg_number("00.00", width=150, height=58)
    panel[146:204, 150:300] = timer_img
    panel[86:142, 415:555] = flow_img
    panel[146:208, 348:558] = weight_img
    return panel


def test_recognize_all_digits_and_negative() -> None:
    samples = ["0.0", "1.2", "3.4", "5.6", "7.8", "9.0", "124.5", "240.8", "-0.3"]
    for text in samples:
        img = render_seven_seg_number(text)
        got = recognize_seven_seg_number(img, decimal_places=1)
        assert got == float(text), f"expected {text}, got {got}"


def test_recognize_fused_decimal_dot_on_seven() -> None:
    # Simulate camera LED bloom fusing the bottom-right decimal dot directly onto digit '7' (e.g. '7.5', '27.5')
    for text in ("7.0", "7.5", "27.5"):
        img = render_seven_seg_number(text, width=180, height=76)
        # Slightly dilate the bright pixels so the decimal dot merges into the bottom of '7'
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        bloomed = cv2.dilate(img, kernel)
        got = recognize_seven_seg_number(bloomed, decimal_places=1)
        assert got == float(text), f"bloomed {text}: got {got}"


def test_median_filter_removes_single_frame_spike() -> None:
    raw = [0.0, 1.0, 99.0, 2.0, 3.0]
    # Window medians: [0.0], med(0,1,99)=1.0, med(1,99,2)=2.0, med(99,2,3)=3.0, [3.0]
    assert median_filter_3(raw) == [0.0, 1.0, 2.0, 3.0, 3.0]


def test_full_video_pipeline_with_perspective_and_silence_trim(tmp_path: Path) -> None:
    video_path = tmp_path / "synthetic_brew.mp4"
    fps = 10
    frame_w, frame_h = 800, 400
    writer = cv2.VideoWriter(
        str(video_path),
        cv2.VideoWriter_fourcc(*"mp4v"),
        fps,
        (frame_w, frame_h),
    )
    assert writer.isOpened()

    # Define slightly tilted perspective placement of the 640x160 LED panel inside an 800x400 video
    src_pts = np.array([[0, 0], [RECTIFIED_WIDTH - 1, 0], [RECTIFIED_WIDTH - 1, RECTIFIED_HEIGHT - 1], [0, RECTIFIED_HEIGHT - 1]], dtype=np.float32)
    dst_pts = np.array([[90, 110], [710, 95], [725, 275], [75, 290]], dtype=np.float32)
    warp_m = cv2.getPerspectiveTransform(src_pts, dst_pts)

    # Sequence at 5 FPS steps (each held for 2 frames at 10 FPS):
    # Leading 0.0g silence (4 steps), then pouring up to 24.0g with a single glitch spike!
    steps = [
        (0.0, 0.0),
        (0.0, 0.0),
        (0.0, 0.0),
        (0.0, 0.0),
        (1.2, 6.0),
        (2.4, 6.0),
        (3.6, 6.0),
        (99.9, 6.0),  # Single-frame ghosting spike -> should be suppressed by median filter!
        (6.0, 6.0),
        (7.2, 6.0),
        (8.4, 5.5),
        (9.5, 5.0),
        (10.5, 4.5),
    ]

    for w_val, f_val in steps:
        panel = render_scale_panel("00:10", f_val, w_val)
        bg = np.full((frame_h, frame_w, 3), 25, dtype=np.uint8)
        warped = cv2.warpPerspective(panel, warp_m, (frame_w, frame_h))
        mask = cv2.warpPerspective(np.full((RECTIFIED_HEIGHT, RECTIFIED_WIDTH), 255, dtype=np.uint8), warp_m, (frame_w, frame_h))
        bg[mask > 0] = warped[mask > 0]
        for _ in range(2):
            writer.write(bg)

    writer.release()

    norm_corners = [(float(x) / frame_w, float(y) / frame_h) for x, y in dst_pts]
    res = analyze_video(
        session_id="test-session-1",
        video_path=str(video_path),
        sample_interval_ms=200,
        roi_corners=norm_corners,
    )

    assert res.session_id == "test-session-1"
    assert len(res.points) >= 8
    # Leading 0.0g silence should be trimmed so elapsed_ms=0 is the last 0.0g frame right before pour
    assert res.points[0].elapsed_ms == 0
    assert res.points[0].weight_g == 0.0
    # Spike of 99.9g must be filtered out
    assert max(p.weight_g for p in res.points) < 15.0
    assert abs(res.summary.total_weight_g - 10.5) <= 0.6
    assert res.summary.max_flow_gps >= 5.0


def test_fastapi_health_endpoint() -> None:
    client = TestClient(app)
    resp = client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert "opencv_version" in body


def test_espresso_kpis_trim_drip_tail_and_detect_erosion() -> None:
    # Simulate a 34s shot: 0-4s ramp, 4-19s steady ~1.0 g/s, 19-26s eroding up to ~1.5 g/s,
    # then 26-34s post-pump drip tail at ~0.1 g/s -> 0.0 g/s.
    points = []
    weight = 0.0
    for step in range(0, 171):  # 0..34.0s at 200ms
        t_s = step * 0.2
        if t_s < 4.0:
            flow = 0.25 * t_s
        elif t_s < 19.0:
            flow = 1.0
        elif t_s < 26.0:
            flow = 1.0 + 0.5 * ((t_s - 19.0) / 7.0)
        elif t_s < 27.0:
            flow = 0.4
        else:
            flow = 0.05 if t_s < 30.0 else 0.0
        weight += flow * 0.2
        points.append(CurvePoint(elapsed_ms=step * 200, weight_g=round(weight, 1), flow_rate_gps=round(flow, 2)))

    peak_flow, time_to_peak_s, active_ms, mean_flow, ltm_ratio, phases = compute_espresso_kpis(points)
    assert 1.35 <= peak_flow <= 1.55
    assert 23.0 <= time_to_peak_s <= 26.5
    # Active window must trim the post-26s drip tail
    assert 25000 <= active_ms <= 28000
    assert 0.85 <= mean_flow <= 1.25
    # Late active flow (~1.3 g/s) > Mid active flow (~1.0 g/s) -> ratio > 1.15
    assert ltm_ratio is not None and 1.15 <= ltm_ratio <= 1.45
    assert phases is not None
    assert 0 < phases.ramp_end_ms < phases.peak_ms <= phases.tail_start_ms


def _render_realistic_scale_frame(flow_val: float, weight_val: float) -> np.ndarray:
    # Build a 1280x720 frame with a matte-black scale bezel, a bright tan wooden handle
    # partially occluding 00:00 on the left, shiny chrome below, and clean stacked Flow+Weight on the right.
    frame = np.full((720, 1280, 3), 210, dtype=np.uint8)
    # Matte black scale bezel
    frame[360:570, 360:830] = (32, 30, 28)
    # Bright wooden portafilter handle overlapping the left edge of 00:00
    frame[:, 220:420] = (140, 185, 225)
    # Shiny chrome reflections directly below the bezel
    frame[575:610, 420:780] = (240, 240, 240)

    # Render 00:00 timer + tiny status icons on the left (should be ignored!)
    timer_img = render_seven_seg_number("00.00", width=150, height=58)
    frame[490:548, 390:540] = timer_img
    cv2.rectangle(frame, (410, 456), (435, 472), (245, 235, 210), -1)  # tiny icon decoy

    # Render stacked Flow above Weight on the right with realistic ~16px Basic 2 vertical gap
    flow_img = render_seven_seg_number(f"{flow_val:.1f}", width=130, height=74)
    weight_img = render_seven_seg_number(f"{weight_val:.1f}", width=180, height=76)
    frame[415:489, 650:780] = flow_img
    frame[478:554, 600:780] = np.maximum(frame[478:554, 600:780], weight_img)
    return frame


def test_auto_detect_stacked_flow_weight_ignores_timer_and_bright_handle() -> None:
    frame = _render_realistic_scale_frame(flow_val=2.4, weight_val=35.4)

    fw = detect_flow_weight_stack(frame)
    assert fw is not None, "failed to detect stacked Flow+Weight LED pair"

    fx1, fy1, fx2, fy2 = fw.flow_box
    wx1, wy1, wx2, wy2 = fw.weight_box
    # Must lock strictly onto the right-hand Flow+Weight stack (x > 580), ignoring 00:00 and handle
    assert fx1 >= 580 and wx1 >= 580
    assert recognize_seven_seg_number(frame[fy1:fy2, fx1:fx2], decimal_places=1) == 2.4
    assert recognize_seven_seg_number(frame[wy1:wy2, wx1:wx2], decimal_places=1) == 35.4


def test_detect_frames_orientation_all_four_angles() -> None:
    upright_probes = [
        _render_realistic_scale_frame(1.2, 6.4),
        _render_realistic_scale_frame(1.8, 15.2),
        _render_realistic_scale_frame(2.1, 24.6),
        _render_realistic_scale_frame(1.4, 32.8),
    ]

    cases = [
        (None, 0, None),
        (cv2.ROTATE_90_CLOCKWISE, 270, cv2.ROTATE_90_COUNTERCLOCKWISE),
        (cv2.ROTATE_90_COUNTERCLOCKWISE, 90, cv2.ROTATE_90_CLOCKWISE),
        (cv2.ROTATE_180, 180, cv2.ROTATE_180),
    ]

    for input_rot, expected_deg, expected_fix in cases:
        rotated_probes = [rotate_frame(f, input_rot) for f in upright_probes]
        got_deg, got_fix = detect_frames_orientation(rotated_probes)
        assert got_deg == expected_deg, f"input_rot={input_rot}: expected {expected_deg}, got {got_deg}"
        assert got_fix == expected_fix

        # Verify applying the detected fix restores exact OCR on the final probe
        fixed = rotate_frame(rotated_probes[-1], got_fix)
        fw = detect_flow_weight_stack(fixed)
        assert fw is not None
        fx1, fy1, fx2, fy2 = fw.flow_box
        wx1, wy1, wx2, wy2 = fw.weight_box
        assert recognize_seven_seg_number(fixed[fy1:fy2, fx1:fx2], decimal_places=1) == 1.4
        assert recognize_seven_seg_number(fixed[wy1:wy2, wx1:wx2], decimal_places=1) == 32.8


def test_analyze_video_auto_rotates_sideways_and_upside_down_videos(tmp_path: Path) -> None:
    steps = [
        (0.0, 0.0),
        (0.0, 0.0),
        (1.8, 1.4),
        (4.2, 1.8),
        (7.4, 2.0),
        (11.0, 2.2),
        (14.8, 2.1),
        (18.6, 1.9),
        (21.8, 1.4),
        (24.0, 0.8),
    ]
    fps = 10

    for label, input_rot in (
        ("cw90", cv2.ROTATE_90_CLOCKWISE),
        ("ccw90", cv2.ROTATE_90_COUNTERCLOCKWISE),
        ("rot180", cv2.ROTATE_180),
    ):
        video_path = tmp_path / f"rotated_{label}.mp4"
        sample_frame = rotate_frame(_render_realistic_scale_frame(0.0, 0.0), input_rot)
        out_h, out_w = sample_frame.shape[:2]
        writer = cv2.VideoWriter(
            str(video_path),
            cv2.VideoWriter_fourcc(*"mp4v"),
            fps,
            (out_w, out_h),
        )
        assert writer.isOpened()

        for w_val, f_val in steps:
            frame = rotate_frame(_render_realistic_scale_frame(f_val, w_val), input_rot)
            for _ in range(2):
                writer.write(frame)
        writer.release()

        # No roi_corners passed -> triggers auto-orientation, persists upright video on disk,
        # and runs direct Flow+Weight tracking.
        res = analyze_video(
            session_id=f"auto-rot-{label}",
            video_path=str(video_path),
            sample_interval_ms=200,
        )
        assert res.session_id == f"auto-rot-{label}"
        assert len(res.points) >= 8
        assert res.points[0].weight_g == 0.0
        assert abs(res.summary.total_weight_g - 24.0) <= 0.6, f"{label}: got {res.summary.total_weight_g}"
        assert res.summary.max_flow_gps >= 1.8, f"{label}: got {res.summary.max_flow_gps}"

        # Verify the stored video file on disk was replaced with the upright orientation (1280x720, 0 deg)
        assert detect_video_orientation(str(video_path)) == (0, None)
        cap = cv2.VideoCapture(str(video_path))
        try:
            assert cap.isOpened()
            cap.set(cv2.CAP_PROP_POS_FRAMES, 18)
            ok, stored_frame = cap.read()
            assert ok and stored_frame is not None
            assert stored_frame.shape[:2] == (720, 1280), f"{label}: expected (720, 1280), got {stored_frame.shape[:2]}"
            fw = detect_flow_weight_stack(stored_frame)
            assert fw is not None, f"{label}: stored video frame should detect Flow+Weight without rotation"
        finally:
            cap.release()


