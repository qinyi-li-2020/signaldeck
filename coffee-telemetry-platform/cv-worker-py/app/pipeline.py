from __future__ import annotations

import logging
import os
import shutil
import subprocess
from dataclasses import dataclass
from typing import List, Optional, Sequence, Tuple

import cv2
import numpy as np

from app.schemas import AnalyzeResponse, BrewSummary, CurvePoint, ExtractionPhases
from app.seven_seg import SevenSegConfig, recognize_seven_seg_number

logger = logging.getLogger(__name__)

RECTIFIED_WIDTH = 660
RECTIFIED_HEIGHT = 240

# Clockwise rotation degrees paired with the OpenCV rotation code required to make frames upright.
ORIENTATION_CANDIDATES: Tuple[Tuple[int, Optional[int]], ...] = (
    (0, None),
    (90, cv2.ROTATE_90_CLOCKWISE),
    (270, cv2.ROTATE_90_COUNTERCLOCKWISE),
    (180, cv2.ROTATE_180),
)


@dataclass
class PipelineConfig:
    """
    Relative ROI coordinates (x1, y1, x2, y2) on the rectified 660x240 black front display
    bezel of the Timemore Black Mirror Basic 2 (the matte black strip below the silicone pad):
      - Bottom-Left:  Timer (00:00)     ~[0.20, 0.58, 0.48, 0.90]
      - Top-Right:    Flow rate (g/s)    [0.58, 0.30, 0.84, 0.63]  (right of the 'g/s' icon)
      - Bottom-Right: Weight (g)         [0.48, 0.58, 0.84, 0.94]  (room for up to 5 digits)
    Note: Dynamic valley splitting further refines the horizontal boundary between Flow and Weight
    so slight corner-picking error never slices a digit.
    """

    flow_roi: Tuple[float, float, float, float] = (0.62, 0.30, 0.86, 0.63)
    weight_roi: Tuple[float, float, float, float] = (0.52, 0.58, 0.86, 0.94)
    seven_seg: SevenSegConfig = None  # type: ignore[assignment]
    enable_tracking: bool = True
    auto_orient: bool = True
    persist_oriented_video: bool = True

    def __post_init__(self) -> None:
        if self.seven_seg is None:
            self.seven_seg = SevenSegConfig()


def rotate_frame(frame: np.ndarray, rotation_code: Optional[int]) -> np.ndarray:
    """Rotate a BGR frame in RAM using OpenCV's fast 90/180/270-degree rotation primitives."""
    if rotation_code is None:
        return frame
    return cv2.rotate(frame, rotation_code)


def order_corners(pts: np.ndarray) -> np.ndarray:
    """Order 4 points as [top-left, top-right, bottom-right, bottom-left]."""
    rect = np.zeros((4, 2), dtype=np.float32)
    s = pts.sum(axis=1)
    rect[0] = pts[np.argmin(s)]
    rect[2] = pts[np.argmax(s)]

    diff = np.diff(pts, axis=1)
    rect[1] = pts[np.argmin(diff)]
    rect[3] = pts[np.argmax(diff)]
    return rect


def resolve_corners(
    roi_corners: Optional[Sequence[Tuple[float, float]]],
    frame_w: int,
    frame_h: int,
) -> Optional[np.ndarray]:
    if not roi_corners or len(roi_corners) != 4:
        return None
    pts = np.array(roi_corners, dtype=np.float32)
    # Support both normalized [0..1] coordinates (from Web UI picker) and pixel coordinates.
    if float(np.max(pts)) <= 1.05 and float(np.min(pts)) >= -0.05:
        pts[:, 0] *= float(frame_w)
        pts[:, 1] *= float(frame_h)
    return order_corners(pts)


@dataclass
class FlowWeightBox:
    """Exact pixel crops for the stacked Flow (top) and Weight (bottom) LED readouts."""

    flow_box: Tuple[int, int, int, int]    # (x1, y1, x2, y2)
    weight_box: Tuple[int, int, int, int]  # (x1, y1, x2, y2)
    stack_box: Tuple[int, int, int, int]   # Tight union (x1, y1, x2, y2) around Flow + Weight


def _build_led_candidate_mask(
    frame: np.ndarray,
    full_w: Optional[int] = None,
    full_h: Optional[int] = None,
) -> Tuple[np.ndarray, np.ndarray]:
    """
    Build a binary mask of bright, compact 7-segment LED pixels sitting on a locally dark
    bezel floor, returning (led_mask, v_channel). Uses full-frame dimensions when given so
    local tracking crops never alter stroke-size thresholds.
    """
    h, w = frame.shape[:2]
    ref_w = full_w if full_w is not None else w
    ref_h = full_h if full_h is not None else h
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    v_ch = hsv[:, :, 2]
    s_ch = hsv[:, :, 1]

    # Local dark floor stays low (~40-90) inside stacked LED clusters and high (>160) on bright walls
    k_bg = max(21, (min(ref_w, ref_h) // 22) | 1)
    bg_v = cv2.erode(v_ch, cv2.getStructuringElement(cv2.MORPH_RECT, (k_bg, k_bg)))

    led_mask = np.where(
        (v_ch >= 180)
        & (s_ch <= 185)
        & (bg_v <= 115)
        & ((v_ch.astype(np.int16) - bg_v.astype(np.int16)) >= 85),
        255,
        0,
    ).astype(np.uint8)

    # Remove huge specular reflections and tiny single-pixel dust
    num_l, labels, stats, _ = cv2.connectedComponentsWithStats(led_mask, connectivity=8)
    max_stroke_w = max(40, int(ref_w * 0.08))
    max_stroke_h = max(40, int(ref_h * 0.14))
    for lbl in range(1, num_l):
        cw = int(stats[lbl, cv2.CC_STAT_WIDTH])
        ch = int(stats[lbl, cv2.CC_STAT_HEIGHT])
        area = int(stats[lbl, cv2.CC_STAT_AREA])
        if area < 4 or cw > max_stroke_w or ch > max_stroke_h:
            led_mask[labels == lbl] = 0

    return led_mask, v_ch


def _trim_small_left_icon(band_mask: np.ndarray, min_height_ratio: float = 0.58) -> Tuple[int, int]:
    """
    Given a single LED digit row mask (e.g. Flow row that may include the tiny 'g/s' icon on its
    left), return (x1, x2) covering only full-height digit strokes and excluding small icons.
    """
    bh, bw = band_mask.shape[:2]
    if bh == 0 or bw == 0 or np.count_nonzero(band_mask) == 0:
        return 0, max(1, bw)

    # Close small vertical gaps inside stacked segments of a digit (e.g. b/c in '1' or '7')
    kv = max(3, int(round(bh * 0.22)))
    kh = max(1, min(4, int(round(bh * 0.10))))
    closed = cv2.morphologyEx(band_mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (kh, kv)))

    num_l, _, stats, _ = cv2.connectedComponentsWithStats(closed, connectivity=8)
    tall_x1 = bw
    tall_x2 = 0
    for lbl in range(1, num_l):
        ch = int(stats[lbl, cv2.CC_STAT_HEIGHT])
        cx = int(stats[lbl, cv2.CC_STAT_LEFT])
        cw = int(stats[lbl, cv2.CC_STAT_WIDTH])
        if ch >= bh * min_height_ratio:
            tall_x1 = min(tall_x1, cx)
            tall_x2 = max(tall_x2, cx + cw)

    if tall_x2 > tall_x1:
        return tall_x1, tall_x2

    xs = np.where(band_mask.sum(axis=0) > 0)[0]
    if xs.size == 0:
        return 0, max(1, bw)
    return int(xs[0]), int(xs[-1]) + 1


def detect_flow_weight_stack(
    frame: np.ndarray,
    prev_box: Optional[FlowWeightBox] = None,
) -> Optional[FlowWeightBox]:
    """
    Locate ONLY the vertically stacked Flow (top) + Weight (bottom) LED pair directly,
    completely ignoring the bottom-left 00:00 timer, icons, wooden portafilter handles,
    and bright chrome reflections below the scale bezel.

    When `prev_box` is provided, searches locally around the previous Flow+Weight stack
    to track handheld camera motion directly on the LED digits with zero drift.
    """
    h, w = frame.shape[:2]
    if h < 40 or w < 40:
        return None

    # Optional local search window around previous frame's Flow+Weight box
    off_x, off_y = 0, 0
    roi_frame = frame
    if prev_box is not None:
        sx1, sy1, sx2, sy2 = prev_box.stack_box
        sw = max(30, sx2 - sx1)
        sh = max(30, sy2 - sy1)
        # Allow generous left expansion when Weight grows from 2 -> 3 -> 4 digits
        pad_l = max(int(sw * 0.85), int(w * 0.08))
        pad_r = max(int(sw * 0.45), int(w * 0.06))
        pad_v = max(int(sh * 0.55), int(h * 0.08))
        off_x = max(0, sx1 - pad_l)
        off_y = max(0, sy1 - pad_v)
        rx2 = min(w, sx2 + pad_r)
        ry2 = min(h, sy2 + pad_v)
        if rx2 - off_x >= 40 and ry2 - off_y >= 40:
            roi_frame = frame[off_y:ry2, off_x:rx2]

    rh, rw = roi_frame.shape[:2]
    led_mask, v_ch = _build_led_candidate_mask(roi_frame, full_w=w, full_h=h)
    if np.count_nonzero(led_mask) < 25:
        return None

    # Compact horizontal dilation joins digits within a number (e.g. 35.4) WITHOUT jumping
    # left across the wide gap to the 00:00 timer; vertical dilation joins Flow above Weight.
    kx = max(12, int(round(w * 0.025)))
    ky = max(12, int(round(h * 0.042)))
    grouped = cv2.dilate(led_mask, cv2.getStructuringElement(cv2.MORPH_RECT, (kx, ky)))

    contours, _ = cv2.findContours(grouped, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None

    b_ch = roi_frame[:, :, 0].astype(np.int16)
    r_ch = roi_frame[:, :, 2].astype(np.int16)

    best_result: Optional[FlowWeightBox] = None
    best_score = -1.0

    for cnt in contours:
        cx, cy, cbw, cbh = cv2.boundingRect(cnt)
        if cbw < 18 or cbh < 24 or cbw > w * 0.50 or cbh > h * 0.45:
            continue

        sub_led = led_mask[cy : cy + cbh, cx : cx + cbw]
        ys, xs = np.where(sub_led > 0)
        if xs.size < 25:
            continue

        tx1 = cx + int(xs.min())
        tx2 = cx + int(xs.max()) + 1
        ty1 = cy + int(ys.min())
        ty2 = cy + int(ys.max()) + 1
        tw = tx2 - tx1
        th = ty2 - ty1
        if tw < 16 or th < 24:
            continue

        tight_led = led_mask[ty1:ty2, tx1:tx2]
        row_counts = tight_led.sum(axis=1) / 255.0

        # Must have TWO vertically stacked bright digit bands (Flow over Weight) separated by a dark valley
        v_lo = max(4, int(th * 0.30))
        v_hi = min(th - 4, int(th * 0.70))
        if v_hi <= v_lo:
            continue

        valley_slice = row_counts[v_lo:v_hi]
        min_val = float(valley_slice.min())
        max_row = float(row_counts.max())
        if max_row < 3.0 or min_val > max(2.0, max_row * 0.22):
            continue
        valley_thresh = max(min_val + 1e-6, max_row * 0.12)
        low_indices = np.where(valley_slice <= valley_thresh)[0]
        # Require a real multi-pixel inter-row gap (prevents splitting a single digit row at a 1px bar seam),
        # while always accepting a clean >=2px zero-pixel dark band when the camera is zoomed close.
        min_gap_rows = 2 if min_val == 0.0 else max(3, int(th * 0.03))
        if low_indices.size < min_gap_rows:
            continue
        min_indices = np.where(valley_slice <= min_val + 1e-6)[0]
        valley_rel = v_lo + int(round(float(np.mean(min_indices))))

        top_band = tight_led[:valley_rel, :]
        bot_band = tight_led[valley_rel:, :]
        top_ys = np.where(top_band.sum(axis=1) > 0)[0]
        bot_ys = np.where(bot_band.sum(axis=1) > 0)[0]
        if top_ys.size < 8 or bot_ys.size < 8:
            continue

        top_y1_rel, top_y2_rel = int(top_ys[0]), int(top_ys[-1]) + 1
        bot_y1_rel, bot_y2_rel = valley_rel + int(bot_ys[0]), valley_rel + int(bot_ys[-1]) + 1
        top_h = top_y2_rel - top_y1_rel
        bot_h = bot_y2_rel - bot_y1_rel
        if top_h < 10 or bot_h < 10:
            continue

        # Flow and Weight digit rows on Basic 2 have nearly identical digit heights AND
        # comparable LED pixel density — strictly rejects 00:00 + tiny status icons above it!
        height_ratio = top_h / float(bot_h)
        if not (0.68 <= height_ratio <= 1.45):
            continue

        top_px = int(np.count_nonzero(top_band[top_y1_rel:top_y2_rel, :]))
        bot_px = int(np.count_nonzero(bot_band[bot_ys[0] : bot_ys[-1] + 1, :]))
        if bot_px <= 0 or (top_px / float(bot_px)) < 0.35:
            continue

        # Trim any tiny 'g/s' icon on the left of the Flow row and find digit horizontal spans
        fx1_rel, fx2_rel = _trim_small_left_icon(top_band[top_y1_rel:top_y2_rel, :])
        wx1_rel, wx2_rel = _trim_small_left_icon(bot_band[bot_ys[0] : bot_ys[-1] + 1, :], min_height_ratio=0.50)

        # Reject wide flat non-stacked regions (Flow over Weight is roughly square/tall)
        stack_w = max(1, max(fx2_rel, wx2_rel) - min(fx1_rel, wx1_rel))
        if (stack_w / float(th)) > 1.55:
            continue

        # Flow and Weight are right-aligned on the Timemore Basic 2 display
        if abs(fx2_rel - wx2_rel) > max(16, int(max(top_h, bot_h) * 0.75)):
            continue

        # Measure background darkness strictly INSIDE the matte-black stack area (tiny 4px margin)
        # so an adjacent wooden portafilter handle or chrome rim cannot inflate dispersion!
        ix1 = max(0, tx1 + min(fx1_rel, wx1_rel) - 4)
        ix2 = min(rw, tx1 + max(fx2_rel, wx2_rel) + 4)
        iy1 = max(0, ty1 - 4)
        iy2 = min(rh, ty2 + 4)
        inner_v = v_ch[iy1:iy2, ix1:ix2]
        inner_led = cv2.dilate(led_mask[iy1:iy2, ix1:ix2], cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5)))
        non_led = inner_v[inner_led == 0]
        if non_led.size < 30:
            continue

        dark_median = float(np.median(non_led))
        q75, q25 = np.percentile(non_led, [75, 25])
        dark_iqr = float(q75 - q25)
        if dark_median > 110 or dark_iqr > 48:
            continue

        # Cool blue-white Basic 2 LED tint bonus (B - R is typically +40..+85 on real scales, 0 on synthetic white)
        stack_led = led_mask[ty1:ty2, tx1 + min(fx1_rel, wx1_rel) : tx1 + max(fx2_rel, wx2_rel)]
        if np.count_nonzero(stack_led) < 25:
            continue
        sub_b = b_ch[ty1:ty2, tx1 + min(fx1_rel, wx1_rel) : tx1 + max(fx2_rel, wx2_rel)]
        sub_r = r_ch[ty1:ty2, tx1 + min(fx1_rel, wx1_rel) : tx1 + max(fx2_rel, wx2_rel)]
        b_minus_r = float(np.mean((sub_b - sub_r)[stack_led > 0]))
        tint_bonus = 1.0 + max(0.0, min(b_minus_r, 80.0)) / 20.0

        # Reward symmetric two-row stack height and tight right alignment
        sym_bonus = 1.0 / (1.0 + abs(1.0 - height_ratio))
        led_px = int(np.count_nonzero(stack_led))
        score = (led_px * tint_bonus * sym_bonus) / (1.0 + dark_iqr * 0.08)

        if score > best_score:
            best_score = score
            dh = max(top_h, bot_h)
            pad_x = max(6, int(round(dh * 0.22)))
            pad_y = max(4, int(round(dh * 0.16)))

            abs_split_y = off_y + ty1 + valley_rel
            abs_fy1 = max(0, off_y + ty1 + top_y1_rel - pad_y)
            abs_fy2 = min(h, abs_split_y + 1)
            abs_wy1 = max(0, abs_split_y - 1)
            abs_wy2 = min(h, off_y + ty1 + bot_y2_rel + pad_y)

            abs_fx1 = max(0, off_x + tx1 + fx1_rel - pad_x)
            abs_fx2 = min(w, off_x + tx1 + fx2_rel + pad_x)
            abs_wx1 = max(0, off_x + tx1 + wx1_rel - pad_x)
            abs_wx2 = min(w, off_x + tx1 + wx2_rel + pad_x)

            best_result = FlowWeightBox(
                flow_box=(abs_fx1, abs_fy1, abs_fx2, abs_fy2),
                weight_box=(abs_wx1, abs_wy1, abs_wx2, abs_wy2),
                stack_box=(
                    min(abs_fx1, abs_wx1),
                    abs_fy1,
                    max(abs_fx2, abs_wx2),
                    abs_wy2,
                ),
            )

    return best_result


def auto_detect_screen_corners(frame: np.ndarray) -> np.ndarray:
    """
    Locate the Timemore Black Mirror Basic 2 display bezel by anchoring strictly on the
    vertically stacked Flow (top) + Weight (bottom) LED pair — ignoring the 00:00 timer
    and any adjacent portafilter handle or chrome drip-tray reflections.
    """
    h, w = frame.shape[:2]
    full_frame = np.array(
        [[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]],
        dtype=np.float32,
    )

    fw = detect_flow_weight_stack(frame)
    if fw is None:
        return full_frame

    sx1, sy1, sx2, sy2 = fw.stack_box
    sh = max(24, sy2 - sy1)
    # On Timemore Black Mirror Basic 2, the Flow+Weight stack sits at:
    #   x_right ≈ 0.82 of bezel width, y ≈ [0.34..0.88] (54% of bezel height).
    bezel_h = sh / 0.54
    bezel_w = bezel_h * 2.75
    bx2 = min(float(w - 1), sx2 + bezel_w * 0.18)
    bx1 = max(0.0, bx2 - bezel_w)
    by1 = max(0.0, sy1 - bezel_h * 0.34)
    by2 = min(float(h - 1), by1 + bezel_h)

    return np.array(
        [[bx1, by1], [bx2, by1], [bx2, by2], [bx1, by2]],
        dtype=np.float32,
    )


def _track_corners_translation(
    prev_gray: np.ndarray,
    curr_gray: np.ndarray,
    corners: np.ndarray,
    max_shift_ratio: float = 0.08,
) -> np.ndarray:
    """
    Track handheld camera translation between consecutive sampled frames using normalized
    cross-correlation on the bezel bounding box. Fast (<2ms) and prevents ROI drift.
    """
    h, w = prev_gray.shape[:2]
    xs = corners[:, 0]
    ys = corners[:, 1]
    x1 = max(0, int(np.floor(xs.min())))
    y1 = max(0, int(np.floor(ys.min())))
    x2 = min(w, int(np.ceil(xs.max())))
    y2 = min(h, int(np.ceil(ys.max())))

    bw = x2 - x1
    bh = y2 - y1
    if bw < 32 or bh < 20 or bw >= w - 4 or bh >= h - 4:
        return corners

    margin_x = max(12, int(round(w * max_shift_ratio)))
    margin_y = max(12, int(round(h * max_shift_ratio)))

    sx1 = max(0, x1 - margin_x)
    sy1 = max(0, y1 - margin_y)
    sx2 = min(w, x2 + margin_x)
    sy2 = min(h, y2 + margin_y)

    # Downscale 2x for speed and smoother correlation
    tpl = prev_gray[y1:y2, x1:x2]
    search = curr_gray[sy1:sy2, sx1:sx2]
    if search.shape[0] <= tpl.shape[0] or search.shape[1] <= tpl.shape[1]:
        return corners

    scale = 0.5 if max(bw, bh) >= 160 else 1.0
    if scale < 1.0:
        tpl_s = cv2.resize(tpl, (max(8, int(tpl.shape[1] * scale)), max(8, int(tpl.shape[0] * scale))), interpolation=cv2.INTER_AREA)
        search_s = cv2.resize(search, (max(10, int(search.shape[1] * scale)), max(10, int(search.shape[0] * scale))), interpolation=cv2.INTER_AREA)
    else:
        tpl_s, search_s = tpl, search

    if search_s.shape[0] <= tpl_s.shape[0] or search_s.shape[1] <= tpl_s.shape[1]:
        return corners

    res = cv2.matchTemplate(search_s, tpl_s, cv2.TM_CCOEFF_NORMED)
    _, max_val, _, max_loc = cv2.minMaxLoc(res)
    if max_val < 0.55:
        return corners

    new_x1 = sy_x = sx1 + (max_loc[0] / scale)
    new_y1 = sy1 + (max_loc[1] / scale)
    dx = new_x1 - x1
    dy = new_y1 - y1

    shifted = corners.copy()
    shifted[:, 0] = np.clip(shifted[:, 0] + dx, 0, w - 1)
    shifted[:, 1] = np.clip(shifted[:, 1] + dy, 0, h - 1)
    return shifted


def rectify_screen(frame: np.ndarray, corners: np.ndarray) -> np.ndarray:
    dst = np.array(
        [
            [0, 0],
            [RECTIFIED_WIDTH - 1, 0],
            [RECTIFIED_WIDTH - 1, RECTIFIED_HEIGHT - 1],
            [0, RECTIFIED_HEIGHT - 1],
        ],
        dtype=np.float32,
    )
    matrix = cv2.getPerspectiveTransform(corners, dst)
    return cv2.warpPerspective(frame, matrix, (RECTIFIED_WIDTH, RECTIFIED_HEIGHT))


def crop_relative(img: np.ndarray, rel_box: Tuple[float, float, float, float]) -> np.ndarray:
    h, w = img.shape[:2]
    x1 = max(0, min(w - 1, int(round(rel_box[0] * w))))
    y1 = max(0, min(h - 1, int(round(rel_box[1] * h))))
    x2 = max(x1 + 1, min(w, int(round(rel_box[2] * w))))
    y2 = max(y1 + 1, min(h, int(round(rel_box[3] * h))))
    return img[y1:y2, x1:x2]


def split_flow_and_weight_crops(
    rectified: np.ndarray,
    cfg: PipelineConfig,
) -> Tuple[np.ndarray, np.ndarray, Tuple[float, float, float, float], Tuple[float, float, float, float]]:
    """
    Dynamically refine the horizontal divider between the stacked Flow (top) and Weight (bottom)
    rows using the darkest horizontal valley in the right-side LED zone. This protects against
    slight vertical offset when users click the 4 bezel corners manually.
    """
    h, w = rectified.shape[:2]
    fx1, fy1, fx2, fy2 = cfg.flow_roi
    wx1, wy1, wx2, wy2 = cfg.weight_roi

    # Only apply dynamic vertical split when flow_roi is stacked above weight_roi
    if fy1 < wy1 and fy2 <= wy2:
        rx1 = int(round(max(fx1, 0.56) * w))
        rx2 = int(round(min(fx2, wx2) * w))
        sy1 = int(round(fy1 * h))
        sy2 = int(round(wy2 * h))
        band = rectified[sy1:sy2, rx1:rx2]
        if band.size > 0:
            hsv = cv2.cvtColor(band, cv2.COLOR_BGR2HSV)
            v = hsv[:, :, 2]
            p98 = float(np.percentile(v, 98))
            if p98 >= 130:
                bright = (v >= max(155, int(p98 * 0.72))).astype(np.float32)
                row_counts = bright.sum(axis=1)
                # Search for the dark valley between the two bright peaks (middle 25%..75% of band)
                bh = row_counts.size
                active = np.where(row_counts >= 2)[0]
                if active.size >= 12:
                    span_top = int(active[0])
                    span_bot = int(active[-1])
                    span_h = span_bot - span_top
                    if span_h >= 24:
                        v_lo = span_top + int(span_h * 0.30)
                        v_hi = span_top + int(span_h * 0.68)
                        if v_hi > v_lo:
                            valley_rel = v_lo + int(np.argmin(row_counts[v_lo:v_hi]))
                            if row_counts[valley_rel] <= max(2.0, float(row_counts.max()) * 0.15):
                                split_y = (sy1 + valley_rel) / float(h)
                                top_pad = max(0.02, (sy1 + span_top) / float(h) - 0.04)
                                bot_pad = min(0.98, (sy1 + span_bot) / float(h) + 0.04)
                                dyn_flow = (fx1, top_pad, fx2, split_y)
                                dyn_weight = (wx1, split_y, wx2, bot_pad)
                                return (
                                    crop_relative(rectified, dyn_flow),
                                    crop_relative(rectified, dyn_weight),
                                    dyn_flow,
                                    dyn_weight,
                                )

    return (
        crop_relative(rectified, cfg.flow_roi),
        crop_relative(rectified, cfg.weight_roi),
        cfg.flow_roi,
        cfg.weight_roi,
    )


def median_filter_3(values: Sequence[float]) -> List[float]:
    """Window-3 median filter to eliminate single-frame 7-segment refresh ghosting."""
    n = len(values)
    if n < 3:
        return list(values)
    out = [values[0]]
    for i in range(1, n - 1):
        window = sorted((values[i - 1], values[i], values[i + 1]))
        out.append(window[1])
    out.append(values[-1])
    return out


def interpolate_missing(values: Sequence[Optional[float]]) -> List[Optional[float]]:
    """Linearly fill isolated missing readings between valid neighbors."""
    n = len(values)
    out = list(values)
    valid_indices = [i for i, v in enumerate(out) if v is not None]
    if not valid_indices:
        return out

    first_idx = valid_indices[0]
    for i in range(0, first_idx):
        out[i] = out[first_idx]
    last_idx = valid_indices[-1]
    for i in range(last_idx + 1, n):
        out[i] = out[last_idx]

    for left_pos, right_pos in zip(valid_indices, valid_indices[1:]):
        if right_pos - left_pos <= 1:
            continue
        left_val = out[left_pos]
        right_val = out[right_pos]
        assert left_val is not None and right_val is not None
        span = right_pos - left_pos
        for k in range(1, span):
            out[left_pos + k] = left_val + (right_val - left_val) * (k / float(span))
    return out


def reject_impossible_jumps(
    times_ms: Sequence[int],
    values: Sequence[Optional[float]],
    max_rate_per_sec: float,
) -> List[Optional[float]]:
    """
    Remove impossible single-frame digit misreads (e.g. a momentary 100g jump in 200ms)
    before interpolation + median filtering.
    """
    n = len(values)
    out = list(values)
    last_valid_idx: Optional[int] = None
    for i in range(n):
        val = out[i]
        if val is None:
            continue
        if last_valid_idx is None:
            last_valid_idx = i
            continue
        dt = max(0.2, (times_ms[i] - times_ms[last_valid_idx]) / 1000.0)
        prev_val = out[last_valid_idx]
        assert prev_val is not None
        if abs(val - prev_val) > max(12.0, max_rate_per_sec * dt):
            # Look ahead one valid sample: if the next sample also stays near `val`, accept a genuine shift;
            # otherwise treat `val` as a single-frame OCR glitch.
            next_matches = False
            for j in range(i + 1, min(n, i + 4)):
                if out[j] is not None:
                    if abs(out[j] - val) <= max(6.0, max_rate_per_sec * 0.5):  # type: ignore[operator]
                        next_matches = True
                    break
            if not next_matches:
                out[i] = None
                continue
        last_valid_idx = i
    return out


def derive_flow_from_weight(times_ms: Sequence[int], weights: Sequence[float]) -> List[float]:
    """Fallback flow-rate estimation (g/s) from weight derivative when scale flow LED is absent."""
    n = len(weights)
    if n == 0:
        return []
    flows = [0.0]
    for i in range(1, n):
        dt_sec = (times_ms[i] - times_ms[i - 1]) / 1000.0
        if dt_sec <= 0:
            flows.append(flows[-1])
            continue
        rate = (weights[i] - weights[i - 1]) / dt_sec
        flows.append(max(0.0, rate))
    return median_filter_3(flows)


def savitzky_golay_quadratic(values: Sequence[float], requested_window: int = 9) -> List[float]:
    """
    Uniform-grid Savitzky-Golay filter (polyorder=2, cubic-equivalent on centered windows)
    with scipy-style 'interp' quadratic boundary polynomials.
    """
    n = len(values)
    if n < 5:
        return [float(v) for v in values]

    win = min(requested_window, n)
    if win % 2 == 0:
        win -= 1
    if win < 5:
        return [float(v) for v in values]

    m = (win - 1) // 2
    denom = float((2 * m - 1) * (2 * m + 1) * (2 * m + 3))
    coeffs = np.array(
        [(3.0 * (3 * m * m + 3 * m - 1 - 5 * k * k)) / denom for k in range(-m, m + 1)],
        dtype=np.float64,
    )

    arr = np.asarray(values, dtype=np.float64)
    out = np.empty(n, dtype=np.float64)

    # Left boundary polynomial fit over first `win` samples
    x_win = np.arange(win, dtype=np.float64)
    l_poly = np.polyfit(x_win, arr[:win], 2)
    out[:m] = np.polyval(l_poly, np.arange(m, dtype=np.float64))

    # Interior centered SG convolution
    for i in range(m, n - m):
        out[i] = float(np.dot(arr[i - m : i + m + 1], coeffs))

    # Right boundary polynomial fit over last `win` samples
    r_poly = np.polyfit(x_win, arr[n - win :], 2)
    out[n - m :] = np.polyval(r_poly, np.arange(win - m, win, dtype=np.float64))

    return [float(v) for v in out]


def compute_espresso_kpis(
    points: Sequence[CurvePoint],
    sg_window: int = 9,
) -> Tuple[float, float, int, float, Optional[float], Optional[ExtractionPhases]]:
    """
    Compute deterministic espresso extraction KPIs and phase boundaries from SG-smoothed curves:
      - peak_flow_gps (g/s)
      - time_to_peak_s (s)
      - active_duration_ms (ms, excluding post-pump drip tail)
      - mean_flow_gps (g/s over active extraction)
      - late_to_mid_flow_ratio (final 25% active mean flow / middle 50% active mean flow)
      - phases (ramp_end_ms, peak_ms, tail_start_ms)
    """
    n = len(points)
    if n == 0:
        return 0.0, 0.0, 0, 0.0, None, None

    raw_weights = [p.weight_g for p in points]
    raw_flows = [p.flow_rate_gps for p in points]
    sg_flows = [max(0.0, v) for v in savitzky_golay_quadratic(raw_flows, sg_window)]
    all_w_nonneg = all(w >= 0 for w in raw_weights)
    sg_weights = [
        max(0.0, v) if all_w_nonneg else v
        for v in savitzky_golay_quadratic(raw_weights, sg_window)
    ]

    peak_idx = int(np.argmax(sg_flows))
    peak_flow_gps = round(sg_flows[peak_idx], 2)
    peak_ms = points[peak_idx].elapsed_ms
    time_to_peak_s = round(peak_ms / 1000.0, 2)

    # Ramp end: first point up to peak where SG flow reaches 70% of peak flow
    ramp_idx = 0
    if peak_flow_gps > 0.05:
        ramp_thresh = 0.70 * peak_flow_gps
        for i in range(0, peak_idx + 1):
            if sg_flows[i] >= ramp_thresh:
                ramp_idx = i
                break
    ramp_end_ms = points[ramp_idx].elapsed_ms

    # Tail start (end of active extraction): trim post-pump drip tail after peak
    total_w = max(raw_weights) if raw_weights else 0.0
    tail_idx = n - 1
    if peak_flow_gps > 0.05 and total_w > 0.5:
        low_flow_abs = max(0.20, 0.25 * peak_flow_gps)
        for i in range(peak_idx + 1, n):
            w_ratio = sg_weights[i] / total_w if total_w > 0 else 0.0
            if (sg_flows[i] < low_flow_abs and w_ratio >= 0.85) or (
                w_ratio >= 0.95 and sg_flows[i] < 0.45 * peak_flow_gps
            ):
                tail_idx = i
                break

    tail_start_ms = points[tail_idx].elapsed_ms
    active_duration_ms = tail_start_ms if tail_start_ms > 0 else points[-1].elapsed_ms

    active_flows = sg_flows[: tail_idx + 1]
    mean_flow_gps = round(float(np.mean(active_flows)), 2) if active_flows else 0.0

    # Late-to-Mid Flow Ratio over active extraction window [0..active_duration_ms]
    late_to_mid_ratio: Optional[float] = None
    if active_duration_ms >= 2000 and tail_idx >= 4:
        t_q1 = 0.25 * active_duration_ms
        t_q3 = 0.75 * active_duration_ms
        mid_vals = [
            sg_flows[i]
            for i in range(0, tail_idx + 1)
            if t_q1 <= points[i].elapsed_ms <= t_q3
        ]
        late_vals = [
            sg_flows[i]
            for i in range(0, tail_idx + 1)
            if t_q3 < points[i].elapsed_ms <= active_duration_ms
        ]
        if mid_vals and late_vals:
            mid_mean = float(np.mean(mid_vals))
            late_mean = float(np.mean(late_vals))
            if mid_mean >= 0.05:
                late_to_mid_ratio = round(late_mean / mid_mean, 2)

    phases = ExtractionPhases(
        ramp_end_ms=ramp_end_ms,
        peak_ms=peak_ms,
        tail_start_ms=tail_start_ms,
    )
    return (
        peak_flow_gps,
        time_to_peak_s,
        active_duration_ms,
        mean_flow_gps,
        late_to_mid_ratio,
        phases,
    )


def clean_and_build_response(
    session_id: str,
    raw_times_ms: Sequence[int],
    raw_weights: Sequence[Optional[float]],
    raw_flows: Sequence[Optional[float]],
) -> AnalyzeResponse:
    if not raw_times_ms:
        raise ValueError("no frames could be sampled from video")

    valid_weight_count = sum(1 for w in raw_weights if w is not None)
    if valid_weight_count == 0:
        raise ValueError(
            "unable to recognize 7-segment weight digits in video; please calibrate ROI corners or check lighting"
        )

    cleaned_weights = reject_impossible_jumps(raw_times_ms, raw_weights, max_rate_per_sec=45.0)
    filled_weights_opt = interpolate_missing(cleaned_weights)
    weights = [round(float(v), 1) for v in median_filter_3([float(v) for v in filled_weights_opt])]

    valid_flow_count = sum(1 for f in raw_flows if f is not None)
    if valid_flow_count >= max(2, int(len(raw_times_ms) * 0.25)):
        cleaned_flows = reject_impossible_jumps(raw_times_ms, raw_flows, max_rate_per_sec=25.0)
        filled_flows_opt = interpolate_missing(cleaned_flows)
        flows = [round(max(0.0, float(v)), 2) for v in median_filter_3([float(v) for v in filled_flows_opt])]
    else:
        flows = [round(v, 2) for v in derive_flow_from_weight(raw_times_ms, weights)]

    # Auto-trim leading 0.0g silence so elapsed_ms=0 starts right as pouring begins.
    start_idx = 0
    for idx, w in enumerate(weights):
        if abs(w) >= 0.2:
            start_idx = max(0, idx - 1)
            break

    base_ms = raw_times_ms[start_idx]
    points: List[CurvePoint] = []
    seen_elapsed = set()
    for t_ms, w, f in zip(raw_times_ms[start_idx:], weights[start_idx:], flows[start_idx:]):
        elapsed = max(0, int(round(t_ms - base_ms)))
        if elapsed in seen_elapsed:
            continue
        seen_elapsed.add(elapsed)
        points.append(
            CurvePoint(
                elapsed_ms=elapsed,
                weight_g=round(w, 1),
                flow_rate_gps=round(f, 2),
            )
        )

    if not points:
        raise ValueError("no valid telemetry points after cleaning")

    total_duration_ms = points[-1].elapsed_ms
    total_weight_g = round(max(points[-1].weight_g, max(p.weight_g for p in points)), 1)
    max_flow_gps = round(max(p.flow_rate_gps for p in points), 2)
    avg_flow_gps = (
        round(total_weight_g / (total_duration_ms / 1000.0), 2)
        if total_duration_ms > 0 and total_weight_g > 0
        else 0.0
    )

    (
        peak_flow_gps,
        time_to_peak_s,
        active_duration_ms,
        mean_flow_gps,
        late_to_mid_flow_ratio,
        phases,
    ) = compute_espresso_kpis(points, sg_window=9)

    return AnalyzeResponse(
        session_id=session_id,
        summary=BrewSummary(
            total_duration_ms=total_duration_ms,
            total_weight_g=total_weight_g,
            max_flow_gps=max_flow_gps,
            avg_flow_gps=avg_flow_gps,
            brew_start_offset_ms=max(0, int(round(base_ms))),
            peak_flow_gps=peak_flow_gps,
            time_to_peak_s=time_to_peak_s,
            active_duration_ms=active_duration_ms,
            mean_flow_gps=mean_flow_gps,
            late_to_mid_flow_ratio=late_to_mid_flow_ratio,
            phases=phases,
        ),
        points=points,
    )


def _score_orientation_candidate(
    probe_frames: Sequence[np.ndarray],
    deg: int,
    rot_code: Optional[int],
    cfg: PipelineConfig,
) -> Tuple[float, bool]:
    """
    Evaluate one candidate rotation across chronologically ordered probe frames.
    Returns (score, fast_path_ok), where fast_path_ok is True only when native 0 deg
    already decodes cleanly with unambiguous upright espresso/pour-over physics.
    """
    detected_count = 0
    decoded_weights: List[float] = []
    decoded_flows: List[float] = []
    geom_bonus = 0.0

    for frame in probe_frames:
        cand = rotate_frame(frame, rot_code)
        fw = detect_flow_weight_stack(cand)
        if fw is None:
            continue
        detected_count += 1

        fx1, fy1, fx2, fy2 = fw.flow_box
        wx1, wy1, wx2, wy2 = fw.weight_box
        flow_w = fx2 - fx1
        weight_w = wx2 - wx1
        # On Timemore Basic 2, Weight (bottom) has at least as many digits as Flow (top).
        if weight_w >= flow_w - 6:
            geom_bonus += 0.4
        elif flow_w > weight_w + 10:
            geom_bonus -= 0.8

        w_val = recognize_seven_seg_number(cand[wy1:wy2, wx1:wx2], decimal_places=1, cfg=cfg.seven_seg)
        f_val = recognize_seven_seg_number(cand[fy1:fy2, fx1:fx2], decimal_places=1, cfg=cfg.seven_seg)
        if w_val is not None:
            decoded_weights.append(w_val)
        if f_val is not None:
            decoded_flows.append(f_val)

    if detected_count == 0:
        return 0.0, False

    score = detected_count * 0.5 + len(decoded_weights) * 2.0 + len(decoded_flows) * 1.5 + geom_bonus

    w_growth = (decoded_weights[-1] - decoded_weights[0]) if len(decoded_weights) >= 2 else 0.0
    if len(decoded_weights) >= 2:
        if w_growth > 1.0:
            score += 4.0
        elif w_growth < -2.0:
            score -= 2.0

    if len(decoded_weights) >= 3:
        monotonic_steps = sum(
            1
            for prev_w, curr_w in zip(decoded_weights, decoded_weights[1:])
            if curr_w >= prev_w - 0.5
        )
        score += monotonic_steps * 0.5

    max_w = max(decoded_weights) if decoded_weights else None
    max_f = max(decoded_flows) if decoded_flows else None
    if max_w is not None and max_f is not None:
        if max_w > max_f + 0.5 and max_f <= 15.0:
            score += 3.5
        if max_f > max_w + 1.0:
            score -= 4.5
        if max_f > 15.0:
            score -= 3.0
    elif max_f is not None and max_f > 15.0:
        score -= 3.0

    if len(decoded_flows) >= 2 and (decoded_flows[-1] - decoded_flows[0]) > 5.0:
        score -= 3.0

    if deg == 0:
        score += 0.5

    n = len(probe_frames)
    fast_path_ok = (
        deg == 0
        and n >= 3
        and len(decoded_weights) >= max(2, (3 * n) // 4)
        and len(decoded_flows) >= max(2, n // 2)
        and max_w is not None
        and max_f is not None
        and max_w > max_f + 0.5
        and max_f <= 15.0
        and w_growth > 1.0
    )
    return score, fast_path_ok


def detect_frames_orientation(
    probe_frames: Sequence[np.ndarray],
    cfg: Optional[PipelineConfig] = None,
) -> Tuple[int, Optional[int]]:
    """
    Detect whether frames require a 0 / 90 / 180 / 270-degree clockwise rotation to put the
    Timemore Black Mirror Basic 2 Flow (top) + Weight (bottom) LED display upright.
    Returns (clockwise_degrees, cv2_rotate_code_or_None).
    """
    if not probe_frames:
        return 0, None
    if cfg is None:
        cfg = PipelineConfig()

    best_deg = 0
    best_code: Optional[int] = None
    best_score = 0.0

    for deg, rot_code in ORIENTATION_CANDIDATES:
        score, fast_path_ok = _score_orientation_candidate(probe_frames, deg, rot_code, cfg)
        if fast_path_ok:
            return 0, None
        if score > best_score:
            best_score = score
            best_deg = deg
            best_code = rot_code

    return best_deg, best_code


def detect_video_orientation(
    video_path: str,
    cfg: Optional[PipelineConfig] = None,
) -> Tuple[int, Optional[int]]:
    """
    Lightweight pre-pass on 4 sparse frames (25%, 50%, 75%, 88% of video duration) using an
    isolated VideoCapture so the main decode pass always starts cleanly at frame 0.
    """
    if cfg is None:
        cfg = PipelineConfig()

    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        return 0, None

    probe_frames: List[np.ndarray] = []
    try:
        frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        if frame_count >= 4:
            seen_idx = set()
            target_indices: List[int] = []
            for frac in (0.25, 0.50, 0.75, 0.88):
                idx = max(0, min(frame_count - 1, int(round(frame_count * frac))))
                if idx not in seen_idx:
                    seen_idx.add(idx)
                    target_indices.append(idx)

            for idx in target_indices:
                cap.set(cv2.CAP_PROP_POS_FRAMES, float(idx))
                ok, frame = cap.read()
                if ok and frame is not None:
                    probe_frames.append(frame)

        # Fallback for unindexed/VFR streams where CAP_PROP_FRAME_COUNT or random seek fails
        if len(probe_frames) < 2:
            probe_frames.clear()
            cap.release()
            cap = cv2.VideoCapture(video_path)
            if cap.isOpened():
                seq_idx = 0
                while len(probe_frames) < 4 and seq_idx < 120:
                    ok = cap.grab()
                    if not ok:
                        break
                    if seq_idx in (0, 20, 45, 75):
                        ret, frame = cap.retrieve()
                        if ret and frame is not None:
                            probe_frames.append(frame)
                    seq_idx += 1
    finally:
        cap.release()

    return detect_frames_orientation(probe_frames, cfg)


_FFMPEG_ROTATE_FILTERS = {
    90: "transpose=1,scale=trunc(iw/2)*2:trunc(ih/2)*2",
    270: "transpose=2,scale=trunc(iw/2)*2:trunc(ih/2)*2",
    180: "hflip,vflip,scale=trunc(iw/2)*2:trunc(ih/2)*2",
}


def _persist_rotated_video_opencv(
    video_path: str,
    tmp_path: str,
    rotation_code: int,
) -> bool:
    """Fallback pixel rotation writer when ffmpeg is unavailable."""
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        return False
    writer: Optional[cv2.VideoWriter] = None
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        if fps <= 0.1 or fps > 240.0:
            fps = 30.0
        ok, first = cap.read()
        if not ok or first is None:
            return False
        rotated_first = rotate_frame(first, rotation_code)
        h, w = rotated_first.shape[:2]
        writer = cv2.VideoWriter(tmp_path, cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
        if not writer.isOpened():
            return False
        writer.write(rotated_first)
        while True:
            ok, frame = cap.read()
            if not ok or frame is None:
                break
            writer.write(rotate_frame(frame, rotation_code))
        return True
    finally:
        cap.release()
        if writer is not None:
            writer.release()


def persist_rotated_video(
    video_path: str,
    rotation_deg: int,
    rotation_code: Optional[int],
) -> bool:
    """
    Physically rotate the stored video file on disk to upright orientation and atomically
    replace `video_path`, so web playback and future re-analyses always see upright frames.
    Uses ffmpeg (H.264/YUV420P + AAC + faststart) when installed, falling back to OpenCV.
    Returns True if `video_path` was replaced on disk, False otherwise (caller falls back to
    in-RAM rotation without failing analysis).
    """
    if rotation_deg not in _FFMPEG_ROTATE_FILTERS or rotation_code is None:
        return False

    base, ext = os.path.splitext(video_path)
    ext_lower = ext.lower() or ".mp4"
    tmp_path = f"{base}.orient_tmp_{os.getpid()}{ext_lower}"

    try:
        wrote_tmp = False
        ffmpeg_bin = shutil.which("ffmpeg")
        if ffmpeg_bin:
            vf = _FFMPEG_ROTATE_FILTERS[rotation_deg]
            cmd = [
                ffmpeg_bin,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                video_path,
                "-vf",
                vf,
                "-map",
                "0:v:0",
                "-map",
                "0:a?",
            ]
            if ext_lower == ".webm":
                cmd += ["-c:v", "libvpx", "-crf", "22", "-b:v", "2M", "-c:a", "libopus"]
            else:
                cmd += [
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    "21",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "128k",
                ]
                if ext_lower in (".mp4", ".m4v", ".mov"):
                    cmd += ["-movflags", "+faststart"]
            cmd += ["-metadata:s:v:0", "rotate=0", tmp_path]

            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
            if proc.returncode == 0 and os.path.isfile(tmp_path) and os.path.getsize(tmp_path) > 0:
                wrote_tmp = True
            else:
                logger.warning(
                    "ffmpeg rotation failed; trying OpenCV fallback",
                    extra={
                        "video_path": video_path,
                        "rotation_deg": rotation_deg,
                        "returncode": proc.returncode,
                        "stderr": (proc.stderr or "")[:400],
                    },
                )
                if os.path.exists(tmp_path):
                    os.remove(tmp_path)

        if not wrote_tmp:
            wrote_tmp = _persist_rotated_video_opencv(video_path, tmp_path, rotation_code)

        if not wrote_tmp or not os.path.isfile(tmp_path) or os.path.getsize(tmp_path) <= 0:
            return False

        try:
            os.chmod(tmp_path, 0o644)
        except OSError:
            pass
        os.replace(tmp_path, video_path)
        return True
    except Exception as exc:
        logger.warning(
            "failed to persist upright video to disk; continuing with in-RAM rotation",
            extra={
                "video_path": video_path,
                "rotation_deg": rotation_deg,
                "error": str(exc),
            },
        )
        return False
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


def analyze_video(
    session_id: str,
    video_path: str,
    sample_interval_ms: int = 200,
    roi_corners: Optional[Sequence[Tuple[float, float]]] = None,
    pipeline_cfg: Optional[PipelineConfig] = None,
    debug_dir: Optional[str] = None,
) -> AnalyzeResponse:
    if pipeline_cfg is None:
        pipeline_cfg = PipelineConfig()

    if not os.path.isfile(video_path):
        raise FileNotFoundError(f"video file does not exist: {video_path}")

    use_direct_fw_mode = roi_corners is None or len(roi_corners) != 4
    detected_rotation_deg = 0
    rotation_code: Optional[int] = None
    persisted_upright_video = False
    # Never rotate behind the scenes when user supplied manual ROI corners from the original video frame.
    if use_direct_fw_mode and pipeline_cfg.auto_orient:
        detected_rotation_deg, rotation_code = detect_video_orientation(video_path, pipeline_cfg)
        if detected_rotation_deg != 0 and rotation_code is not None:
            if pipeline_cfg.persist_oriented_video:
                persisted_upright_video = persist_rotated_video(
                    video_path,
                    detected_rotation_deg,
                    rotation_code,
                )
                if persisted_upright_video:
                    # Stored file on disk is now physically upright; read frames directly without re-rotating.
                    rotation_code = None
            logger.info(
                "auto-corrected video orientation",
                extra={
                    "session_id": session_id,
                    "detected_rotation_deg": detected_rotation_deg,
                    "persisted_upright_video": persisted_upright_video,
                },
            )

    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        raise ValueError(f"failed to open video stream: {video_path}")

    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        if fps <= 0.1 or fps > 240.0:
            fps = 30.0

        frame_interval_ms = 1000.0 / fps
        next_sample_ms = 0.0
        frame_index = 0

        active_corners: Optional[np.ndarray] = None
        active_fw_box: Optional[FlowWeightBox] = None
        prev_gray: Optional[np.ndarray] = None
        raw_times_ms: List[int] = []
        raw_weights: List[Optional[float]] = []
        raw_flows: List[Optional[float]] = []

        if debug_dir:
            os.makedirs(debug_dir, exist_ok=True)

        while True:
            grabbed = cap.grab()
            if not grabbed:
                break

            pos_ms = float(cap.get(cv2.CAP_PROP_POS_MSEC) or 0.0)
            pts_ms = pos_ms if pos_ms > 0.0 or frame_index == 0 else frame_index * frame_interval_ms

            if pts_ms + (frame_interval_ms * 0.4) >= next_sample_ms:
                ok, frame = cap.retrieve()
                if not ok or frame is None:
                    frame_index += 1
                    continue

                if rotation_code is not None:
                    frame = rotate_frame(frame, rotation_code)

                h, w = frame.shape[:2]

                if use_direct_fw_mode:
                    # Directly detect & re-anchor on the stacked Flow (top) + Weight (bottom)
                    # LED pair every sampled frame — ignores 00:00 timer & tracks handheld drift cleanly.
                    detected = detect_flow_weight_stack(frame, prev_box=active_fw_box)
                    if detected is not None:
                        active_fw_box = detected
                    elif active_fw_box is None:
                        # Global retry if first frame had temporary occlusion
                        detected = detect_flow_weight_stack(frame, prev_box=None)
                        if detected is not None:
                            active_fw_box = detected
                    else:
                        # Only accept a global re-lock when its Weight crop actually decodes
                        # a valid number, preventing jumps onto chrome reflections during flicker.
                        cand = detect_flow_weight_stack(frame, prev_box=None)
                        if cand is not None:
                            cwx1, cwy1, cwx2, cwy2 = cand.weight_box
                            if (
                                recognize_seven_seg_number(
                                    frame[cwy1:cwy2, cwx1:cwx2],
                                    decimal_places=1,
                                    cfg=pipeline_cfg.seven_seg,
                                )
                                is not None
                            ):
                                active_fw_box = cand

                    if active_fw_box is not None:
                        fx1, fy1, fx2, fy2 = active_fw_box.flow_box
                        wx1, wy1, wx2, wy2 = active_fw_box.weight_box
                        flow_crop = frame[fy1:fy2, fx1:fx2]
                        weight_crop = frame[wy1:wy2, wx1:wx2]
                        rectified = frame
                        used_flow_roi = (fx1 / float(w), fy1 / float(h), fx2 / float(w), fy2 / float(h))
                        used_weight_roi = (wx1 / float(w), wy1 / float(h), wx2 / float(w), wy2 / float(h))
                    else:
                        flow_crop = np.zeros((1, 1, 3), dtype=np.uint8)
                        weight_crop = np.zeros((1, 1, 3), dtype=np.uint8)
                        rectified = frame
                        used_flow_roi = (0.0, 0.0, 0.01, 0.01)
                        used_weight_roi = (0.0, 0.0, 0.01, 0.01)
                else:
                    curr_gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                    if active_corners is None:
                        active_corners = resolve_corners(roi_corners, w, h)
                        if active_corners is None:
                            active_corners = auto_detect_screen_corners(frame)
                    elif pipeline_cfg.enable_tracking and prev_gray is not None:
                        active_corners = _track_corners_translation(prev_gray, curr_gray, active_corners)
                    prev_gray = curr_gray

                    rectified = rectify_screen(frame, active_corners)
                    flow_crop, weight_crop, used_flow_roi, used_weight_roi = split_flow_and_weight_crops(
                        rectified,
                        pipeline_cfg,
                    )

                weight_val = recognize_seven_seg_number(
                    weight_crop,
                    decimal_places=1,
                    cfg=pipeline_cfg.seven_seg,
                )
                flow_val = recognize_seven_seg_number(
                    flow_crop,
                    decimal_places=1,
                    cfg=pipeline_cfg.seven_seg,
                )

                raw_times_ms.append(int(round(pts_ms)))
                raw_weights.append(weight_val)
                raw_flows.append(flow_val)

                if debug_dir and len(raw_times_ms) <= 40:
                    _save_debug_frame(
                        debug_dir,
                        len(raw_times_ms) - 1,
                        int(round(pts_ms)),
                        rectified,
                        used_flow_roi,
                        used_weight_roi,
                        weight_val,
                        flow_val,
                    )

                next_sample_ms = pts_ms + float(sample_interval_ms)

            frame_index += 1
    finally:
        cap.release()

    logger.info(
        "sampled video frames",
        extra={
            "session_id": session_id,
            "samples": len(raw_times_ms),
            "valid_weights": sum(1 for w in raw_weights if w is not None),
            "valid_flows": sum(1 for f in raw_flows if f is not None),
            "detected_rotation_deg": detected_rotation_deg,
        },
    )

    return clean_and_build_response(session_id, raw_times_ms, raw_weights, raw_flows)


def _save_debug_frame(
    debug_dir: str,
    idx: int,
    pts_ms: int,
    rectified: np.ndarray,
    flow_roi: Tuple[float, float, float, float],
    weight_roi: Tuple[float, float, float, float],
    weight_val: Optional[float],
    flow_val: Optional[float],
) -> None:
    vis = rectified.copy()
    h, w = vis.shape[:2]
    for color, box, label in (
        ((0, 215, 255), flow_roi, f"F:{flow_val}"),
        ((80, 255, 80), weight_roi, f"W:{weight_val}"),
    ):
        x1, y1, x2, y2 = (
            int(box[0] * w),
            int(box[1] * h),
            int(box[2] * w),
            int(box[3] * h),
        )
        cv2.rectangle(vis, (x1, y1), (x2, y2), color, 2)
        cv2.putText(vis, label, (x1 + 4, max(18, y1 + 18)), cv2.FONT_HERSHEY_SIMPLEX, 0.55, color, 1, cv2.LINE_AA)

    cv2.imwrite(os.path.join(debug_dir, f"frame_{idx:03d}_{pts_ms}ms.png"), vis)
