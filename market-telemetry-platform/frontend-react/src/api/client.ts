import type {
  AssetClass,
  AuditEntry,
  AuthState,
  Bar,
  CatalogItem,
  PreviewMeta,
  ProviderName,
  ProviderStatus,
  SparklineData,
  SymbolIntelResponse,
  SymbolSnapshot,
  Timeframe,
  User,
  WatchlistRiskResponse,
} from '../types/market';

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || data.error || `HTTP ${res.status}`) as Error & {
      status?: number;
      code?: string;
      payload?: unknown;
    };
    err.status = res.status;
    err.code = data.error;
    err.payload = data;
    throw err;
  }
  return data as T;
}

export async function fetchAuthMe(): Promise<AuthState> {
  return apiFetch<AuthState>('/api/v1/auth/me');
}

export interface LoginResult {
  mfa_required?: boolean;
  message?: string;
  user?: User;
  can_live_us?: boolean;
  can_edit_watchlist?: boolean;
  is_markets_admin?: boolean;
  require_mfa_for_markets?: boolean;
}

export async function login(username: string, password: string, totpCode?: string): Promise<LoginResult> {
  return apiFetch<LoginResult>('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password, totp_code: totpCode ?? '' }),
  });
}

export async function logout(): Promise<void> {
  await apiFetch('/api/v1/auth/logout', { method: 'POST' });
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  await apiFetch('/api/v1/auth/password', {
    method: 'POST',
    body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
  });
}

export async function beginTOTPSetup(): Promise<{ secret: string; otpauth_uri: string }> {
  return apiFetch('/api/v1/auth/mfa/setup', { method: 'POST' });
}

export async function confirmTOTPSetup(code: string): Promise<void> {
  await apiFetch('/api/v1/auth/mfa/confirm', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export async function disableTOTP(password: string, code: string): Promise<void> {
  await apiFetch('/api/v1/auth/mfa/disable', {
    method: 'POST',
    body: JSON.stringify({ password, code }),
  });
}

export async function fetchWatchlist(): Promise<{
  symbols: SymbolSnapshot[];
  can_live_us: boolean;
  providers: ProviderStatus[];
  server_ts_ms: number;
}> {
  return apiFetch('/api/v1/watchlist');
}

export async function fetchWatchlistSparklines(): Promise<{
  sparklines: Record<string, SparklineData>;
  server_ts_ms: number;
}> {
  return apiFetch('/api/v1/watchlist/sparklines');
}

export async function addWatchlistSymbol(payload: {
  symbol: string;
  display_name: string;
  asset_class: AssetClass;
  provider: ProviderName;
  notes?: string;
}): Promise<{ symbol: SymbolSnapshot }> {
  return apiFetch('/api/v1/watchlist', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function removeWatchlistSymbol(symbol: string): Promise<void> {
  await apiFetch(`/api/v1/watchlist/${encodeURIComponent(symbol)}`, {
    method: 'DELETE',
  });
}

export async function searchCatalog(
  query: string,
  assetClass?: string,
  provider?: string,
  limit = 35
): Promise<{ items: CatalogItem[] }> {
  const params = new URLSearchParams();
  if (query.trim()) params.set('q', query.trim());
  if (assetClass) params.set('asset_class', assetClass);
  if (provider) params.set('provider', provider);
  params.set('limit', String(limit));
  return apiFetch(`/api/v1/catalog/search?${params.toString()}`);
}

export interface FetchBarsResponse {
  not_modified?: boolean;
  etag?: string;
  symbol: string;
  timeframe: Timeframe;
  in_watchlist: boolean;
  snapshot?: SymbolSnapshot;
  bars: Bar[];
  has_more?: boolean;
  server_ts_ms: number;
}

export async function fetchBars(
  symbol: string,
  tf: Timeframe,
  limit = 400,
  preview?: PreviewMeta | null,
  before?: number,
  options?: { signal?: AbortSignal; etag?: string }
): Promise<FetchBarsResponse> {
  const params = new URLSearchParams({
    symbol,
    tf,
    limit: String(limit),
  });
  if (before && before > 0) {
    params.set('before', String(before));
  }
  if (preview && preview.symbol === symbol) {
    params.set('provider', preview.provider);
    params.set('asset_class', preview.asset_class);
    params.set('display_name', preview.display_name);
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options?.etag && !before) {
    headers['If-None-Match'] = options.etag;
  }

  const res = await fetch(`/api/v1/bars?${params.toString()}`, {
    credentials: 'include',
    headers,
    signal: options?.signal,
  });

  if (res.status === 304) {
    return {
      not_modified: true,
      etag: res.headers.get('ETag') ?? options?.etag,
      symbol,
      timeframe: tf,
      in_watchlist: !preview,
      bars: [],
      server_ts_ms: Date.now(),
    };
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || data.error || `HTTP ${res.status}`) as Error & {
      status?: number;
      code?: string;
      payload?: unknown;
    };
    err.status = res.status;
    err.code = data.error;
    err.payload = data;
    throw err;
  }

  return {
    ...(data as FetchBarsResponse),
    etag: res.headers.get('ETag') ?? undefined,
  };
}

export async function fetchUsers(): Promise<{ users: User[] }> {
  return apiFetch('/api/v1/users');
}

export async function createUser(payload: {
  username: string;
  display_name: string;
  password: string;
  is_superadmin: boolean;
  permissions: Record<string, string[]>;
}): Promise<{ user: User }> {
  return apiFetch('/api/v1/users', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateUser(
  id: string,
  payload: {
    display_name?: string;
    disabled?: boolean;
    is_superadmin?: boolean;
    permissions?: Record<string, string[]>;
    new_password?: string;
  }
): Promise<{ user: User }> {
  return apiFetch(`/api/v1/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function deleteUser(id: string): Promise<void> {
  await apiFetch(`/api/v1/users/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function fetchAuditLog(limit = 60): Promise<{ entries: AuditEntry[] }> {
  return apiFetch(`/api/v1/audit?limit=${limit}`);
}

export async function fetchSymbolIntel(
  symbol: string,
  opts?: {
    window?: number;
    topK?: number;
    scope?: 'all' | 'related';
    provider?: ProviderName;
    assetClass?: AssetClass;
  }
): Promise<SymbolIntelResponse> {
  const params = new URLSearchParams();
  if (opts?.window) params.set('window', String(opts.window));
  if (opts?.topK) params.set('top_k', String(opts.topK));
  if (opts?.scope) params.set('scope', opts.scope);
  if (opts?.provider) params.set('provider', opts.provider);
  if (opts?.assetClass) params.set('asset_class', opts.assetClass);
  const qs = params.toString();
  return apiFetch(`/api/v1/intel/symbol/${encodeURIComponent(symbol)}${qs ? '?' + qs : ''}`);
}

export async function fetchWatchlistRisk(): Promise<WatchlistRiskResponse> {
  return apiFetch('/api/v1/intel/watchlist-risk');
}

export async function triggerIntelSync(force = false): Promise<{ started: boolean }> {
  return apiFetch(`/api/v1/intel/sync${force ? '?force=true' : ''}`, {
    method: 'POST',
  });
}
