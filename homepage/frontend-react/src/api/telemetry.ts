import type {
  AuditEntry,
  AuthState,
  AuthUser,
  BrewDetailResponse,
  BrewListResponse,
  CoffeeHealthResponse,
  InviteInfo,
  LoginResult,
  MarketBar,
  MarketsHealthResponse,
  ProviderStatus,
  SessionInfo,
  SymbolSnapshot,
} from '../types/telemetry';

const MARKETS_API = '/api/markets/v1';
const COFFEE_API = '/api/coffee/v1';

export interface ModuleUrls {
  markets: string;
  coffee: string;
  home: string;
  rootDomain: string;
  marketsHost: string;
  coffeeHost: string;
}

export function getModuleUrls(): ModuleUrls {
  const envMarkets = import.meta.env.VITE_MARKETS_URL as string | undefined;
  const envCoffee = import.meta.env.VITE_COFFEE_URL as string | undefined;

  if (typeof window === 'undefined') {
    return {
      markets: envMarkets || 'http://localhost:8089',
      coffee: envCoffee || 'http://localhost:8088',
      home: 'http://localhost:8090',
      rootDomain: 'localhost',
      marketsHost: 'localhost:8089',
      coffeeHost: 'localhost:8088',
    };
  }

  const host = window.location.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host === '127.0.0.1';

  if (isLocal) {
    return {
      markets: envMarkets || `http://${host}:8089`,
      coffee: envCoffee || `http://${host}:8088`,
      home: window.location.origin,
      rootDomain: host,
      marketsHost: `${host}:8089`,
      coffeeHost: `${host}:8088`,
    };
  }

  // Strip leading "www." if present to build sibling subdomain links cleanly
  const rootDomain = host.startsWith('www.') ? host.slice(4) : host;
  const proto = window.location.protocol;
  const marketsUrl = envMarkets || `${proto}//markets.${rootDomain}`;
  const coffeeUrl = envCoffee || `${proto}//coffee.${rootDomain}`;
  return {
    markets: marketsUrl,
    coffee: coffeeUrl,
    home: `${proto}//${rootDomain}`,
    rootDomain,
    marketsHost: marketsUrl.replace(/^https?:\/\//, ''),
    coffeeHost: coffeeUrl.replace(/^https?:\/\//, ''),
  };
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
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
    const err = new Error(
      (data as { message?: string; error?: string }).message ||
        (data as { error?: string }).error ||
        `HTTP ${res.status}`
    ) as Error & { status?: number; code?: string };
    err.status = res.status;
    err.code = (data as { error?: string }).error;
    throw err;
  }
  return data as T;
}

// --- Shared Momology SSO & Markets Public/Authed APIs ---

export async function fetchAuthMe(): Promise<AuthState> {
  return fetchJson<AuthState>(`${MARKETS_API}/auth/me`);
}

export async function loginSso(
  username: string,
  password: string,
  totpCode?: string
): Promise<LoginResult> {
  return fetchJson<LoginResult>(`${MARKETS_API}/auth/login`, {
    method: 'POST',
    body: JSON.stringify({
      username,
      password,
      totp_code: totpCode ?? '',
    }),
  });
}

export async function logoutSso(): Promise<void> {
  await fetchJson(`${MARKETS_API}/auth/logout`, { method: 'POST' });
}

export async function updateOwnProfile(displayName: string): Promise<{ user: AuthUser }> {
  return fetchJson(`${MARKETS_API}/auth/profile`, {
    method: 'PATCH',
    body: JSON.stringify({ display_name: displayName }),
  });
}

export async function changeOwnPassword(
  currentPassword: string,
  newPassword: string
): Promise<void> {
  await fetchJson(`${MARKETS_API}/auth/password`, {
    method: 'POST',
    body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
  });
}

export async function beginTotpSetup(): Promise<{ secret: string; otpauth_uri: string }> {
  return fetchJson(`${MARKETS_API}/auth/mfa/setup`, { method: 'POST' });
}

export async function confirmTotpSetup(
  code: string
): Promise<{ ok: boolean; totp_enabled: boolean; recovery_codes: string[] }> {
  return fetchJson(`${MARKETS_API}/auth/mfa/confirm`, {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export async function disableTotp(password: string, code: string): Promise<void> {
  await fetchJson(`${MARKETS_API}/auth/mfa/disable`, {
    method: 'POST',
    body: JSON.stringify({ password, code }),
  });
}

export async function regenerateRecoveryCodes(
  password: string
): Promise<{ recovery_codes: string[] }> {
  return fetchJson(`${MARKETS_API}/auth/recovery-codes/regenerate`, {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export async function fetchOwnSessions(): Promise<{ sessions: SessionInfo[] }> {
  return fetchJson(`${MARKETS_API}/auth/sessions`);
}

export async function revokeOwnSession(id: string): Promise<void> {
  await fetchJson(`${MARKETS_API}/auth/sessions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function revokeOtherSessions(): Promise<{ revoked_count: number }> {
  return fetchJson(`${MARKETS_API}/auth/sessions/revoke-others`, {
    method: 'POST',
  });
}

export async function fetchUsers(): Promise<{ users: AuthUser[] }> {
  return fetchJson(`${MARKETS_API}/users`);
}

export async function createUser(payload: {
  username: string;
  display_name: string;
  password: string;
  is_superadmin: boolean;
  permissions: Record<string, string[]>;
}): Promise<{ user: AuthUser }> {
  return fetchJson(`${MARKETS_API}/users`, {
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
): Promise<{ user: AuthUser }> {
  return fetchJson(`${MARKETS_API}/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function deleteUser(id: string): Promise<void> {
  await fetchJson(`${MARKETS_API}/users/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function adminRevokeUserSessions(id: string): Promise<{ revoked_count: number }> {
  return fetchJson(`${MARKETS_API}/users/${encodeURIComponent(id)}/revoke-sessions`, {
    method: 'POST',
  });
}

export async function adminResetUserMfa(id: string): Promise<void> {
  await fetchJson(`${MARKETS_API}/users/${encodeURIComponent(id)}/reset-mfa`, {
    method: 'POST',
  });
}

export async function fetchInvites(): Promise<{ invites: InviteInfo[] }> {
  return fetchJson(`${MARKETS_API}/auth/invites`);
}

export async function createInvite(payload: {
  note: string;
  suggested_username: string;
  permissions: Record<string, string[]>;
  is_superadmin: boolean;
  expires_in_hours: number;
}): Promise<{ token: string; invite: InviteInfo }> {
  return fetchJson(`${MARKETS_API}/auth/invites`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function revokeInvite(id: string): Promise<void> {
  await fetchJson(`${MARKETS_API}/auth/invites/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function previewInvite(token: string): Promise<{ invite: InviteInfo }> {
  return fetchJson(`${MARKETS_API}/auth/invites/preview?token=${encodeURIComponent(token)}`);
}

export async function acceptInvite(payload: {
  token: string;
  username: string;
  display_name: string;
  password: string;
}): Promise<AuthState> {
  return fetchJson(`${MARKETS_API}/auth/invites/accept`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchAuditLog(limit = 80): Promise<{ entries: AuditEntry[] }> {
  return fetchJson(`${MARKETS_API}/audit?limit=${limit}`);
}

export async function fetchMarketsHealth(): Promise<MarketsHealthResponse> {
  return fetchJson<MarketsHealthResponse>(`${MARKETS_API}/health`);
}

export async function fetchMarketsWatchlist(): Promise<{
  symbols: SymbolSnapshot[];
  can_live_us: boolean;
  providers: ProviderStatus[];
  server_ts_ms: number;
}> {
  return fetchJson(`${MARKETS_API}/watchlist`);
}

export async function fetchMarketsBars(
  symbol: string,
  tf = '1m',
  limit = 64
): Promise<{
  symbol: string;
  bars: MarketBar[];
  snapshot?: SymbolSnapshot;
}> {
  const params = new URLSearchParams({
    symbol,
    tf,
    limit: String(limit),
  });
  return fetchJson(`${MARKETS_API}/bars?${params.toString()}`);
}

export function buildMarketsWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${MARKETS_API}/ws`;
}

// --- Coffee Telemetry Read-Only Snapshot APIs ---

export async function fetchCoffeeHealth(): Promise<CoffeeHealthResponse> {
  return fetchJson<CoffeeHealthResponse>(`${COFFEE_API}/health`);
}

export async function fetchRecentBrews(limit = 20, offset = 0): Promise<BrewListResponse> {
  return fetchJson<BrewListResponse>(`${COFFEE_API}/brews?limit=${limit}&offset=${offset}`);
}

export async function fetchBrewDetail(id: string): Promise<BrewDetailResponse> {
  return fetchJson<BrewDetailResponse>(`${COFFEE_API}/brews/${encodeURIComponent(id)}`);
}

export async function fetchCoffeeBeansCount(): Promise<number> {
  const data = await fetchJson<{ items?: unknown[] }>(`${COFFEE_API}/beans`);
  return Array.isArray(data.items) ? data.items.length : 0;
}
