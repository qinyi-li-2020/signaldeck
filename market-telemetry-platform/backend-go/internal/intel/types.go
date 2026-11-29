package intel

import "time"

type DailyBar struct {
	Symbol string
	Date   time.Time // UTC midnight date
	Open   float64
	High   float64
	Low    float64
	Close  float64
	Volume float64
	Source string
}

type SymbolProfile struct {
	Symbol      string   `json:"symbol"`
	DisplayName string   `json:"display_name"`
	AssetClass  string   `json:"asset_class"`
	Sector      string   `json:"sector"`
	Industry    string   `json:"industry"`
	Peers       []string `json:"peers"`
	MacroTags   []string `json:"macro_tags"`
	Description string   `json:"description"`
}

type NewsItem struct {
	ID          string    `json:"id"`
	Symbol      string    `json:"symbol"`
	Headline    string    `json:"headline"`
	Summary     string    `json:"summary"`
	Source      string    `json:"source"`
	URL         string    `json:"url"`
	PublishedAt time.Time `json:"published_at"`
}

type TargetMetrics struct {
	Symbol             string        `json:"symbol"`
	Profile            SymbolProfile `json:"profile"`
	WindowDays         int           `json:"window_days"`
	AsOfDate           string        `json:"as_of_date"`
	LastClose          float64       `json:"last_close"`
	Return7dPct        float64       `json:"return_7d_pct"`
	ReturnWindowPct    float64       `json:"return_window_pct"`
	VolatilityAnnPct   float64       `json:"volatility_ann_pct"`
	MaxDrawdownPct     float64       `json:"max_drawdown_pct"`
	RSI14              float64       `json:"rsi_14"`
	TrendSlopePctDay   float64       `json:"trend_slope_pct_day"`
	TrendR2            float64       `json:"trend_r2"`
	DistSMA20Pct       float64       `json:"dist_sma20_pct"`
	DistSMA50Pct       float64       `json:"dist_sma50_pct"`
	VolumeRatio5v30    float64       `json:"volume_ratio_5v30"`
	Regime             string        `json:"regime"`
	WindowCurvePct     []float64     `json:"window_curve_pct"`
	WindowDates        []string      `json:"window_dates"`
	TotalDailyBars     int           `json:"total_daily_bars"`
}

type HistoricalAnalog struct {
	Rank           int       `json:"rank"`
	Symbol         string    `json:"symbol"`
	DisplayName    string    `json:"display_name"`
	AssetClass     string    `json:"asset_class"`
	Sector         string    `json:"sector"`
	Relationship   string    `json:"relationship"` // self_history | direct_peer | same_sector | macro_linked | cross_asset
	SharedTags     []string  `json:"shared_tags"`
	WindowStart    string    `json:"window_start"`
	WindowEnd      string    `json:"window_end"`
	SimilarityPct  float64   `json:"similarity_pct"` // 0..100 composite score
	ShapeCorr      float64   `json:"shape_corr"`     // -1..1 Pearson r
	ReturnCosine   float64   `json:"return_cosine"`  // -1..1 cosine of normalized returns
	WindowReturn   float64   `json:"window_return_pct"`
	VolAnnPct      float64   `json:"vol_ann_pct"`
	Fwd5dPct       float64   `json:"fwd_5d_pct"`
	Fwd14dPct      float64   `json:"fwd_14d_pct"`
	Fwd30dPct      float64   `json:"fwd_30d_pct"`
	Fwd30dMaxDDPct float64   `json:"fwd_30d_max_dd_pct"`
	WindowCurvePct []float64 `json:"window_curve_pct"`
	FwdCurvePct    []float64 `json:"fwd_curve_pct"` // +1..+30 trading day cumulative % from window end
}

type HorizonStats struct {
	HorizonDays  int     `json:"horizon_days"`
	SampleCount  int     `json:"sample_count"`
	MedianPct    float64 `json:"median_pct"`
	MeanPct      float64 `json:"mean_pct"`
	P25Pct       float64 `json:"p25_pct"`
	P75Pct       float64 `json:"p75_pct"`
	PositiveRate float64 `json:"positive_rate_pct"`
}

type OutcomeSummary struct {
	SampleCount       int          `json:"sample_count"`
	Fwd5d             HorizonStats `json:"fwd_5d"`
	Fwd14d            HorizonStats `json:"fwd_14d"`
	Fwd30d            HorizonStats `json:"fwd_30d"`
	MedianFwd30dDDPct float64      `json:"median_fwd_30d_dd_pct"`
	MedianFwdCurvePct []float64    `json:"median_fwd_curve_pct"`
	P25FwdCurvePct    []float64    `json:"p25_fwd_curve_pct"`
	P75FwdCurvePct    []float64    `json:"p75_fwd_curve_pct"`
}

type PeerComparison struct {
	Symbol       string   `json:"symbol"`
	DisplayName  string   `json:"display_name"`
	Sector       string   `json:"sector"`
	Relationship string   `json:"relationship"` // direct_peer | same_sector | macro_anchor
	Return7dPct  float64  `json:"return_7d_pct"`
	Return30dPct float64  `json:"return_30d_pct"`
	Alpha30dPct  float64  `json:"alpha_30d_pct"` // target 30d - peer 30d
	Corr30d      float64  `json:"corr_30d"`      // Pearson r of daily returns over 30d
	SharedTags   []string `json:"shared_tags"`
}

type SyncStatus struct {
	Syncing      bool   `json:"syncing"`
	SymbolsCount int    `json:"symbols_count"`
	TotalBars    int    `json:"total_bars"`
	LastSyncAt   string `json:"last_sync_at,omitempty"`
}

type SymbolIntelResponse struct {
	Target         TargetMetrics      `json:"target"`
	Scope          string             `json:"scope"`
	Analogs        []HistoricalAnalog `json:"analogs"`
	OutcomeSummary OutcomeSummary     `json:"outcome_summary"`
	Peers          []PeerComparison   `json:"peers"`
	News           []NewsItem         `json:"news"`
	NewsConfigured bool               `json:"news_configured"`
	Sync           SyncStatus         `json:"sync"`
	ComputedMs     int64              `json:"computed_ms"`
}

type CorrelatedPair struct {
	SymbolA    string   `json:"symbol_a"`
	SymbolB    string   `json:"symbol_b"`
	Corr30d    float64  `json:"corr_30d"`
	SharedTags []string `json:"shared_tags"`
}

type ConcentrationBucket struct {
	Name    string   `json:"name"`
	Count   int      `json:"count"`
	Pct     float64  `json:"pct"`
	Symbols []string `json:"symbols"`
}

type WatchlistMover struct {
	Symbol       string  `json:"symbol"`
	DisplayName  string  `json:"display_name"`
	Sector       string  `json:"sector"`
	Return7dPct  float64 `json:"return_7d_pct"`
	Return30dPct float64 `json:"return_30d_pct"`
	VolAnnPct    float64 `json:"vol_ann_pct"`
}

type WatchlistRiskResponse struct {
	SymbolsAnalyzed    int                   `json:"symbols_analyzed"`
	AvgPairwiseCorr30d float64               `json:"avg_pairwise_corr_30d"`
	CrowdingLevel      string                `json:"crowding_level"` // LOW | MODERATE | HIGH
	HighCorrPairs      []CorrelatedPair      `json:"high_corr_pairs"`
	SectorBreakdown    []ConcentrationBucket `json:"sector_breakdown"`
	MacroFactorExposure []ConcentrationBucket `json:"macro_factor_exposure"`
	Movers             []WatchlistMover      `json:"movers"`
	Sync               SyncStatus            `json:"sync"`
	ComputedMs         int64                 `json:"computed_ms"`
}
