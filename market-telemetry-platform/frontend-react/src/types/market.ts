export type AssetClass = 'crypto' | 'equity' | 'etf' | 'commodity';
export type ProviderName = 'binance' | 'alpaca' | 'oanda' | 'unassigned';
export type FeedState = 'LIVE' | 'CONNECTING' | 'RECONNECTING' | 'STALE' | 'NOT_CONFIGURED';
export type MarketSession = '24/7' | 'PRE' | 'OPEN' | 'POST' | 'CLOSED';
export type Timeframe = '1m' | '5m' | '10m' | '30m' | '1h' | '4h' | '1d' | '1w' | '1M';

export interface Bar {
  symbol: string;
  time: number; // Unix seconds UTC
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  trade_count?: number;
  source?: string;
}

export interface SparklineData {
  points: number[];
  change_pct_7d: number;
}

export interface SymbolSnapshot {
  symbol: string;
  display_name: string;
  asset_class: AssetClass;
  provider: ProviderName;
  market_timezone: string;
  sort_order: number;
  notes?: string;
  session: MarketSession;
  last_price: number;
  bid: number;
  ask: number;
  prev_close: number;
  change: number;
  change_pct: number;
  last_bar?: Bar;
  last_exchange_ms: number;
  last_receive_ms: number;
  feed_latency_ms: number;
  ticks_per_sec: number;
}

export interface CatalogItem {
  symbol: string;
  display_name: string;
  asset_class: AssetClass;
  provider: ProviderName;
  exchange?: string;
  market_timezone: string;
}

export interface PreviewMeta {
  symbol: string;
  display_name: string;
  asset_class: AssetClass;
  provider: ProviderName;
  market_timezone: string;
}

export interface ProviderStatus {
  provider: ProviderName;
  state: FeedState;
  message?: string;
  symbols_count: number;
  reconnect_count: number;
  backfill_count: number;
  filtered_ticks: number;
  avg_latency_ms: number;
  last_tick_ts_ms: number;
  updated_at_ms: number;
}

export interface User {
  id: string;
  username: string;
  display_name: string;
  is_superadmin: boolean;
  totp_enabled: boolean;
  mfa_verified: boolean;
  disabled: boolean;
  permissions: Record<string, string[]>;
  created_at: string;
}

export interface AuthState {
  user: User | null;
  can_live_us: boolean;
  can_edit_watchlist: boolean;
  is_markets_admin: boolean;
  can_ai_gemini?: boolean;
  can_ai_codex?: boolean;
  is_ai_admin?: boolean;
  require_mfa_for_markets: boolean;
}

// --- Phase 2: Markets Intelligence & AI Gateway Types ---

export interface SymbolProfile {
  symbol: string;
  display_name: string;
  asset_class: string;
  sector: string;
  industry: string;
  peers: string[];
  macro_tags: string[];
  description: string;
}

export interface NewsItem {
  id: string;
  symbol: string;
  headline: string;
  summary: string;
  source: string;
  url: string;
  published_at: string;
}

export interface TargetMetrics {
  symbol: string;
  profile: SymbolProfile;
  window_days: number;
  as_of_date: string;
  last_close: number;
  return_7d_pct: number;
  return_window_pct: number;
  volatility_ann_pct: number;
  max_drawdown_pct: number;
  rsi_14: number;
  trend_slope_pct_day: number;
  trend_r2: number;
  dist_sma20_pct: number;
  dist_sma50_pct: number;
  volume_ratio_5v30: number;
  regime: string;
  window_curve_pct: number[];
  window_dates: string[];
  total_daily_bars: number;
}

export interface HistoricalAnalog {
  rank: number;
  symbol: string;
  display_name: string;
  asset_class: string;
  sector: string;
  relationship: 'self_history' | 'direct_peer' | 'same_sector' | 'macro_linked' | 'cross_asset';
  shared_tags: string[];
  window_start: string;
  window_end: string;
  similarity_pct: number;
  shape_corr: number;
  return_cosine: number;
  window_return_pct: number;
  vol_ann_pct: number;
  fwd_5d_pct: number;
  fwd_14d_pct: number;
  fwd_30d_pct: number;
  fwd_30d_max_dd_pct: number;
  window_curve_pct: number[];
  fwd_curve_pct: number[];
}

export interface HorizonStats {
  horizon_days: number;
  sample_count: number;
  median_pct: number;
  mean_pct: number;
  p25_pct: number;
  p75_pct: number;
  positive_rate_pct: number;
}

export interface OutcomeSummary {
  sample_count: number;
  fwd_5d: HorizonStats;
  fwd_14d: HorizonStats;
  fwd_30d: HorizonStats;
  median_fwd_30d_dd_pct: number;
  median_fwd_curve_pct: number[];
  p25_fwd_curve_pct: number[];
  p75_fwd_curve_pct: number[];
}

export interface PeerComparison {
  symbol: string;
  display_name: string;
  sector: string;
  relationship: 'direct_peer' | 'same_sector' | 'macro_anchor';
  return_7d_pct: number;
  return_30d_pct: number;
  alpha_30d_pct: number;
  corr_30d: number;
  shared_tags: string[];
}

export interface IntelSyncStatus {
  syncing: boolean;
  symbols_count: number;
  total_bars: number;
  last_sync_at?: string;
}

export interface SymbolIntelResponse {
  target: TargetMetrics;
  scope: 'all' | 'related';
  analogs: HistoricalAnalog[];
  outcome_summary: OutcomeSummary;
  peers: PeerComparison[];
  news: NewsItem[];
  news_configured: boolean;
  sync: IntelSyncStatus;
  computed_ms: number;
}

export interface CorrelatedPair {
  symbol_a: string;
  symbol_b: string;
  corr_30d: number;
  shared_tags: string[];
}

export interface ConcentrationBucket {
  name: string;
  count: number;
  pct: number;
  symbols: string[];
}

export interface WatchlistMover {
  symbol: string;
  display_name: string;
  sector: string;
  return_7d_pct: number;
  return_30d_pct: number;
  vol_ann_pct: number;
}

export interface WatchlistRiskResponse {
  symbols_analyzed: number;
  avg_pairwise_corr_30d: number;
  crowding_level: 'LOW' | 'MODERATE' | 'HIGH';
  high_corr_pairs: CorrelatedPair[];
  sector_breakdown: ConcentrationBucket[];
  macro_factor_exposure: ConcentrationBucket[];
  movers: WatchlistMover[];
  sync: IntelSyncStatus;
  computed_ms: number;
}

export type AiProviderId = 'gemini' | 'codex';

export interface AiModelOption {
  id: string;
  label: string;
  weight: number;
}

export interface AiProviderInfo {
  id: AiProviderId;
  name: string;
  status: 'ready' | 'unauthenticated' | 'unavailable';
  detail: string;
  models: AiModelOption[];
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

export interface AuditEntry {
  id: number;
  event_type: string;
  user_id?: string;
  username: string;
  ip_address: string;
  details: Record<string, unknown>;
  created_at: string;
}

export interface ServerWSFrame {
  type: 'hello' | 'tick' | 'providers' | 'pong' | 'auth_required';
  server_ts_ms: number;
  client_ts_ms?: number;
  quotes?: SymbolSnapshot[];
  bars?: Bar[];
  providers?: ProviderStatus[];
  symbol?: string;
  message?: string;
}

export type WSConnectionState = 'CONNECTED' | 'CONNECTING' | 'RECONNECTING' | 'STALE';
