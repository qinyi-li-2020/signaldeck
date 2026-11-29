import React, { useEffect, useRef, useState } from 'react';
import { Crosshair, RefreshCw } from 'lucide-react';
import { BrewSession, getVideoStreamUrl, reanalyzeBrew, RoiCorner } from '../api/brews';
import { useI18n } from '../i18n/I18nContext';
import { RoiCornerPicker } from './RoiCornerPicker';

interface VideoPlayerPanelProps {
  session: BrewSession;
  canEdit?: boolean;
  onReanalyzed: (updated: BrewSession) => void;
  onPlaybackUpdate?: (currentTimeSec: number, durationSec: number) => void;
  seekRequest?: { timeSec: number; seq: number } | null;
}

export const VideoPlayerPanel: React.FC<VideoPlayerPanelProps> = ({
  session,
  canEdit = false,
  onReanalyzed,
  onPlaybackUpdate,
  seekRequest,
}) => {
  const { t } = useI18n();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const onPlaybackRef = useRef(onPlaybackUpdate);
  onPlaybackRef.current = onPlaybackUpdate;

  const [calibrating, setCalibrating] = useState(false);
  const [corners, setCorners] = useState<RoiCorner[] | null>(
    session.summary?.roi_corners && session.summary.roi_corners.length === 4
      ? session.summary.roi_corners
      : null
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const videoVersion = session.updated_at || session.status;
  const videoUrl = getVideoStreamUrl(session.id, videoVersion);

  // Smooth ~30fps tracker loop while video is actively playing
  const stopRaf = () => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  const emitNow = () => {
    const v = videoRef.current;
    if (!v || !onPlaybackRef.current) return;
    onPlaybackRef.current(v.currentTime || 0, Number.isFinite(v.duration) ? v.duration : 0);
  };

  const startRaf = () => {
    stopRaf();
    let lastEmit = 0;
    const tick = (now: number) => {
      const v = videoRef.current;
      if (!v || v.paused || v.ended) {
        stopRaf();
        return;
      }
      if (now - lastEmit >= 33) {
        lastEmit = now;
        emitNow();
      }
      rafRef.current = window.requestAnimationFrame(tick);
    };
    rafRef.current = window.requestAnimationFrame(tick);
  };

  useEffect(() => {
    return () => stopRaf();
  }, [session.id, calibrating]);

  // Handle click-on-chart seek requests
  useEffect(() => {
    if (!seekRequest || calibrating) return;
    const v = videoRef.current;
    if (!v) return;
    const clamped =
      Number.isFinite(v.duration) && v.duration > 0
        ? Math.max(0, Math.min(v.duration, seekRequest.timeSec))
        : Math.max(0, seekRequest.timeSec);
    v.currentTime = clamped;
    emitNow();
  }, [seekRequest, calibrating]);

  const handleReanalyze = async (nextCorners: RoiCorner[] | null) => {
    setSubmitting(true);
    setError(null);
    try {
      const res = await reanalyzeBrew(session.id, nextCorners);
      onReanalyzed(res.session);
      setCalibrating(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-3 rounded-2xl border border-stone-200 bg-white p-4 shadow-sm dark:border-espresso-700 dark:bg-espresso-900">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-stone-500 dark:text-stone-400">{t('videoOnDemandNote')}</span>
        {canEdit && (
          <button
            type="button"
            onClick={() => setCalibrating((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-xs font-medium text-amber-700 hover:bg-stone-100 dark:border-espresso-700 dark:bg-espresso-850 dark:text-amber-300 dark:hover:bg-espresso-800"
          >
            <Crosshair className="h-3.5 w-3.5" />
            {t('recalibrateRoi')}
          </button>
        )}
      </div>

      {calibrating && canEdit ? (
        <div className="space-y-3">
          <RoiCornerPicker
            videoUrl={videoUrl}
            initialCorners={corners}
            onChange={setCorners}
          />
          {error && (
            <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200">
              {error}
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleReanalyze(null)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-stone-50 px-3.5 py-2 text-xs font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50 dark:border-espresso-700 dark:bg-espresso-850 dark:text-stone-200 dark:hover:bg-espresso-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('reanalyzeAuto')}
            </button>
            <button
              type="button"
              disabled={submitting || !corners || corners.length !== 4}
              onClick={() => handleReanalyze(corners)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-espresso-950 hover:bg-amber-400 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${submitting ? 'animate-spin' : ''}`} />
              {t('reanalyzeSubmit')}
            </button>
          </div>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-stone-200 bg-black dark:border-espresso-800">
          <video
            ref={videoRef}
            key={`${session.id}-${videoVersion}`}
            controls
            preload="metadata"
            src={videoUrl}
            onLoadedMetadata={emitNow}
            onTimeUpdate={emitNow}
            onSeeked={emitNow}
            onPlay={startRaf}
            onPause={() => {
              stopRaf();
              emitNow();
            }}
            onEnded={() => {
              stopRaf();
              emitNow();
            }}
            className="max-h-[420px] w-full"
          />
        </div>
      )}
    </div>
  );
};
