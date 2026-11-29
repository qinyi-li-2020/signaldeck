import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { RoiCorner } from '../api/brews';
import { useI18n } from '../i18n/I18nContext';

interface RoiCornerPickerProps {
  videoUrl: string;
  initialCorners?: RoiCorner[] | null;
  onChange: (corners: RoiCorner[] | null) => void;
}

const HANDLE_RADIUS = 10;

export const RoiCornerPicker: React.FC<RoiCornerPickerProps> = ({
  videoUrl,
  initialCorners,
  onChange,
}) => {
  const { t } = useI18n();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [corners, setCorners] = useState<RoiCorner[]>(
    initialCorners && initialCorners.length === 4 ? initialCorners : []
  );
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const [duration, setDuration] = useState<number>(0);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [loadError, setLoadError] = useState<boolean>(false);
  const [frameReady, setFrameReady] = useState<boolean>(false);

  const cornerLabels = [t('cornerTL'), t('cornerTR'), t('cornerBR'), t('cornerBL')];

  const drawFrameAndOverlay = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || video.videoWidth === 0 || video.videoHeight === 0) return;

    const maxW = 720;
    const scale = Math.min(1, maxW / video.videoWidth);
    const cw = Math.round(video.videoWidth * scale);
    const ch = Math.round(video.videoHeight * scale);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, cw, ch);

    if (corners.length > 0) {
      const pxPts = corners.map(([nx, ny]) => [nx * cw, ny * ch] as const);

      if (pxPts.length >= 2) {
        ctx.beginPath();
        ctx.moveTo(pxPts[0][0], pxPts[0][1]);
        for (let i = 1; i < pxPts.length; i++) {
          ctx.lineTo(pxPts[i][0], pxPts[i][1]);
        }
        if (pxPts.length === 4) {
          ctx.closePath();
          ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
          ctx.fill();
        }
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      pxPts.forEach(([px, py], idx) => {
        ctx.beginPath();
        ctx.arc(px, py, HANDLE_RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = draggingIdx === idx ? '#38bdf8' : '#f59e0b';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#0d0c0b';
        ctx.stroke();

        ctx.fillStyle = '#0d0c0b';
        ctx.font = 'bold 10px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(idx + 1), px, py);

        ctx.fillStyle = '#fef3c7';
        ctx.font = '600 11px sans-serif';
        ctx.fillText(cornerLabels[idx] ?? '', px, py - 15);
      });
    }
  }, [corners, draggingIdx, cornerLabels]);

  useEffect(() => {
    if (frameReady) {
      drawFrameAndOverlay();
    }
  }, [frameReady, drawFrameAndOverlay]);

  useEffect(() => {
    onChange(corners.length === 4 ? corners : null);
  }, [corners, onChange]);

  const getNormalizedCoords = (evt: React.PointerEvent<HTMLCanvasElement>): RoiCorner | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const nx = Math.max(0, Math.min(1, (evt.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (evt.clientY - rect.top) / rect.height));
    return [Number(nx.toFixed(4)), Number(ny.toFixed(4))];
  };

  const handlePointerDown = (evt: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const pt = getNormalizedCoords(evt);
    if (!pt) return;

    const rect = canvas.getBoundingClientRect();
    const clickX = pt[0] * rect.width;
    const clickY = pt[1] * rect.height;

    for (let i = 0; i < corners.length; i++) {
      const cx = corners[i][0] * rect.width;
      const cy = corners[i][1] * rect.height;
      const dist = Math.hypot(clickX - cx, clickY - cy);
      if (dist <= HANDLE_RADIUS + 8) {
        setDraggingIdx(i);
        canvas.setPointerCapture(evt.pointerId);
        return;
      }
    }

    if (corners.length < 4) {
      setCorners((prev) => [...prev, pt]);
    }
  };

  const handlePointerMove = (evt: React.PointerEvent<HTMLCanvasElement>) => {
    if (draggingIdx === null) return;
    const pt = getNormalizedCoords(evt);
    if (!pt) return;
    setCorners((prev) => prev.map((c, idx) => (idx === draggingIdx ? pt : c)));
  };

  const handlePointerUp = (evt: React.PointerEvent<HTMLCanvasElement>) => {
    if (draggingIdx !== null) {
      setDraggingIdx(null);
      try {
        canvasRef.current?.releasePointerCapture(evt.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const handleSeek = (nextTime: number) => {
    const video = videoRef.current;
    if (!video) return;
    setCurrentTime(nextTime);
    video.currentTime = nextTime;
  };

  return (
    <div className="space-y-3 rounded-xl border border-stone-200 bg-stone-50 p-3 dark:border-espresso-700 dark:bg-espresso-950/70">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-600 dark:text-stone-300">
        <p className="leading-relaxed text-stone-600 dark:text-stone-400">{t('roiInstruction')}</p>
        <div className="flex items-center gap-2">
          <span
            className={`rounded-full px-2.5 py-0.5 font-medium ${
              corners.length === 4
                ? 'border border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700/60 dark:bg-emerald-950 dark:text-emerald-300'
                : 'border border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700/50 dark:bg-amber-950/70 dark:text-amber-300'
            }`}
          >
            {corners.length === 4
              ? t('roiReady')
              : t('roiRemaining', { count: 4 - corners.length })}
          </span>
          {corners.length > 0 && (
            <button
              type="button"
              onClick={() => setCorners([])}
              className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs text-stone-700 hover:bg-stone-100 dark:border-espresso-700 dark:bg-espresso-850 dark:text-stone-300 dark:hover:bg-espresso-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t('roiResetAuto')}
            </button>
          )}
        </div>
      </div>

      <video
        ref={videoRef}
        src={videoUrl}
        muted
        playsInline
        preload="auto"
        className="hidden"
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          setDuration(v.duration || 0);
          setLoadError(false);
          v.currentTime = Math.min(1, (v.duration || 0) * 0.15);
        }}
        onSeeked={() => {
          setFrameReady(true);
          drawFrameAndOverlay();
        }}
        onLoadedData={() => {
          setFrameReady(true);
          drawFrameAndOverlay();
        }}
        onError={() => setLoadError(true)}
      />

      {loadError ? (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
          {t('roiLoadError')}
        </div>
      ) : (
        <>
          <div className="relative flex justify-center overflow-hidden rounded-lg border border-stone-300 bg-black dark:border-espresso-700">
            <canvas
              ref={canvasRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              className="max-h-72 w-auto max-w-full cursor-crosshair touch-none select-none"
            />
          </div>

          {duration > 0 && (
            <div className="flex items-center gap-3 text-xs text-stone-500 dark:text-stone-400">
              <span className="shrink-0">{t('roiSeekFrame')}</span>
              <input
                type="range"
                min={0}
                max={duration}
                step={0.1}
                value={currentTime}
                onChange={(e) => handleSeek(Number(e.target.value))}
                className="w-full accent-amber-500"
              />
              <span className="w-14 text-right font-mono text-stone-700 dark:text-stone-300">
                {currentTime.toFixed(1)}s
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
};
