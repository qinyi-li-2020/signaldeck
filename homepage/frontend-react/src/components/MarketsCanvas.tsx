import { useEffect, useRef, useState } from 'react';
import type { MarketBar, ThemeMode } from '../types/telemetry';

interface MarketsCanvasProps {
  bars: MarketBar[];
  theme: ThemeMode;
  onHoverPoint: (bar: MarketBar | null, indexFromEnd: number | null) => void;
}

export function MarketsCanvas({ bars, theme, onHoverPoint }: MarketsCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [resizeTick, setResizeTick] = useState(0);

  useEffect(() => {
    const onResize = () => setResizeTick((n) => n + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const w = rect.width;
    const h = rect.height;
    const padL = 8;
    const padR = 8;
    const padT = 26;
    const padB = 18;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const styles = getComputedStyle(document.documentElement);
    const accent = styles.getPropertyValue('--accent-markets').trim() || '#38bdf8';
    const gridColor = styles.getPropertyValue('--border-hairline').trim() || '#222632';
    const textMuted = styles.getPropertyValue('--text-muted').trim() || '#687082';
    const bgSurface = styles.getPropertyValue('--bg-surface').trim() || '#11131a';

    // Subtle horizontal grid
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    for (let g = 0; g <= 3; g++) {
      const y = padT + (plotH / 3) * g;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
    }

    if (bars.length < 2) return;

    const prices = bars.map((b) => b.close);
    const rawMin = Math.min(...prices);
    const rawMax = Math.max(...prices);
    const pad = Math.max((rawMax - rawMin) * 0.14, rawMax * 0.0004, 1);
    const minP = rawMin - pad;
    const maxP = rawMax + pad;
    const range = Math.max(1e-6, maxP - minP);

    const xFor = (i: number) => padL + (i / (bars.length - 1)) * plotW;
    const yFor = (val: number) => padT + plotH - ((val - minP) / range) * plotH;

    // Area fill gradient
    const grad = ctx.createLinearGradient(0, padT, 0, h - padB);
    grad.addColorStop(0, theme === 'dark' ? 'rgba(56, 189, 248, 0.24)' : 'rgba(2, 132, 199, 0.18)');
    grad.addColorStop(1, 'rgba(56, 189, 248, 0.0)');

    ctx.beginPath();
    bars.forEach((b, i) => {
      const x = xFor(i);
      const y = yFor(b.close);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.lineTo(xFor(bars.length - 1), h - padB);
    ctx.lineTo(xFor(0), h - padB);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Main price curve
    ctx.beginPath();
    bars.forEach((b, i) => {
      const x = xFor(i);
      const y = yFor(b.close);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.75;
    ctx.stroke();

    // Live endpoint dot
    const lastIdx = bars.length - 1;
    ctx.beginPath();
    ctx.arc(xFor(lastIdx), yFor(bars[lastIdx].close), 3, 0, Math.PI * 2);
    ctx.fillStyle = accent;
    ctx.fill();

    // Hover crosshair
    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < bars.length) {
      const hx = xFor(hoverIdx);
      const hy = yFor(bars[hoverIdx].close);

      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = textMuted;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, padT - 4);
      ctx.lineTo(hx, h - padB);
      ctx.stroke();
      ctx.restore();

      ctx.beginPath();
      ctx.arc(hx, hy, 4, 0, Math.PI * 2);
      ctx.fillStyle = bgSurface;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = accent;
      ctx.stroke();
    }
  }, [bars, theme, hoverIdx, resizeTick]);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (bars.length < 2 || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - 8) / Math.max(1, rect.width - 16)));
    const idx = Math.round(ratio * (bars.length - 1));
    setHoverIdx(idx);
    onHoverPoint(bars[idx], bars.length - 1 - idx);
  };

  const handleMouseLeave = () => {
    setHoverIdx(null);
    onHoverPoint(null, null);
  };

  return (
    <canvas
      ref={canvasRef}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      className="w-full h-full block cursor-crosshair"
    />
  );
}
