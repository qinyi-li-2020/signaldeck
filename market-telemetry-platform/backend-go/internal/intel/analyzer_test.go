package intel

import (
	"math"
	"testing"
	"time"
)

func makeSyntheticSeries(sym string, startDate time.Time, closes []float64) []DailyBar {
	out := make([]DailyBar, len(closes))
	for i, c := range closes {
		out[i] = DailyBar{
			Symbol: sym,
			Date:   startDate.AddDate(0, 0, i),
			Open:   c,
			High:   c * 1.01,
			Low:    c * 0.99,
			Close:  c,
			Volume: 1_000_000,
		}
	}
	return out
}

func TestComputeTargetMetricsAndRegime(t *testing.T) {
	base := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	closes := make([]float64, 60)
	for i := range closes {
		closes[i] = 100.0 * math.Pow(1.005, float64(i))
	}
	bars := makeSyntheticSeries("NVDA", base, closes)
	prof := SymbolProfile{Symbol: "NVDA", DisplayName: "NVIDIA", AssetClass: "equity", Sector: "Technology"}

	tm := ComputeTargetMetrics("NVDA", prof, bars, 30)
	if tm.ReturnWindowPct <= 10 {
		t.Fatalf("expected strong positive 30d return, got %.2f", tm.ReturnWindowPct)
	}
	if tm.TrendR2 < 0.98 {
		t.Fatalf("expected near-1.0 R2 for smooth uptrend, got %.3f", tm.TrendR2)
	}
	if tm.Regime != "Strong Uptrend" {
		t.Fatalf("expected Strong Uptrend regime, got %q", tm.Regime)
	}
	if len(tm.WindowCurvePct) != 30 {
		t.Fatalf("expected 30 curve points, got %d", len(tm.WindowCurvePct))
	}
}

func TestFindHistoricalAnalogsFindsExactPatternAndComputesForwardOutcomes(t *testing.T) {
	base := time.Date(2023, 1, 1, 0, 0, 0, 0, time.UTC)

	// Build a distinctive 30-day V-shaped recovery pattern
	pattern := make([]float64, 30)
	for i := 0; i < 15; i++ {
		pattern[i] = 100.0 - float64(i)*1.2 // -16.8% drop
	}
	for i := 15; i < 30; i++ {
		pattern[i] = pattern[14] + float64(i-14)*1.6 // sharp V recovery
	}

	// Peer symbol has the exact same V-shape at days 20..49, followed by a +15% 30-day rally
	peerCloses := make([]float64, 120)
	for i := 0; i < 20; i++ {
		peerCloses[i] = 50.0 + float64(i%3)*0.2
	}
	for i := 0; i < 30; i++ {
		peerCloses[20+i] = pattern[i] * 2.0
	}
	endVal := peerCloses[49]
	for i := 1; i <= 70; i++ {
		peerCloses[49+i] = endVal * (1.0 + 0.005*float64(i))
	}

	// Target symbol has flat history then ends with the exact V-shape
	targetCloses := make([]float64, 90)
	for i := 0; i < 60; i++ {
		targetCloses[i] = 100.0 + math.Sin(float64(i)/3.0)*2.0
	}
	for i := 0; i < 30; i++ {
		targetCloses[60+i] = pattern[i]
	}

	universe := map[string][]DailyBar{
		"NVDA": makeSyntheticSeries("NVDA", base, targetCloses),
		"AMD":  makeSyntheticSeries("AMD", base, peerCloses),
	}
	profiles := map[string]SymbolProfile{
		"NVDA": {Symbol: "NVDA", DisplayName: "NVIDIA", AssetClass: "equity", Sector: "Technology", Peers: []string{"AMD"}, MacroTags: []string{"ai_capex", "semiconductors"}},
		"AMD":  {Symbol: "AMD", DisplayName: "AMD", AssetClass: "equity", Sector: "Technology", Peers: []string{"NVDA"}, MacroTags: []string{"ai_capex", "semiconductors"}},
	}

	analogs, summary := FindHistoricalAnalogs("NVDA", universe["NVDA"], profiles["NVDA"], universe, profiles, 30, 5, "all")
	if len(analogs) == 0 {
		t.Fatalf("expected at least 1 analog match")
	}
	top := analogs[0]
	if top.Symbol != "AMD" {
		t.Fatalf("expected top analog to be AMD, got %s", top.Symbol)
	}
	if top.ShapeCorr < 0.99 {
		t.Fatalf("expected near-1.0 shape correlation, got %.3f", top.ShapeCorr)
	}
	if top.Relationship != "direct_peer" {
		t.Fatalf("expected direct_peer relationship, got %s", top.Relationship)
	}
	if top.Fwd30dPct < 14.0 || top.Fwd30dPct > 16.0 {
		t.Fatalf("expected ~+15%% fwd 30d return, got %.2f%%", top.Fwd30dPct)
	}
	if summary.SampleCount != len(analogs) || len(summary.MedianFwdCurvePct) != 30 {
		t.Fatalf("unexpected outcome summary: %+v", summary)
	}
}

func TestComputeWatchlistRiskDetectsCrowding(t *testing.T) {
	base := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	c1 := make([]float64, 45)
	c2 := make([]float64, 45)
	c3 := make([]float64, 45)
	c1[0], c2[0], c3[0] = 100, 200, 50
	for i := 1; i < 45; i++ {
		delta := math.Sin(float64(i)*0.7) * 0.02
		c1[i] = c1[i-1] * (1.0 + delta)
		c2[i] = c2[i-1] * (1.0 + delta*1.1)
		c3[i] = c3[i-1] * (1.0 - delta*0.8)
	}
	universe := map[string][]DailyBar{
		"NVDA": makeSyntheticSeries("NVDA", base, c1),
		"SOXX": makeSyntheticSeries("SOXX", base, c2),
		"TLT":  makeSyntheticSeries("TLT", base, c3),
	}
	profiles := map[string]SymbolProfile{
		"NVDA": {Symbol: "NVDA", DisplayName: "NVIDIA", AssetClass: "equity", Sector: "Technology", MacroTags: []string{"ai_capex", "us_rates"}},
		"SOXX": {Symbol: "SOXX", DisplayName: "SOXX", AssetClass: "etf", Sector: "Technology", MacroTags: []string{"ai_capex", "us_rates"}},
		"TLT":  {Symbol: "TLT", DisplayName: "TLT", AssetClass: "etf", Sector: "Fixed Income", MacroTags: []string{"us_rates"}},
	}

	risk := ComputeWatchlistRisk([]string{"NVDA", "SOXX", "TLT"}, universe, profiles)
	if risk.SymbolsAnalyzed != 3 {
		t.Fatalf("expected 3 analyzed symbols, got %d", risk.SymbolsAnalyzed)
	}
	if len(risk.HighCorrPairs) == 0 {
		t.Fatalf("expected high correlation pairs to be detected")
	}
	if risk.HighCorrPairs[0].Corr30d < 0.95 {
		t.Fatalf("expected NVDA/SOXX corr > 0.95, got %.3f", risk.HighCorrPairs[0].Corr30d)
	}
}
