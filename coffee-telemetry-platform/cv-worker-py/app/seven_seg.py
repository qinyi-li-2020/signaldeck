from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np

# Classic 7-segment bitmask order: (a, b, c, d, e, f, g)
#    aaa
#   f   b
#    ggg
#   e   c
#    ddd
SEGMENT_PATTERNS: Dict[Tuple[int, int, int, int, int, int, int], int] = {
    (1, 1, 1, 1, 1, 1, 0): 0,
    (0, 1, 1, 0, 0, 0, 0): 1,
    (0, 0, 0, 0, 1, 1, 0): 1,
    (1, 1, 0, 1, 1, 0, 1): 2,
    (1, 1, 1, 1, 0, 0, 1): 3,
    (0, 1, 1, 0, 0, 1, 1): 4,
    (1, 0, 1, 1, 0, 1, 1): 5,
    (1, 0, 1, 1, 1, 1, 1): 6,
    (0, 0, 1, 1, 1, 1, 1): 6,  # Top-less 6 variant
    (1, 1, 1, 0, 0, 0, 0): 7,
    (1, 1, 1, 0, 0, 1, 0): 7,  # Hooked 7 variant
    (1, 1, 1, 1, 1, 1, 1): 8,
    (1, 1, 1, 1, 0, 1, 1): 9,
    (1, 1, 1, 0, 0, 1, 1): 9,  # Bottom-less 9 variant
}


@dataclass
class SevenSegConfig:
    v_thresh: int = 165
    max_saturation: int = 185
    seg_fill_thresh: float = 0.28
    min_digit_height_ratio: float = 0.28
    max_hamming_fallback: int = 1
    italic_shear: float = 0.14  # Corrects Timemore Basic 2 ~8 deg forward slant


def extract_led_mask(bgr_roi: np.ndarray, cfg: SevenSegConfig) -> np.ndarray:
    """
    Binarize bright LED strokes on a dark scale panel using HSV Value + local contrast.
    Robust to cool blue-white Timemore LEDs, mild glare, and varying phone exposure.
    """
    if bgr_roi is None or bgr_roi.size == 0:
        return np.zeros((1, 1), dtype=np.uint8)

    hsv = cv2.cvtColor(bgr_roi, cv2.COLOR_BGR2HSV)
    s_ch = hsv[:, :, 1]
    v_ch = hsv[:, :, 2]

    p99 = float(np.percentile(v_ch, 99))
    p25 = float(np.percentile(v_ch, 25))
    # Must have genuine bright LEDs above dark panel background
    if p99 < 110 or (p99 - p25) < 45:
        return np.zeros_like(v_ch, dtype=np.uint8)

    # Adaptive threshold sits cleanly between dark bezel background and bright LED core,
    # trimming LED bloom/halo so adjacent digits stay separated.
    dyn_thresh = max(cfg.v_thresh, int(p25 + (p99 - p25) * 0.58))
    dyn_thresh = min(dyn_thresh, max(100, int(p99 * 0.84)))

    mask = np.where((v_ch >= dyn_thresh) & (s_ch <= cfg.max_saturation), 255, 0).astype(np.uint8)

    # Remove single-pixel speckle noise only if ROI is reasonably large
    if mask.shape[0] >= 24 and mask.shape[1] >= 24:
        kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (2, 2))
        mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel)
    return mask


def deslant_mask(mask: np.ndarray, shear: float) -> np.ndarray:
    """Apply horizontal affine shear to straighten forward-slanted 7-segment LED digits."""
    if abs(shear) < 1e-3:
        return mask
    h, w = mask.shape[:2]
    # Shift top rows slightly left and bottom rows slightly right so forward-italic strokes stand upright.
    pad = int(round(abs(shear) * h)) + 2
    out_w = w + 2 * pad
    # x' = x + shear * (y - h/2) + pad
    tx = pad - shear * (h * 0.5)
    mat = np.array([[1.0, shear, tx], [0.0, 1.0, 0.0]], dtype=np.float32)
    warped = cv2.warpAffine(mask, mat, (out_w, h), flags=cv2.INTER_LINEAR, borderValue=0)
    _, binary = cv2.threshold(warped, 127, 255, cv2.THRESH_BINARY)
    return binary


def _estimate_slant_and_deslant(mask: np.ndarray, default_shear: float) -> np.ndarray:
    """
    Choose upright (0.0) or forward-deslanted (default_shear) based on which produces
    sharper vertical column projections (higher variance = straighter vertical strokes).
    This works seamlessly for both upright synthetic digits and ~8 deg slanted Basic 2 LEDs.
    """
    if abs(default_shear) < 1e-3:
        return mask
    best_mask = mask
    best_score = _vertical_sharpness(mask)
    for shear in (default_shear, default_shear * 0.65, default_shear * 1.35):
        cand = deslant_mask(mask, shear)
        score = _vertical_sharpness(cand)
        if score > best_score * 1.03:
            best_score = score
            best_mask = cand
    return best_mask


def _vertical_sharpness(mask: np.ndarray) -> float:
    col_sum = mask.astype(np.float32).sum(axis=0) / 255.0
    if col_sum.size == 0 or float(col_sum.max()) <= 0:
        return 0.0
    # Mean squared column density rewards tall aligned vertical strokes
    return float(np.mean(col_sum * col_sum))


def _remove_decimal_dots(mask: np.ndarray, row_y1: int, row_y2: int) -> np.ndarray:
    """Strip tiny decimal-point blobs near the bottom of the digit row before digit segmentation."""
    row_h = max(1, row_y2 - row_y1)
    cleaned = mask.copy()
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(cleaned, connectivity=8)
    for lbl in range(1, num_labels):
        x = int(stats[lbl, cv2.CC_STAT_LEFT])
        y = int(stats[lbl, cv2.CC_STAT_TOP])
        w = int(stats[lbl, cv2.CC_STAT_WIDTH])
        h = int(stats[lbl, cv2.CC_STAT_HEIGHT])
        area = int(stats[lbl, cv2.CC_STAT_AREA])
        rel_cy = ((y + h * 0.5) - row_y1) / float(row_h)
        aspect = w / float(max(h, 1))

        # Remove tiny noise specks
        if area < max(4, int(row_h * row_h * 0.003)):
            cleaned[labels == lbl] = 0
            continue
        # Remove small square-ish decimal dot near the bottom baseline
        if h <= row_h * 0.24 and w <= row_h * 0.26 and 0.4 <= aspect <= 2.0 and rel_cy >= 0.65:
            cleaned[labels == lbl] = 0
            continue
    return cleaned


def _segment_digits_by_projection(
    clean_mask: np.ndarray,
    row_y1: int,
    row_y2: int,
) -> List[Tuple[int, int, int, int, bool]]:
    """
    Segment a single numeric row into ordered bounding boxes (x1, y1, x2, y2, is_minus).
    Uses a small horizontal bridge only to unite disconnected segments of the SAME digit
    (e.g. physical dark gaps between f/g/b in '4' or a/b/c in '7' or b/c in '1') while
    preserving the wider inter-digit gaps.
    """
    row_h = max(1, row_y2 - row_y1)
    band = clean_mask[row_y1:row_y2, :]
    if band.size == 0 or np.count_nonzero(band) == 0:
        return []

    # Bridge tiny intra-digit horizontal gaps (~7% of digit height, e.g. 2-3px for 36px digit)
    # and vertical gaps between stacked b/c or f/e segments (~18% of digit height).
    kh = max(1, min(4, int(round(row_h * 0.075))))
    kv = max(3, int(round(row_h * 0.18)))

    bridged = cv2.morphologyEx(band, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (1, kv)))
    if kh >= 2:
        bridged = cv2.morphologyEx(bridged, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (kh, 1)))

    # Column projection on the lightly bridged band finds digit horizontal spans cleanly
    col_active = (bridged.sum(axis=0) > 0).astype(np.uint8)
    raw_spans: List[Tuple[int, int]] = []
    in_span = False
    start_x = 0
    for x, active in enumerate(col_active):
        if active and not in_span:
            in_span = True
            start_x = x
        elif not active and in_span:
            in_span = False
            raw_spans.append((start_x, x))
    if in_span:
        raw_spans.append((start_x, len(col_active)))

    # Merge any tiny residual 1-2px split inside a single wide digit (e.g. very thin '4' or '0')
    # ONLY if merging keeps the digit width <= 0.72 * row_h AND gap <= max(2, row_h * 0.08).
    max_single_w = max(12, int(round(row_h * 0.74)))
    max_intra_gap = max(2, int(round(row_h * 0.08)))
    spans: List[List[int]] = []
    for x1, x2 in raw_spans:
        if not spans:
            spans.append([x1, x2])
            continue
        prev = spans[-1]
        gap = x1 - prev[1]
        combined_w = x2 - prev[0]
        # Check if previous or current piece is a partial segment (short vertically)
        prev_sub = band[:, prev[0] : prev[1]]
        curr_sub = band[:, x1:x2]
        prev_ys = np.where(prev_sub.sum(axis=1) > 0)[0]
        curr_ys = np.where(curr_sub.sum(axis=1) > 0)[0]
        prev_h = int(prev_ys[-1] - prev_ys[0] + 1) if prev_ys.size > 0 else 0
        curr_h = int(curr_ys[-1] - curr_ys[0] + 1) if curr_ys.size > 0 else 0

        if gap <= max_intra_gap and combined_w <= max_single_w and (prev_h < row_h * 0.78 or curr_h < row_h * 0.78 or (prev[1] - prev[0]) < row_h * 0.28):
            prev[1] = x2
        else:
            spans.append([x1, x2])

    results: List[Tuple[int, int, int, int, bool]] = []
    for x1, x2 in spans:
        sub = band[:, x1:x2]
        ys = np.where(sub.sum(axis=1) > 0)[0]
        if ys.size == 0:
            continue
        sub_y1 = int(ys[0])
        sub_y2 = int(ys[-1]) + 1
        sub_h = sub_y2 - sub_y1
        sub_w = x2 - x1
        rel_cy = (sub_y1 + sub_y2) * 0.5 / float(row_h)

        # Detect leading minus sign: flat horizontal bar centered vertically
        if not results and sub_h <= row_h * 0.30 and (sub_w / float(max(sub_h, 1))) >= 1.5 and 0.30 <= rel_cy <= 0.70:
            results.append((x1, row_y1 + sub_y1, x2, row_y1 + sub_y2, True))
            continue

        # Ignore tiny stray artifacts that don't span a real digit height
        if sub_h < row_h * 0.50:
            continue

        # If a wide blob somehow glued two adjacent digits together (> 0.92 * row_h), split at the
        # minimum-ink vertical column near the center.
        if sub_w > row_h * 0.92:
            split_boxes = _split_glued_digits(band, x1, x2, row_y1, row_h)
            results.extend(split_boxes)
        else:
            # Always use the shared row vertical bounds [row_y1, row_y2] so digits missing
            # top/bottom bars (like '4', '7', '1') keep exact vertical alignment!
            results.append((x1, row_y1, x2, row_y2, False))

    return results


def _split_glued_digits(
    band: np.ndarray,
    x1: int,
    x2: int,
    row_y1: int,
    row_h: int,
) -> List[Tuple[int, int, int, int, bool]]:
    sub = band[:, x1:x2]
    w = x2 - x1
    col_sum = sub.sum(axis=0)
    lo = max(1, int(w * 0.30))
    hi = min(w - 1, int(w * 0.70))
    if hi <= lo:
        return [(x1, row_y1, x2, row_y1 + row_h, False)]
    split_rel = lo + int(np.argmin(col_sum[lo:hi]))
    mid_x = x1 + split_rel
    out: List[Tuple[int, int, int, int, bool]] = []
    for a, b in ((x1, mid_x), (mid_x, x2)):
        part = band[:, a:b]
        xs = np.where(part.sum(axis=0) > 0)[0]
        if xs.size == 0:
            continue
        nx1 = a + int(xs[0])
        nx2 = a + int(xs[-1]) + 1
        if (nx2 - nx1) > row_h * 0.92 and (nx2 - nx1) < w:
            out.extend(_split_glued_digits(band, nx1, nx2, row_y1, row_h))
        else:
            out.append((nx1, row_y1, nx2, row_y1 + row_h, False))
    return out


def _classify_digit_crop(crop: np.ndarray, cfg: SevenSegConfig) -> Optional[int]:
    h, w = crop.shape[:2]
    if h < 8 or w < 2:
        return None

    # Trim a protruding bottom-right decimal dot fused onto a digit (e.g. '7.' in '7.5' / '27.5').
    # No real 7-segment digit has rightmost columns containing ink ONLY in the bottom 24% of height.
    if h >= 14 and w >= 8:
        split_y = max(1, int(round(h * 0.76)))
        upper_cols = np.where(crop[:split_y, :].sum(axis=0) > 0)[0]
        if upper_cols.size > 0:
            upper_x2 = int(upper_cols[-1]) + 1
            protrusion = w - upper_x2
            if 1 <= protrusion <= max(2, int(round(w * 0.38))):
                if np.count_nonzero(crop[split_y:, upper_x2:]) > 0:
                    crop = crop[:, :upper_x2]
                    h, w = crop.shape[:2]
                    if w < 2:
                        return None

    # A narrow tall stroke on a 7-segment display is '1' (only b & c segments lit).
    if (w / float(h)) < 0.34:
        # Confirm both upper and lower halves have ink (rules out random vertical sliver)
        top_fill = float(np.count_nonzero(crop[: h // 2, :])) / float(max(1, (h // 2) * w))
        bot_fill = float(np.count_nonzero(crop[h // 2 :, :])) / float(max(1, (h - h // 2) * w))
        return 1 if (top_fill > 0.18 and bot_fill > 0.18) else None

    # Normalize to canonical upright 40x70 geometry for deterministic segment probing.
    norm_w, norm_h = 40, 70
    resized = cv2.resize(crop, (norm_w, norm_h), interpolation=cv2.INTER_AREA)
    _, binary = cv2.threshold(resized, 90, 255, cv2.THRESH_BINARY)

    # Probe boxes (y1, y2, x1, x2) in normalized 40x70 coordinates:
    # Horizontal bars (a, d, g) stay inside x=11..27 so they never pick up vertical bleed from b/c (28..40).
    probes = [
        (0, 12, 11, 27),     # a: top horizontal
        (10, 33, 28, 40),    # b: upper-right vertical
        (37, 60, 28, 40),    # c: lower-right vertical
        (58, 70, 11, 27),    # d: bottom horizontal
        (37, 60, 0, 12),     # e: lower-left vertical
        (10, 33, 0, 12),     # f: upper-left vertical
        (29, 41, 11, 27),    # g: middle horizontal
    ]

    ratios = []
    bits = []
    for y1, y2, x1, x2 in probes:
        region = binary[y1:y2, x1:x2]
        ratio = float(np.count_nonzero(region)) / float(region.size)
        ratios.append(ratio)
        bits.append(1 if ratio >= cfg.seg_fill_thresh else 0)

    pattern = tuple(bits)
    if pattern in SEGMENT_PATTERNS:
        return SEGMENT_PATTERNS[pattern]

    # Nearest-neighbor fallback within small Hamming distance using signed margin around seg_fill_thresh
    thresh = cfg.seg_fill_thresh
    best_digit: Optional[int] = None
    best_dist = cfg.max_hamming_fallback + 1
    best_score = -1e9
    for ref_pat, digit in SEGMENT_PATTERNS.items():
        dist = sum(1 for a, b in zip(pattern, ref_pat) if a != b)
        if dist < best_dist:
            best_dist = dist
            best_digit = digit
            best_score = sum((r - thresh) if b == 1 else (thresh - r) for r, b in zip(ratios, ref_pat))
        elif dist == best_dist and dist <= cfg.max_hamming_fallback:
            score = sum((r - thresh) if b == 1 else (thresh - r) for r, b in zip(ratios, ref_pat))
            if score > best_score:
                best_score = score
                best_digit = digit

    return best_digit


def recognize_seven_seg_number(
    bgr_roi: np.ndarray,
    decimal_places: int = 1,
    cfg: Optional[SevenSegConfig] = None,
) -> Optional[float]:
    """
    Recognize a fixed-decimal 7-segment LED readout (e.g. '240.5' or '-0.2') from a BGR crop.
    Uses fixed decimal scaling (integer / 10**decimal_places) to prevent 10x jumps if the
    tiny decimal dot is missed or blurred.
    """
    if cfg is None:
        cfg = SevenSegConfig()

    mask = extract_led_mask(bgr_roi, cfg)
    roi_h, roi_w = mask.shape[:2]
    if roi_h < 10 or roi_w < 10 or np.count_nonzero(mask) < 12:
        return None

    # Straighten slanted Timemore Basic 2 digits while keeping upright digits upright
    upright = _estimate_slant_and_deslant(mask, cfg.italic_shear)

    # Find vertical row extent of the LED digits (ignoring stray edge pixels)
    row_profile = upright.sum(axis=1) / 255.0
    active_rows = np.where(row_profile >= 2.0)[0]
    if active_rows.size < max(8, int(roi_h * cfg.min_digit_height_ratio)):
        return None

    row_y1 = int(active_rows[0])
    row_y2 = int(active_rows[-1]) + 1
    row_h = row_y2 - row_y1
    if row_h < max(8, int(roi_h * cfg.min_digit_height_ratio)):
        return None

    cleaned = _remove_decimal_dots(upright, row_y1, row_y2)

    # Re-tighten vertical bounds after decimal dot removal
    row_profile2 = cleaned[row_y1:row_y2, :].sum(axis=1) / 255.0
    active2 = np.where(row_profile2 >= 1.0)[0]
    if active2.size < 8:
        return None
    row_y2 = row_y1 + int(active2[-1]) + 1
    row_y1 = row_y1 + int(active2[0])

    boxes = _segment_digits_by_projection(cleaned, row_y1, row_y2)
    if not boxes:
        return None

    is_negative = False
    digits: List[int] = []
    for x1, y1, x2, y2, is_minus in boxes:
        if is_minus:
            is_negative = True
            continue
        crop = cleaned[y1:y2, x1:x2]
        digit = _classify_digit_crop(crop, cfg)
        if digit is None:
            return None
        digits.append(digit)

    if not digits:
        return None

    # A 1-decimal Basic 2 readout always has at least 2 digits (e.g. '0.0' -> [0, 0])
    if decimal_places >= 1 and len(digits) < decimal_places + 1:
        return None

    raw_int = 0
    for d in digits:
        raw_int = raw_int * 10 + d

    value = raw_int / float(10**decimal_places)
    if is_negative:
        value = -value
    return round(value, decimal_places)
