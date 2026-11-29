export type BrewStatus = 'queued' | 'processing' | 'completed' | 'failed';

export type RoiCorner = [number, number];

export type RoastLevel =
  | 'extra-light'
  | 'light'
  | 'medium-light'
  | 'medium'
  | 'medium-dark'
  | 'dark'
  | 'extra-dark';

export const ROAST_LEVELS: RoastLevel[] = [
  'extra-light',
  'light',
  'medium-light',
  'medium',
  'medium-dark',
  'dark',
  'extra-dark',
];

export const GRINDER_OPTIONS = [
  { value: 'MAVO Phantox Pro', labelZh: 'MAVO Phantox Pro (MAVO幻刺Pro)', labelEn: 'MAVO Phantox Pro (MAVO幻刺Pro)' },
  { value: 'Timemore C3 ESP', labelZh: 'Timemore C3 ESP (泰摩C3ESP)', labelEn: 'Timemore C3 ESP (泰摩C3ESP)' },
] as const;

export const ESPRESSO_MACHINE_OPTIONS = [
  { value: 'Gemilai 3148B', labelZh: 'Gemilai 3148B (格米莱 3148B)', labelEn: 'Gemilai 3148B' },
] as const;

export const BASKET_OPTIONS = [
  { value: 'IMS Competition', labelZh: 'IMS Competition', labelEn: 'IMS Competition' },
  { value: 'PCL ConeL', labelZh: 'PCL ConeL', labelEn: 'PCL ConeL' },
] as const;

export interface BeanOrigin {
  country_region?: string;
  altitude_masl?: string;
  variety?: string;
  process?: string;
}

/** Bean+Version intrinsic metadata (reusable across bags & brews) */
export interface CoffeeBean {
  id: string;
  roaster: string;
  bean_name: string;
  version: string;
  roast_level: RoastLevel | '';
  origins: BeanOrigin[];
  tasting_notes: string[];
  created_at: string;
  updated_at: string;
}

export interface CoffeeBeanWithStats extends CoffeeBean {
  brew_count: number;
  last_roast_date: string | null;
}

export interface CoffeeBeanInput {
  roaster: string;
  bean_name: string;
  version: string;
  roast_level: RoastLevel | '';
  origins: BeanOrigin[];
  tasting_notes: string[];
}

export type BagStatus = 'active' | 'finished' | 'frozen';

export interface CoffeeBeanBag {
  id: string;
  bean_id: string;
  roast_date: string;
  bag_weight_g: number | null;
  status: BagStatus;
  opened_at: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface CoffeeBeanBagWithStats extends CoffeeBeanBag {
  brew_count: number;
  total_dose_g: number;
}

export interface CoffeeBeanBagInput {
  roast_date: string;
  bag_weight_g?: number | null;
  status: BagStatus;
  opened_at?: string;
  notes?: string;
}

/** Snapshot stored on brew_sessions.summary.bean_profile (hydrated from coffee_beans + brew roast_date) */
export interface BeanProfile {
  bean_id?: string;
  bag_id?: string;
  roaster?: string;
  bean_name?: string;
  version?: string;
  roast_level?: RoastLevel | '';
  roast_date?: string;
  origins?: BeanOrigin[];
  tasting_notes?: string[];
}

export interface BrewSetup {
  espresso_machine?: string;
  basket?: string;
  grinder?: string;
  grind_number?: string;
  dose_g?: number;
  water_temp_c?: number;
}

export interface OutcomeFeedback {
  extraction_tags?: string[];
  notes?: string;
}

export interface ExtractionPhases {
  ramp_end_ms: number;
  peak_ms: number;
  tail_start_ms: number;
}

export interface BrewSummary {
  total_duration_ms?: number;
  total_weight_g?: number;
  max_flow_gps?: number;
  avg_flow_gps?: number;
  brew_start_offset_ms?: number;
  // Deterministic SG-smoothed espresso extraction KPIs
  peak_flow_gps?: number;
  time_to_peak_s?: number;
  active_duration_ms?: number;
  mean_flow_gps?: number;
  late_to_mid_flow_ratio?: number | null;
  phases?: ExtractionPhases | null;
  roi_corners?: RoiCorner[] | null;
  roast_date?: string;
  bean_profile?: BeanProfile;
  brew_setup?: BrewSetup;
  outcome?: OutcomeFeedback;
  // Legacy flat fields
  bean?: string;
  grind?: string;
  dose_g?: number;
  water_temp_c?: number;
  notes?: string;
  [key: string]: unknown;
}

export interface BrewSession {
  id: string;
  bean_id: string | null;
  bag_id: string | null;
  title: string;
  recorded_at: string;
  video_path: string;
  status: BrewStatus;
  error_message: string | null;
  summary: BrewSummary;
  created_at: string;
  updated_at: string;
}

export interface BrewCurvePoint {
  id: number;
  session_id: string;
  elapsed_ms: number;
  weight_g: number;
  flow_rate_gps: number;
}

export interface BrewListResponse {
  items: BrewSession[];
  total: number;
  limit: number;
  offset: number;
}

export interface BrewDetailResponse {
  session: BrewSession;
  points: BrewCurvePoint[];
}

export interface HealthResponse {
  status: string;
  postgres: string;
  cv_worker: string;
}

export interface UploadBrewPayload {
  file: File;
  recordedAt: string;
  title?: string;
  metadata?: Record<string, unknown>;
  roiCorners?: RoiCorner[] | null;
  onProgress?: (percent: number) => void;
}

export interface UpdateBrewInput {
  title?: string;
  recorded_at?: string;
  bean_id?: string | null;
  bag_id?: string | null;
  roast_date?: string | null;
  brew_setup?: BrewSetup;
  outcome?: OutcomeFeedback;
}

export function getBeanProfile(summary?: BrewSummary | null): BeanProfile {
  if (!summary) return {};
  if (summary.bean_profile) {
    return {
      ...summary.bean_profile,
      roast_date: summary.bean_profile.roast_date || summary.roast_date || undefined,
    };
  }
  if (summary.bean) {
    return { bean_name: String(summary.bean), roast_date: summary.roast_date || undefined };
  }
  if (summary.roast_date) {
    return { roast_date: summary.roast_date };
  }
  return {};
}

export function getBrewSetup(summary?: BrewSummary | null): BrewSetup {
  if (!summary) return {};
  if (summary.brew_setup) return summary.brew_setup;
  const setup: BrewSetup = {};
  if (summary.grind) setup.grind_number = String(summary.grind);
  if (summary.dose_g !== undefined) setup.dose_g = Number(summary.dose_g);
  if (summary.water_temp_c !== undefined) setup.water_temp_c = Number(summary.water_temp_c);
  return setup;
}

export function getOutcomeFeedback(summary?: BrewSummary | null): OutcomeFeedback {
  if (!summary) return {};
  if (summary.outcome) return summary.outcome;
  if (summary.notes) return { notes: String(summary.notes) };
  return {};
}

const API_BASE = '/api/v1';

async function handleJson<T>(resp: Response): Promise<T> {
  if (!resp.ok) {
    let msg = `HTTP ${resp.status}`;
    try {
      const body = (await resp.json()) as { error?: string };
      if (body.error) msg = body.error;
    } catch {
      // ignore non-json
    }
    throw new Error(msg);
  }
  return (await resp.json()) as T;
}

// --- Brew Endpoints ---

export async function listBrews(limit = 100, offset = 0): Promise<BrewListResponse> {
  const resp = await fetch(`${API_BASE}/brews?limit=${limit}&offset=${offset}`, {
    cache: 'no-store',
  });
  return handleJson<BrewListResponse>(resp);
}

export async function getBrewDetail(id: string): Promise<BrewDetailResponse> {
  const resp = await fetch(`${API_BASE}/brews/${encodeURIComponent(id)}`, {
    cache: 'no-store',
  });
  return handleJson<BrewDetailResponse>(resp);
}

export async function updateBrew(id: string, input: UpdateBrewInput): Promise<BrewSession> {
  const resp = await fetch(`${API_BASE}/brews/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return handleJson<BrewSession>(resp);
}

export async function deleteBrew(id: string): Promise<void> {
  const resp = await fetch(`${API_BASE}/brews/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!resp.ok && resp.status !== 204) {
    let msg = `HTTP ${resp.status}`;
    try {
      const body = (await resp.json()) as { error?: string };
      if (body.error) msg = body.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
}

export async function reanalyzeBrew(
  id: string,
  roiCorners: RoiCorner[] | null
): Promise<{ id: string; status: BrewStatus; session: BrewSession }> {
  const resp = await fetch(`${API_BASE}/brews/${encodeURIComponent(id)}/reanalyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roi_corners: roiCorners ?? [] }),
  });
  return handleJson(resp);
}

export function getVideoStreamUrl(id: string, version?: string): string {
  const base = `${API_BASE}/brews/${encodeURIComponent(id)}/video`;
  return version ? `${base}?v=${encodeURIComponent(version)}` : base;
}

export function uploadBrew(
  payload: UploadBrewPayload
): Promise<{ id: string; status: BrewStatus; session: BrewSession }> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('recorded_at', payload.recordedAt);
    if (payload.title && payload.title.trim()) {
      form.append('title', payload.title.trim());
    }
    if (payload.metadata && Object.keys(payload.metadata).length > 0) {
      form.append('metadata', JSON.stringify(payload.metadata));
    }
    if (payload.roiCorners && payload.roiCorners.length === 4) {
      form.append('roi_corners', JSON.stringify(payload.roiCorners));
    }
    form.append('file', payload.file);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/brews`);

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && payload.onProgress) {
        payload.onProgress(Math.round((evt.loaded / evt.total) * 100));
      }
    };

    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText || '{}') as {
          id?: string;
          status?: BrewStatus;
          session?: BrewSession;
          error?: string;
        };
        if (xhr.status >= 200 && xhr.status < 300 && data.id && data.session) {
          resolve({ id: data.id, status: data.status ?? 'queued', session: data.session });
        } else {
          reject(new Error(data.error || `Upload failed (HTTP ${xhr.status})`));
        }
      } catch {
        reject(new Error(`Upload failed (HTTP ${xhr.status})`));
      }
    };

    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.onabort = () => reject(new Error('Upload cancelled'));
    xhr.send(form);
  });
}

// --- Coffee Bean + Version Endpoints ---

export async function listBeans(q = ''): Promise<CoffeeBeanWithStats[]> {
  const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
  const resp = await fetch(`${API_BASE}/beans${qs}`);
  const data = await handleJson<{ items: CoffeeBeanWithStats[] }>(resp);
  return data.items ?? [];
}

export async function createBean(input: CoffeeBeanInput): Promise<CoffeeBean> {
  const resp = await fetch(`${API_BASE}/beans`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return handleJson<CoffeeBean>(resp);
}

export async function updateBean(id: string, input: CoffeeBeanInput): Promise<CoffeeBean> {
  const resp = await fetch(`${API_BASE}/beans/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return handleJson<CoffeeBean>(resp);
}

export async function deleteBean(id: string): Promise<void> {
  const resp = await fetch(`${API_BASE}/beans/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!resp.ok && resp.status !== 204) {
    let msg = `HTTP ${resp.status}`;
    try {
      const body = (await resp.json()) as { error?: string };
      if (body.error) msg = body.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
}

// --- Coffee Bean Bag / Roast Batch Endpoints ---

export async function listBags(
  beanId?: string,
  status?: BagStatus
): Promise<CoffeeBeanBagWithStats[]> {
  const params = new URLSearchParams();
  if (beanId) params.set('bean_id', beanId);
  if (status) params.set('status', status);
  const qs = params.toString() ? `?${params.toString()}` : '';
  const resp = await fetch(`${API_BASE}/bags${qs}`);
  const data = await handleJson<{ items: CoffeeBeanBagWithStats[] }>(resp);
  return data.items ?? [];
}

export async function createBag(
  beanId: string,
  input: CoffeeBeanBagInput
): Promise<CoffeeBeanBag> {
  const resp = await fetch(`${API_BASE}/beans/${encodeURIComponent(beanId)}/bags`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return handleJson<CoffeeBeanBag>(resp);
}

export async function updateBag(
  id: string,
  input: CoffeeBeanBagInput
): Promise<CoffeeBeanBag> {
  const resp = await fetch(`${API_BASE}/bags/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return handleJson<CoffeeBeanBag>(resp);
}

export async function deleteBag(id: string): Promise<void> {
  const resp = await fetch(`${API_BASE}/bags/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!resp.ok && resp.status !== 204) {
    let msg = `HTTP ${resp.status}`;
    try {
      const body = (await resp.json()) as { error?: string };
      if (body.error) msg = body.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
}

export async function backfillEspressoKpis(
  force = false
): Promise<{ updated: number; total_completed: number }> {
  const qs = force ? '?force=true' : '';
  const resp = await fetch(`${API_BASE}/brews/backfill-kpis${qs}`, {
    method: 'POST',
  });
  return handleJson<{ updated: number; total_completed: number }>(resp);
}

export async function getHealth(): Promise<HealthResponse> {
  const resp = await fetch(`${API_BASE}/health`);
  return (await resp.json()) as HealthResponse;
}
