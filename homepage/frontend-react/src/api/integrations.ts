import type { AiProviderId, AiProviderInfo, ProviderStatus } from '../types/telemetry';

const AI_ADMIN_AUTH_API = '/api/ai/admin/auth';
const MARKETS_ADMIN_INT_API = '/api/markets/v1/admin/integrations';

export type AiAuthFlowStatus =
  | 'idle'
  | 'starting'
  | 'awaiting_user'
  | 'verifying'
  | 'connected'
  | 'failed';

export interface AiAuthFlowSnapshot {
  provider: AiProviderId;
  flow_type: 'oauth_code' | 'device_code';
  status: AiAuthFlowStatus;
  auth_url: string | null;
  device_code: string | null;
  message: string;
  started_at: string | null;
  expires_at: string | null;
  error: string | null;
}

export interface AiProviderAuthAdminView {
  health: Omit<AiProviderInfo, 'allowed' | 'daily_limit' | 'daily_used' | 'daily_remaining' | 'unlimited'>;
  flow: AiAuthFlowSnapshot;
}

export interface AiAdminAuthStatusResponse {
  providers: Record<AiProviderId, AiProviderAuthAdminView>;
  server_ts_ms: number;
}

export interface MarketIntegrationStatus {
  alpaca: {
    configured: boolean;
    source: 'web_ui' | 'env' | 'none';
    api_key_masked: string;
    has_secret: boolean;
    data_feed: 'iex' | 'sip';
    updated_by?: string;
    updated_at?: string;
    provider_status: ProviderStatus;
  };
  oanda: {
    configured: boolean;
    source: 'web_ui' | 'env' | 'none';
    account_id_masked: string;
    has_token: boolean;
    env: 'practice' | 'live';
    updated_by?: string;
    updated_at?: string;
    provider_status: ProviderStatus;
  };
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      (data as { message?: string; error?: string }).message ||
        (data as { error?: string }).error ||
        `HTTP ${res.status}`
    );
  }
  return data as T;
}

// --- AI Provider CLI OAuth / Device-Code Setup APIs ---

export async function fetchAiAdminAuthStatus(): Promise<AiAdminAuthStatusResponse> {
  return fetchJson(`${AI_ADMIN_AUTH_API}/status`);
}

export async function startAiProviderAuth(
  provider: AiProviderId,
  force = false
): Promise<{ flow: AiAuthFlowSnapshot }> {
  return fetchJson(`${AI_ADMIN_AUTH_API}/${provider}/start`, {
    method: 'POST',
    body: JSON.stringify({ force }),
  });
}

export async function submitAiProviderAuthCode(
  provider: AiProviderId,
  code: string
): Promise<{ flow: AiAuthFlowSnapshot }> {
  return fetchJson(`${AI_ADMIN_AUTH_API}/${provider}/submit`, {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export async function cancelAiProviderAuth(
  provider: AiProviderId
): Promise<{ flow: AiAuthFlowSnapshot }> {
  return fetchJson(`${AI_ADMIN_AUTH_API}/${provider}/cancel`, { method: 'POST' });
}

export async function disconnectAiProviderAuth(
  provider: AiProviderId
): Promise<AiProviderAuthAdminView> {
  return fetchJson(`${AI_ADMIN_AUTH_API}/${provider}/disconnect`, { method: 'POST' });
}

// --- Market Data Feed Credentials APIs (Encrypted + Hot-Reload) ---

export async function fetchMarketIntegrations(): Promise<MarketIntegrationStatus> {
  return fetchJson(MARKETS_ADMIN_INT_API);
}

export async function saveAlpacaIntegration(payload: {
  api_key: string;
  api_secret: string;
  data_feed: 'iex' | 'sip';
}): Promise<MarketIntegrationStatus> {
  return fetchJson(`${MARKETS_ADMIN_INT_API}/alpaca`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function saveOandaIntegration(payload: {
  api_token: string;
  account_id: string;
  env: 'practice' | 'live';
}): Promise<MarketIntegrationStatus> {
  return fetchJson(`${MARKETS_ADMIN_INT_API}/oanda`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function deleteMarketIntegration(
  provider: 'alpaca' | 'oanda'
): Promise<MarketIntegrationStatus> {
  return fetchJson(`${MARKETS_ADMIN_INT_API}/${provider}`, { method: 'DELETE' });
}

export async function testMarketIntegration(
  provider: 'alpaca' | 'oanda',
  payload: Record<string, string>
): Promise<{ ok: boolean; message?: string; error?: string }> {
  return fetchJson(`${MARKETS_ADMIN_INT_API}/${provider}/test`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
