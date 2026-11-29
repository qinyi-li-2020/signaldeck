import { useEffect, useRef, useState } from 'react';
import type { BrewCurvePoint, ThemeMode } from '../types/telemetry';

interface CoffeeCanvasProps {
  points: BrewCurvePoint[];
  theme: ThemeMode;
  onHoverPoint: (point: BrewCurvePoint | null) => void;
}

export function CoffeeCanvas({ points, theme, onHoverPoint }: CoffeeCanvasProps) {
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
    const flowColor = styles.getPropertyValue('--accent-coffee').trim() || '#f59e0b';
    const weightColor = styles.getPropertyValue('--accent-weight').trim() || '#e7d7c1';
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

    if (points.length < 2) return;

    const maxFlow = Math.max(2.5, ...points.map((p) => p.flow_rate_gps)) * 1.1;
    const maxWeight = Math.max(20, ...points.map((p) => p.weight_g)) * 1.1;
    const maxMs = Math.max(1000, points[points.length - 1].elapsed_ms);

    const xFor = (p: BrewCurvePoint) => padL + (p.elapsed_ms / maxMs) * plotW;
    const yFlow = (v: number) => padT + plotH - (Math.max(0, v) / maxFlow) * plotH;
    const yWeight = (v: number) => padT + plotH - (Math.max(0, v) / maxWeight) * plotH;

    // Flow area gradient
    const grad = ctx.createLinearGradient(0, padT, 0, h - padB);
    grad.addColorStop(0, theme === 'dark' ? 'rgba(245, 158, 11, 0.25)' : 'rgba(217, 119, 6, 0.18)');
    grad.addColorStop(1, 'rgba(245, 158, 11, 0.0)');

    ctx.beginPath();
    points.forEach((p, i) => {
      const x = xFor(p);
      const y = yFlow(p.flow_rate_gps);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.lineTo(xFor(points[points.length - 1]), h - padB);
    ctx.lineTo(xFor(points[0]), h - padB);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Weight curve (dashed smooth line)
    ctx.save();
    ctx.beginPath();
    points.forEach((p, i) => {
      const x = xFor(p);
      const y = yWeight(p.weight_g);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = weightColor;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.restore();

    // Flow curve
    ctx.beginPath();
    points.forEach((p, i) => {
      const x = xFor(p);
      const y = yFlow(p.flow_rate_gps);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = flowColor;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Bottom time ticks
    ctx.fillStyle = textMuted;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    const totalSec = maxMs / 1000;
    [0, 1 / 3, 2 / 3, 1].forEach((frac) => {
      const label = `${(totalSec * frac).toFixed(frac === 1 ? 1 : 0)}s`;
      const tx = padL + frac * Math.max(0, plotW - 30);
      ctx.fillText(label, tx, h - 4);
    });

    // Hover crosshair
    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < points.length) {
      const p = points[hoverIdx];
      const hx = xFor(p);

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
      ctx.arc(hx, yFlow(p.flow_rate_gps), 4, 0, Math.PI * 2);
      ctx.fillStyle = bgSurface;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = flowColor;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(hx, yWeight(p.weight_g), 3.5, 0, Math.PI * 2);
      ctx.fillStyle = weightColor;
      ctx.fill();
    }
  }, [points, theme, hoverIdx, resizeTick]);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (points.length < 2 || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - 8) / Math.max(1, rect.width - 16)));
    const idx = Math.round(ratio * (points.length - 1));
    setHoverIdx(idx);
    onHoverPoint(points[idx]);
  };

  const handleMouseLeave = () => {
    setHoverIdx(null);
    onHoverPoint(null);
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
