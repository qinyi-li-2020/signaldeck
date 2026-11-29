export type ThemeMode = 'dark' | 'light';
export type Lang = 'en' | 'zh';

// --- Markets & Shared Momology SSO Types ---

export type AssetClass = 'crypto' | 'equity' | 'etf' | 'commodity';
export type ProviderName = 'binance' | 'alpaca' | 'oanda' | 'unassigned';
export type FeedState = 'LIVE' | 'CONNECTING' | 'RECONNECTING' | 'STALE' | 'NOT_CONFIGURED';
export type MarketSession = '24/7' | 'PRE' | 'OPEN' | 'POST' | 'CLOSED';

export interface MarketBar {
  symbol: string;
  time: number; // Unix seconds UTC
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface SymbolSnapshot {
  symbol: string;
  display_name: string;
  asset_class: AssetClass;
  provider: ProviderName;
  market_timezone: string;
  sort_order: number;
  session: MarketSession;
  last_price: number;
  bid: number;
  ask: number;
  prev_close: number;
  change: number;
  change_pct: number;
  last_bar?: MarketBar;
  last_exchange_ms: number;
  last_receive_ms: number;
  feed_latency_ms: number;
  ticks_per_sec: number;
}

export interface ProviderStatus {
  provider: ProviderName;
  state: FeedState;
  message?: string;
  symbols_count: number;
  avg_latency_ms: number;
  last_tick_ts_ms: number;
}

export interface AuthUser {
  id: string;
  username: string;
  display_name: string;
  is_superadmin: boolean;
  totp_enabled: boolean;
  mfa_verified: boolean;
  disabled: boolean;
  permissions: Record<string, string[]>;
  created_at?: string;
}

export interface AuthState {
  user: AuthUser | null;
  can_live_us: boolean;
  can_edit_watchlist: boolean;
  is_markets_admin: boolean;
  can_edit_coffee?: boolean;
  is_coffee_admin?: boolean;
  can_ai_gemini?: boolean;
  can_ai_codex?: boolean;
  is_ai_admin?: boolean;
  is_any_admin?: boolean;
  is_superadmin?: boolean;
  require_mfa_for_markets: boolean;
  recovery_codes_remaining?: number;
  branding?: {
    site_name: string;
    root_domain: string;
  };
}

// --- AI Utility Gateway Types ---

export type AiProviderId = 'gemini' | 'codex';
export type AiProviderStatus = 'ready' | 'auth_required' | 'unavailable';

export interface AiModelInfo {
  id: string;
  label: string;
  credit_weight: number;
}

export interface AiProviderInfo {
  id: AiProviderId;
  name: string;
  status: AiProviderStatus;
  binary_found: boolean;
  authenticated: boolean;
  auth_hint: string;
  models: AiModelInfo[];
  allowed: boolean;
  daily_limit: number;
  daily_used: number;
  daily_remaining: number | null;
  unlimited: boolean;
}

export interface AiSession {
  id: string;
  user_id: string;
  username: string;
  module: string;
  context_type: string | null;
  context_id: string | null;
  title: string;
  provider: string;
  model: string;
  created_at: string;
  updated_at: string;
  message_count?: number;
}

export interface AiMessage {
  id: string;
  session_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  provider: string | null;
  model: string | null;
  latency_ms: number | null;
  created_at: string;
}

export interface AiAdminUsageRow {
  user_id: string;
  username: string;
  provider: string;
  requests_today: number;
  credits_today: number;
  requests_7d: number;
  credits_7d: number;
  last_used_at: string;
}

export interface AiAdminUsageResponse {
  usage: AiAdminUsageRow[];
  quotas: Array<{
    user_id: string;
    gemini_daily_limit: number;
    codex_daily_limit: number;
    updated_at: string;
  }>;
  defaults: {
    gemini_daily_limit: number;
    codex_daily_limit: number;
  };
  active_jobs: number;
  queued_jobs: number;
}

export interface SessionInfo {
  id: string;
  ip_address: string;
  user_agent: string;
  mfa_verified: boolean;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  is_current: boolean;
}

export interface InviteInfo {
  id: string;
  note: string;
  suggested_username: string;
  permissions: Record<string, string[]>;
  is_superadmin: boolean;
  created_by_username: string;
  expires_at: string;
  used_at?: string;
  revoked_at?: string;
  created_at: string;
  status: 'active' | 'used' | 'revoked' | 'expired';
}

export interface AuditEntry {
  id: number;
  event_type: string;
  user_id?: string;
  username: string;
  ip_address: string;
  details: Record<string, unknown>;
  created_at: string;
}

export interface LoginResult {
  mfa_required?: boolean;
  message?: string;
  user?: AuthUser;
  can_live_us?: boolean;
  can_edit_watchlist?: boolean;
  is_markets_admin?: boolean;
  require_mfa_for_markets?: boolean;
}

export interface ServerWSFrame {
  type: 'hello' | 'tick' | 'providers' | 'pong' | 'auth_required';
  server_ts_ms: number;
  client_ts_ms?: number;
  quotes?: SymbolSnapshot[];
  bars?: MarketBar[];
  providers?: ProviderStatus[];
  symbol?: string;
  message?: string;
}

export interface MarketsHealthResponse {
  status: string;
}

// --- Coffee Telemetry Types ---

export type BrewStatus = 'queued' | 'processing' | 'completed' | 'failed';

export interface BeanProfile {
  roaster?: string;
  bean_name?: string;
  version?: string;
  roast_level?: string;
  roast_date?: string;
}

export interface BrewSetup {
  espresso_machine?: string;
  basket?: string;
  grinder?: string;
  grind_number?: string;
  dose_g?: number;
  water_temp_c?: number;
}

export interface BrewSummary {
  total_duration_ms?: number;
  total_weight_g?: number;
  max_flow_gps?: number;
  avg_flow_gps?: number;
  peak_flow_gps?: number;
  active_duration_ms?: number;
  mean_flow_gps?: number;
  late_to_mid_flow_ratio?: number | null;
  bean_profile?: BeanProfile;
  brew_setup?: BrewSetup;
  bean?: string;
  dose_g?: number;
}

export interface BrewSession {
  id: string;
  bean_id: string | null;
  bag_id: string | null;
  title: string;
  recorded_at: string;
  status: BrewStatus;
  summary: BrewSummary;
  created_at: string;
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

export interface CoffeeHealthResponse {
  status: string;
  postgres: string;
  cv_worker: string;
}
