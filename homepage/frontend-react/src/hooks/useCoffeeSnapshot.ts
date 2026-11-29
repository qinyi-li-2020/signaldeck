import { useEffect, useState } from 'react';
import {
  fetchBrewDetail,
  fetchCoffeeBeansCount,
  fetchCoffeeHealth,
  fetchRecentBrews,
} from '../api/telemetry';
import type { BrewCurvePoint, BrewSession, CoffeeHealthResponse } from '../types/telemetry';

export interface CoffeeSnapshotState {
  loading: boolean;
  healthy: boolean | null;
  health: CoffeeHealthResponse | null;
  latestSession: BrewSession | null;
  points: BrewCurvePoint[];
  totalShots: number;
  totalBeans: number;
}

export function useCoffeeSnapshot(): CoffeeSnapshotState {
  const [state, setState] = useState<CoffeeSnapshotState>({
    loading: true,
    healthy: null,
    health: null,
    latestSession: null,
    points: [],
    totalShots: 0,
    totalBeans: 0,
  });

  useEffect(() => {
    let disposed = false;

    const load = async () => {
      try {
        const [health, listRes, beansCount] = await Promise.all([
          fetchCoffeeHealth().catch(() => null),
          fetchRecentBrews(20, 0),
          fetchCoffeeBeansCount().catch(() => 0),
        ]);

        if (disposed) return;

        const completed =
          listRes.items.find((item) => item.status === 'completed') ?? listRes.items[0] ?? null;

        let points: BrewCurvePoint[] = [];
        let session = completed;

        if (completed) {
          try {
            const detail = await fetchBrewDetail(completed.id);
            if (!disposed) {
              session = detail.session ?? completed;
              points = detail.points ?? [];
            }
          } catch {
            // keep summary even if curve detail fetch fails
          }
        }

        if (disposed) return;
        setState({
          loading: false,
          healthy: health ? health.status === 'ok' : true,
          health,
          latestSession: session,
          points,
          totalShots: listRes.total ?? listRes.items.length,
          totalBeans: beansCount,
        });
      } catch {
        if (!disposed) {
          setState((prev) => ({
            ...prev,
            loading: false,
            healthy: false,
          }));
        }
      }
    };

    void load();
    const timer = window.setInterval(() => {
      void load();
    }, 60000);

    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, []);

  return state;
}
