package intel

import (
	"math"
	"sort"
	"strings"
)

const (
	defaultForwardHorizon = 30
)

func round2(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return math.Round(v*100) / 100
}

func round3(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return math.Round(v*1000) / 1000
}

// ComputeTargetMetrics summarizes the symbol's recent window trajectory, technical regime,
// realized volatility, RSI-14, linear trend slope/R2, and normalized return curve.
func ComputeTargetMetrics(symbol string, profile SymbolProfile, bars []DailyBar, window int) TargetMetrics {
	if window < 10 {
		window = 30
	}
	n := len(bars)
	tm := TargetMetrics{
		Symbol:         symbol,
		Profile:        profile,
		WindowDays:     window,
		TotalDailyBars: n,
		Regime:         "Insufficient Data",
		WindowCurvePct: []float64{},
		WindowDates:    []string{},
	}
	if n < 2 {
		return tm
	}

	last := bars[n-1]
	tm.AsOfDate = last.Date.UTC().Format("2006-01-02")
	tm.LastClose = round2(last.Close)

	// 7-day trading return (or available slice)
	idx7 := n - 8
	if idx7 < 0 {
		idx7 = 0
	}
	if bars[idx7].Close > 0 {
		tm.Return7dPct = round2(((last.Close - bars[idx7].Close) / bars[idx7].Close) * 100.0)
	}

	// Effective window slice
	start := n - window
	if start < 0 {
		start = 0
	}
	winBars := bars[start:]
	baseClose := winBars[0].Close
	if baseClose > 0 {
		tm.ReturnWindowPct = round2(((last.Close - baseClose) / baseClose) * 100.0)
	}

	// Normalized curve (%) + dates
	curve := make([]float64, len(winBars))
	dates := make([]string, len(winBars))
	for i, b := range winBars {
		if baseClose > 0 {
			curve[i] = round2(((b.Close - baseClose) / baseClose) * 100.0)
		}
		dates[i] = b.Date.UTC().Format("2006-01-02")
	}
	tm.WindowCurvePct = curve
	tm.WindowDates = dates

	// Realized annualized volatility & max drawdown over the window
	annFactor := 252.0
	if profile.AssetClass == "crypto" {
		annFactor = 365.0
	}
	tm.VolatilityAnnPct = round2(annualizedVolPct(winBars, annFactor))
	tm.MaxDrawdownPct = round2(maxDrawdownPct(winBars))

	// Linear trend slope (%/day) and R^2 on cumulative curve
	slope, r2 := linearRegression(curve)
	tm.TrendSlopePctDay = round3(slope)
	tm.TrendR2 = round3(r2)

	// Wilder RSI-14
	tm.RSI14 = round2(computeRSI(bars, 14))

	// Distance from SMA20 & SMA50
	if sma20 := simpleMovingAvg(bars, 20); sma20 > 0 {
		tm.DistSMA20Pct = round2(((last.Close - sma20) / sma20) * 100.0)
	}
	if sma50 := simpleMovingAvg(bars, 50); sma50 > 0 {
		tm.DistSMA50Pct = round2(((last.Close - sma50) / sma50) * 100.0)
	}

	// Volume ratio (last 5d avg vs 30d avg)
	vol5 := avgVolume(bars, 5)
	vol30 := avgVolume(bars, 30)
	if vol30 > 0 {
		tm.VolumeRatio5v30 = round2(vol5 / vol30)
	}

	tm.Regime = classifyRegime(tm.ReturnWindowPct, tm.Return7dPct, tm.VolatilityAnnPct, tm.TrendR2, tm.RSI14)
	return tm
}

// FindHistoricalAnalogs runs a deterministic rolling-window search across all synced daily bars,
// combining Z-normalized trajectory Pearson correlation, return-vector cosine similarity,
// volatility/return proximity, and structural peer/macro affinity with NMS deduplication.
func FindHistoricalAnalogs(
	targetSym string,
	targetBars []DailyBar,
	targetProfile SymbolProfile,
	universe map[string][]DailyBar,
	profiles map[string]SymbolProfile,
	window int,
	topK int,
	scope string,
) ([]HistoricalAnalog, OutcomeSummary) {
	if window < 10 {
		window = 30
	}
	if topK <= 0 || topK > 16 {
		topK = 8
	}
	scope = strings.ToLower(strings.TrimSpace(scope))
	if scope != "related" {
		scope = "all"
	}

	emptySummary := OutcomeSummary{
		Fwd5d:             HorizonStats{HorizonDays: 5},
		Fwd14d:            HorizonStats{HorizonDays: 14},
		Fwd30d:            HorizonStats{HorizonDays: 30},
		MedianFwdCurvePct: []float64{},
		P25FwdCurvePct:    []float64{},
		P75FwdCurvePct:    []float64{},
	}

	if len(targetBars) < window {
		return []HistoricalAnalog{}, emptySummary
	}

	targetWin := targetBars[len(targetBars)-window:]
	targetCurve := normalizedCurve(targetWin)
	targetRets := dailyReturns(targetWin)
	targetWinRet := targetCurve[len(targetCurve)-1]
	targetAnnFactor := 252.0
	if targetProfile.AssetClass == "crypto" {
		targetAnnFactor = 365.0
	}
	targetVol := annualizedVolPct(targetWin, targetAnnFactor)

	type candidate struct {
		analog    HistoricalAnalog
		endIdx    int
		sortScore float64
	}

	var allCandidates []candidate

	// Deterministic symbol order so ties never flicker
	syms := make([]string, 0, len(universe))
	for sym := range universe {
		syms = append(syms, sym)
	}
	sort.Strings(syms)

	for _, sym := range syms {
		bars := universe[sym]
		// Require at least `window` bars + `defaultForwardHorizon` subsequent bars for empirical outcomes
		if len(bars) < window+defaultForwardHorizon {
			continue
		}

		candProfile := resolveProfile(sym, profiles)
		rel, sharedTags, affinityBonus := classifyRelationship(targetSym, targetProfile, sym, candProfile)
		if scope == "related" && rel == "cross_asset" {
			continue
		}

		// For self-history, leave a gap before the current window so we never match the active move itself
		maxEnd := len(bars) - 1 - defaultForwardHorizon
		if sym == targetSym {
			selfCutoff := len(bars) - 1 - window
			if selfCutoff < maxEnd {
				maxEnd = selfCutoff
			}
		}
		if maxEnd < window-1 {
			continue
		}

		annFactor := 252.0
		if candProfile.AssetClass == "crypto" {
			annFactor = 365.0
		}

		var symCandidates []candidate
		for endIdx := window - 1; endIdx <= maxEnd; endIdx++ {
			startIdx := endIdx - window + 1
			winSlice := bars[startIdx : endIdx+1]
			if winSlice[0].Close <= 0 || winSlice[len(winSlice)-1].Close <= 0 {
				continue
			}

			candCurve := normalizedCurve(winSlice)
			shapeCorr := pearsonCorr(targetCurve, candCurve)
			if math.IsNaN(shapeCorr) || shapeCorr < 0.35 {
				continue
			}

			candRets := dailyReturns(winSlice)
			retCos := cosineSimilarity(targetRets, candRets)
			candWinRet := candCurve[len(candCurve)-1]
			candVol := annualizedVolPct(winSlice, annFactor)

			// Magnitude & volatility proximity (0..1)
			retDiff := math.Abs(targetWinRet - candWinRet)
			retProx := math.Exp(-retDiff / 18.0)

			volScale := math.Max(15.0, targetVol)
			volProx := math.Exp(-math.Abs(targetVol-candVol) / volScale)

			// Composite pure-math score (0..100) + gentle structural affinity boost (capped at 100)
			shapeNorm := (shapeCorr + 1.0) / 2.0
			cosNorm := (retCos + 1.0) / 2.0
			mathScore := 100.0 * (0.50*shapeNorm + 0.20*cosNorm + 0.18*retProx + 0.12*volProx)
			composite := math.Min(99.9, mathScore+affinityBonus)

			// Empirical forward returns from endIdx
			endClose := bars[endIdx].Close
			fwd5 := pctChange(endClose, bars[endIdx+5].Close)
			fwd14 := pctChange(endClose, bars[endIdx+14].Close)
			fwd30 := pctChange(endClose, bars[endIdx+30].Close)
			fwdSlice := bars[endIdx : endIdx+defaultForwardHorizon+1]
			fwdDD := maxDrawdownFromStartPct(fwdSlice)

			fwdCurve := make([]float64, defaultForwardHorizon)
			for step := 1; step <= defaultForwardHorizon; step++ {
				fwdCurve[step-1] = round2(pctChange(endClose, bars[endIdx+step].Close))
			}

			roundedCurve := make([]float64, len(candCurve))
			for i, v := range candCurve {
				roundedCurve[i] = round2(v)
			}

			symCandidates = append(symCandidates, candidate{
				endIdx:    endIdx,
				sortScore: composite,
				analog: HistoricalAnalog{
					Symbol:         sym,
					DisplayName:    candProfile.DisplayName,
					AssetClass:     candProfile.AssetClass,
					Sector:         candProfile.Sector,
					Relationship:   rel,
					SharedTags:     sharedTags,
					WindowStart:    bars[startIdx].Date.UTC().Format("2006-01-02"),
					WindowEnd:      bars[endIdx].Date.UTC().Format("2006-01-02"),
					SimilarityPct:  round2(composite),
					ShapeCorr:      round3(shapeCorr),
					ReturnCosine:   round3(retCos),
					WindowReturn:   round2(candWinRet),
					VolAnnPct:      round2(candVol),
					Fwd5dPct:       round2(fwd5),
					Fwd14dPct:      round2(fwd14),
					Fwd30dPct:      round2(fwd30),
					Fwd30dMaxDDPct: round2(fwdDD),
					WindowCurvePct: roundedCurve,
					FwdCurvePct:    fwdCurve,
				},
			})
		}

		// Per-symbol Non-Maximum Suppression (keep distinct non-overlapping historical episodes)
		sort.Slice(symCandidates, func(i, j int) bool {
			return symCandidates[i].sortScore > symCandidates[j].sortScore
		})
		minGap := window / 2
		if minGap < 15 {
			minGap = 15
		}
		keptPerSym := make([]candidate, 0, 3)
		for _, c := range symCandidates {
			overlaps := false
			for _, k := range keptPerSym {
				if absInt(c.endIdx-k.endIdx) < minGap {
					overlaps = true
					break
				}
			}
			if !overlaps {
				keptPerSym = append(keptPerSym, c)
				if len(keptPerSym) >= 3 {
					break
				}
			}
		}
		allCandidates = append(allCandidates, keptPerSym...)
	}

	sort.Slice(allCandidates, func(i, j int) bool {
		if allCandidates[i].sortScore != allCandidates[j].sortScore {
			return allCandidates[i].sortScore > allCandidates[j].sortScore
		}
		if allCandidates[i].analog.Symbol != allCandidates[j].analog.Symbol {
			return allCandidates[i].analog.Symbol < allCandidates[j].analog.Symbol
		}
		return allCandidates[i].analog.WindowEnd > allCandidates[j].analog.WindowEnd
	})

	if len(allCandidates) > topK {
		allCandidates = allCandidates[:topK]
	}

	analogs := make([]HistoricalAnalog, len(allCandidates))
	for i, c := range allCandidates {
		a := c.analog
		a.Rank = i + 1
		analogs[i] = a
	}

	return analogs, summarizeAnalogOutcomes(analogs)
}

func summarizeAnalogOutcomes(analogs []HistoricalAnalog) OutcomeSummary {
	n := len(analogs)
	if n == 0 {
		return OutcomeSummary{
			Fwd5d:             HorizonStats{HorizonDays: 5},
			Fwd14d:            HorizonStats{HorizonDays: 14},
			Fwd30d:            HorizonStats{HorizonDays: 30},
			MedianFwdCurvePct: []float64{},
			P25FwdCurvePct:    []float64{},
			P75FwdCurvePct:    []float64{},
		}
	}

	f5 := make([]float64, n)
	f14 := make([]float64, n)
	f30 := make([]float64, n)
	dds := make([]float64, n)
	for i, a := range analogs {
		f5[i] = a.Fwd5dPct
		f14[i] = a.Fwd14dPct
		f30[i] = a.Fwd30dPct
		dds[i] = a.Fwd30dMaxDDPct
	}

	medCurve := make([]float64, defaultForwardHorizon)
	p25Curve := make([]float64, defaultForwardHorizon)
	p75Curve := make([]float64, defaultForwardHorizon)
	stepVals := make([]float64, 0, n)
	for step := 0; step < defaultForwardHorizon; step++ {
		stepVals = stepVals[:0]
		for _, a := range analogs {
			if step < len(a.FwdCurvePct) {
				stepVals = append(stepVals, a.FwdCurvePct[step])
			}
		}
		medCurve[step] = round2(percentile(stepVals, 50))
		p25Curve[step] = round2(percentile(stepVals, 25))
		p75Curve[step] = round2(percentile(stepVals, 75))
	}

	return OutcomeSummary{
		SampleCount:       n,
		Fwd5d:             computeHorizonStats(5, f5),
		Fwd14d:            computeHorizonStats(14, f14),
		Fwd30d:            computeHorizonStats(30, f30),
		MedianFwd30dDDPct: round2(percentile(dds, 50)),
		MedianFwdCurvePct: medCurve,
		P25FwdCurvePct:    p25Curve,
		P75FwdCurvePct:    p75Curve,
	}
}

func computeHorizonStats(days int, vals []float64) HorizonStats {
	n := len(vals)
	if n == 0 {
		return HorizonStats{HorizonDays: days}
	}
	sum := 0.0
	pos := 0
	for _, v := range vals {
		sum += v
		if v > 0 {
			pos++
		}
	}
	return HorizonStats{
		HorizonDays:  days,
		SampleCount:  n,
		MedianPct:    round2(percentile(vals, 50)),
		MeanPct:      round2(sum / float64(n)),
		P25Pct:       round2(percentile(vals, 25)),
		P75Pct:       round2(percentile(vals, 75)),
		PositiveRate: round2((float64(pos) / float64(n)) * 100.0),
	}
}

// ComputePeerComparisons calculates 7d/30d relative strength, alpha spread, and empirical 30d
// daily-return correlation against direct peers, same-sector symbols, and macro anchors.
func ComputePeerComparisons(
	targetSym string,
	targetBars []DailyBar,
	targetProfile SymbolProfile,
	universe map[string][]DailyBar,
	profiles map[string]SymbolProfile,
) []PeerComparison {
	if len(targetBars) < 10 {
		return []PeerComparison{}
	}
	targetRet30 := trailingReturnPct(targetBars, 30)
	targetRetMap := dailyReturnMap(targetBars, 45)

	macroAnchors := []string{"SPY", "QQQ", "TLT", "GLD", "XAUUSD", "BTCUSDT"}

	seen := map[string]bool{targetSym: true}
	type candidatePeer struct {
		sym string
		rel string
	}
	ordered := make([]candidatePeer, 0, 16)

	for _, p := range targetProfile.Peers {
		u := strings.ToUpper(strings.TrimSpace(p))
		if u == "" || seen[u] {
			continue
		}
		if _, ok := universe[u]; ok {
			seen[u] = true
			ordered = append(ordered, candidatePeer{sym: u, rel: "direct_peer"})
		}
	}

	// Add same-sector symbols if not already listed
	sectorSyms := make([]string, 0)
	for sym := range universe {
		if seen[sym] {
			continue
		}
		prof := resolveProfile(sym, profiles)
		if prof.Sector != "" && prof.Sector != "Other" && prof.Sector == targetProfile.Sector {
			sectorSyms = append(sectorSyms, sym)
		}
	}
	sort.Strings(sectorSyms)
	for _, sym := range sectorSyms {
		seen[sym] = true
		ordered = append(ordered, candidatePeer{sym: sym, rel: "same_sector"})
	}

	// Add core macro anchors for cross-asset lead/lag context
	for _, m := range macroAnchors {
		if seen[m] {
			continue
		}
		if _, ok := universe[m]; ok {
			seen[m] = true
			ordered = append(ordered, candidatePeer{sym: m, rel: "macro_anchor"})
		}
	}

	out := make([]PeerComparison, 0, len(ordered))
	for _, item := range ordered {
		bars := universe[item.sym]
		if len(bars) < 10 {
			continue
		}
		prof := resolveProfile(item.sym, profiles)
		ret7 := trailingReturnPct(bars, 7)
		ret30 := trailingReturnPct(bars, 30)
		corr := alignedReturnCorr(targetRetMap, dailyReturnMap(bars, 45), 30)
		out = append(out, PeerComparison{
			Symbol:       item.sym,
			DisplayName:  prof.DisplayName,
			Sector:       prof.Sector,
			Relationship: item.rel,
			Return7dPct:  round2(ret7),
			Return30dPct: round2(ret30),
			Alpha30dPct:  round2(targetRet30 - ret30),
			Corr30d:      round3(corr),
			SharedTags:   intersectStrings(targetProfile.MacroTags, prof.MacroTags),
		})
		if len(out) >= 12 {
			break
		}
	}
	return out
}

// ComputeWatchlistRisk scans the user's watchlist for 30d pairwise correlation crowding,
// sector concentration, and macro-factor overlap.
func ComputeWatchlistRisk(
	symbols []string,
	universe map[string][]DailyBar,
	profiles map[string]SymbolProfile,
) WatchlistRiskResponse {
	valid := make([]string, 0, len(symbols))
	retMaps := make(map[string]map[string]float64, len(symbols))
	movers := make([]WatchlistMover, 0, len(symbols))

	for _, raw := range symbols {
		sym := strings.ToUpper(strings.TrimSpace(raw))
		bars := universe[sym]
		if len(bars) < 12 {
			continue
		}
		valid = append(valid, sym)
		retMaps[sym] = dailyReturnMap(bars, 45)
		prof := resolveProfile(sym, profiles)
		annFactor := 252.0
		if prof.AssetClass == "crypto" {
			annFactor = 365.0
		}
		start := len(bars) - 30
		if start < 0 {
			start = 0
		}
		movers = append(movers, WatchlistMover{
			Symbol:       sym,
			DisplayName:  prof.DisplayName,
			Sector:       prof.Sector,
			Return7dPct:  round2(trailingReturnPct(bars, 7)),
			Return30dPct: round2(trailingReturnPct(bars, 30)),
			VolAnnPct:    round2(annualizedVolPct(bars[start:], annFactor)),
		})
	}

	sort.Slice(movers, func(i, j int) bool {
		return movers[i].Return30dPct > movers[j].Return30dPct
	})

	pairs := make([]CorrelatedPair, 0)
	corrSum := 0.0
	corrCount := 0
	for i := 0; i < len(valid); i++ {
		for j := i + 1; j < len(valid); j++ {
			a, b := valid[i], valid[j]
			r := alignedReturnCorr(retMaps[a], retMaps[b], 30)
			if math.IsNaN(r) {
				continue
			}
			corrSum += r
			corrCount++
			if math.Abs(r) >= 0.60 {
				profA := resolveProfile(a, profiles)
				profB := resolveProfile(b, profiles)
				pairs = append(pairs, CorrelatedPair{
					SymbolA:    a,
					SymbolB:    b,
					Corr30d:    round3(r),
					SharedTags: intersectStrings(profA.MacroTags, profB.MacroTags),
				})
			}
		}
	}
	sort.Slice(pairs, func(i, j int) bool {
		return math.Abs(pairs[i].Corr30d) > math.Abs(pairs[j].Corr30d)
	})
	if len(pairs) > 12 {
		pairs = pairs[:12]
	}

	avgCorr := 0.0
	if corrCount > 0 {
		avgCorr = round3(corrSum / float64(corrCount))
	}
	crowding := "LOW"
	if avgCorr >= 0.50 || len(pairs) >= 6 {
		crowding = "HIGH"
	} else if avgCorr >= 0.32 || len(pairs) >= 3 {
		crowding = "MODERATE"
	}

	// Sector & macro-tag concentration
	sectorMap := make(map[string][]string)
	tagMap := make(map[string][]string)
	for _, sym := range valid {
		prof := resolveProfile(sym, profiles)
		sec := prof.Sector
		if sec == "" {
			sec = "Other"
		}
		sectorMap[sec] = append(sectorMap[sec], sym)
		for _, tag := range prof.MacroTags {
			tagMap[tag] = append(tagMap[tag], sym)
		}
	}

	return WatchlistRiskResponse{
		SymbolsAnalyzed:     len(valid),
		AvgPairwiseCorr30d:  avgCorr,
		CrowdingLevel:       crowding,
		HighCorrPairs:       pairs,
		SectorBreakdown:     buildBuckets(sectorMap, len(valid), 8),
		MacroFactorExposure: buildBuckets(tagMap, len(valid), 10),
		Movers:              movers,
	}
}

func buildBuckets(m map[string][]string, total int, maxItems int) []ConcentrationBucket {
	out := make([]ConcentrationBucket, 0, len(m))
	for name, syms := range m {
		sort.Strings(syms)
		pct := 0.0
		if total > 0 {
			pct = round2((float64(len(syms)) / float64(total)) * 100.0)
		}
		out = append(out, ConcentrationBucket{
			Name:    name,
			Count:   len(syms),
			Pct:     pct,
			Symbols: syms,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Count != out[j].Count {
			return out[i].Count > out[j].Count
		}
		return out[i].Name < out[j].Name
	})
	if len(out) > maxItems {
		out = out[:maxItems]
	}
	return out
}

func resolveProfile(sym string, profiles map[string]SymbolProfile) SymbolProfile {
	if p, ok := profiles[sym]; ok {
		return p
	}
	ac := "equity"
	sector := "Other"
	tags := []string{"us_macro"}
	if strings.HasSuffix(sym, "USDT") || strings.HasSuffix(sym, "USDC") {
		ac = "crypto"
		sector = "Crypto"
		tags = []string{"risk_on_liquidity", "crypto_cycle"}
	} else if sym == "XAUUSD" || sym == "GLD" {
		ac = "commodity"
		sector = "Commodity"
		tags = []string{"inflation_hedge", "usd_inverse"}
	}
	return SymbolProfile{
		Symbol:      sym,
		DisplayName: sym,
		AssetClass:  ac,
		Sector:      sector,
		Peers:       []string{},
		MacroTags:   tags,
	}
}

func classifyRelationship(targetSym string, targetProf SymbolProfile, candSym string, candProf SymbolProfile) (string, []string, float64) {
	shared := intersectStrings(targetProf.MacroTags, candProf.MacroTags)
	if targetSym == candSym {
		return "self_history", shared, 4.5
	}
	for _, p := range targetProf.Peers {
		if strings.EqualFold(p, candSym) {
			return "direct_peer", shared, 4.0
		}
	}
	for _, p := range candProf.Peers {
		if strings.EqualFold(p, targetSym) {
			return "direct_peer", shared, 4.0
		}
	}
	if targetProf.Sector != "" && targetProf.Sector != "Other" && targetProf.Sector == candProf.Sector {
		return "same_sector", shared, 2.5
	}
	if len(shared) >= 2 {
		return "macro_linked", shared, 1.5
	}
	return "cross_asset", shared, 0
}

func normalizedCurve(bars []DailyBar) []float64 {
	out := make([]float64, len(bars))
	if len(bars) == 0 || bars[0].Close <= 0 {
		return out
	}
	base := bars[0].Close
	for i, b := range bars {
		out[i] = ((b.Close - base) / base) * 100.0
	}
	return out
}

func dailyReturns(bars []DailyBar) []float64 {
	if len(bars) < 2 {
		return nil
	}
	out := make([]float64, len(bars)-1)
	for i := 1; i < len(bars); i++ {
		if bars[i-1].Close > 0 {
			out[i-1] = (bars[i].Close - bars[i-1].Close) / bars[i-1].Close
		}
	}
	return out
}

func dailyReturnMap(bars []DailyBar, maxDays int) map[string]float64 {
	n := len(bars)
	if n < 2 {
		return nil
	}
	start := n - maxDays - 1
	if start < 1 {
		start = 1
	}
	out := make(map[string]float64, n-start)
	for i := start; i < n; i++ {
		if bars[i-1].Close > 0 {
			out[bars[i].Date.UTC().Format("2006-01-02")] = (bars[i].Close - bars[i-1].Close) / bars[i-1].Close
		}
	}
	return out
}

func alignedReturnCorr(a, b map[string]float64, maxWindow int) float64 {
	if len(a) == 0 || len(b) == 0 {
		return 0
	}
	dates := make([]string, 0, len(a))
	for d := range a {
		if _, ok := b[d]; ok {
			dates = append(dates, d)
		}
	}
	if len(dates) < 8 {
		return 0
	}
	sort.Strings(dates)
	if len(dates) > maxWindow {
		dates = dates[len(dates)-maxWindow:]
	}
	xs := make([]float64, len(dates))
	ys := make([]float64, len(dates))
	for i, d := range dates {
		xs[i] = a[d]
		ys[i] = b[d]
	}
	r := pearsonCorr(xs, ys)
	if math.IsNaN(r) {
		return 0
	}
	return r
}

func pearsonCorr(x, y []float64) float64 {
	n := len(x)
	if n < 2 || n != len(y) {
		return math.NaN()
	}
	var sumX, sumY float64
	for i := 0; i < n; i++ {
		sumX += x[i]
		sumY += y[i]
	}
	meanX := sumX / float64(n)
	meanY := sumY / float64(n)

	var num, denX, denY float64
	for i := 0; i < n; i++ {
		dx := x[i] - meanX
		dy := y[i] - meanY
		num += dx * dy
		denX += dx * dx
		denY += dy * dy
	}
	if denX <= 1e-12 || denY <= 1e-12 {
		return math.NaN()
	}
	return num / math.Sqrt(denX*denY)
}

func cosineSimilarity(x, y []float64) float64 {
	n := len(x)
	if n == 0 || n != len(y) {
		return 0
	}
	var dot, nx, ny float64
	for i := 0; i < n; i++ {
		dot += x[i] * y[i]
		nx += x[i] * x[i]
		ny += y[i] * y[i]
	}
	if nx <= 1e-12 || ny <= 1e-12 {
		return 0
	}
	return dot / math.Sqrt(nx*ny)
}

func annualizedVolPct(bars []DailyBar, annFactor float64) float64 {
	rets := dailyReturns(bars)
	if len(rets) < 2 {
		return 0
	}
	mean := 0.0
	for _, r := range rets {
		mean += r
	}
	mean /= float64(len(rets))
	var sumSq float64
	for _, r := range rets {
		d := r - mean
		sumSq += d * d
	}
	std := math.Sqrt(sumSq / float64(len(rets)-1))
	return std * math.Sqrt(annFactor) * 100.0
}

func maxDrawdownPct(bars []DailyBar) float64 {
	if len(bars) == 0 {
		return 0
	}
	peak := bars[0].Close
	maxDD := 0.0
	for _, b := range bars {
		if b.Close > peak {
			peak = b.Close
		}
		if peak > 0 {
			dd := ((b.Close - peak) / peak) * 100.0
			if dd < maxDD {
				maxDD = dd
			}
		}
	}
	return maxDD
}

func maxDrawdownFromStartPct(bars []DailyBar) float64 {
	if len(bars) == 0 || bars[0].Close <= 0 {
		return 0
	}
	base := bars[0].Close
	worst := 0.0
	for _, b := range bars[1:] {
		dd := ((b.Close - base) / base) * 100.0
		if dd < worst {
			worst = dd
		}
	}
	return worst
}

func computeRSI(bars []DailyBar, period int) float64 {
	if len(bars) <= period {
		return 50.0
	}
	var avgGain, avgLoss float64
	// Warm up with up to 4*period bars if available for accurate Wilder smoothing
	warmStart := len(bars) - period*4
	if warmStart < 1 || warmStart+period > len(bars) {
		warmStart = 1
	}
	for i := warmStart; i < warmStart+period && i < len(bars); i++ {
		chg := bars[i].Close - bars[i-1].Close
		if chg > 0 {
			avgGain += chg
		} else {
			avgLoss += -chg
		}
	}
	avgGain /= float64(period)
	avgLoss /= float64(period)

	for i := warmStart + period; i < len(bars); i++ {
		chg := bars[i].Close - bars[i-1].Close
		var gain, loss float64
		if chg > 0 {
			gain = chg
		} else {
			loss = -chg
		}
		avgGain = (avgGain*float64(period-1) + gain) / float64(period)
		avgLoss = (avgLoss*float64(period-1) + loss) / float64(period)
	}
	if avgLoss <= 1e-12 {
		return 100.0
	}
	rs := avgGain / avgLoss
	return 100.0 - (100.0 / (1.0 + rs))
}

func simpleMovingAvg(bars []DailyBar, period int) float64 {
	if len(bars) < period || period <= 0 {
		return 0
	}
	sum := 0.0
	for _, b := range bars[len(bars)-period:] {
		sum += b.Close
	}
	return sum / float64(period)
}

func avgVolume(bars []DailyBar, period int) float64 {
	if len(bars) == 0 || period <= 0 {
		return 0
	}
	start := len(bars) - period
	if start < 0 {
		start = 0
	}
	sum := 0.0
	count := 0
	for _, b := range bars[start:] {
		sum += b.Volume
		count++
	}
	if count == 0 {
		return 0
	}
	return sum / float64(count)
}

func linearRegression(y []float64) (slope, r2 float64) {
	n := len(y)
	if n < 2 {
		return 0, 0
	}
	var sumX, sumY float64
	for i := 0; i < n; i++ {
		sumX += float64(i)
		sumY += y[i]
	}
	meanX := sumX / float64(n)
	meanY := sumY / float64(n)

	var num, denX, denY float64
	for i := 0; i < n; i++ {
		dx := float64(i) - meanX
		dy := y[i] - meanY
		num += dx * dy
		denX += dx * dx
		denY += dy * dy
	}
	if denX <= 1e-12 {
		return 0, 0
	}
	slope = num / denX
	if denY <= 1e-12 {
		return slope, 0
	}
	r := num / math.Sqrt(denX*denY)
	return slope, r * r
}

func classifyRegime(retWin, ret7d, volAnn, r2, rsi float64) string {
	switch {
	case retWin >= 10 && r2 >= 0.55 && rsi >= 60:
		return "Strong Uptrend"
	case retWin >= 4 && ret7d < -1.5:
		return "Uptrend Pullback"
	case retWin >= 4:
		return "Constructive Uptrend"
	case retWin <= -10 && volAnn >= 35:
		return "High-Vol Selloff"
	case retWin <= -5 && r2 >= 0.45:
		return "Sustained Downtrend"
	case retWin <= -4 && ret7d > 1.5:
		return "Oversold Bounce"
	case volAnn >= 45 && math.Abs(retWin) < 5:
		return "High-Vol Chop"
	default:
		return "Range-Bound Consolidation"
	}
}

func trailingReturnPct(bars []DailyBar, days int) float64 {
	n := len(bars)
	if n < 2 {
		return 0
	}
	idx := n - 1 - days
	if idx < 0 {
		idx = 0
	}
	if bars[idx].Close <= 0 {
		return 0
	}
	return ((bars[n-1].Close - bars[idx].Close) / bars[idx].Close) * 100.0
}

func pctChange(start, end float64) float64 {
	if start <= 0 {
		return 0
	}
	return ((end - start) / start) * 100.0
}

func percentile(vals []float64, p float64) float64 {
	if len(vals) == 0 {
		return 0
	}
	cp := make([]float64, len(vals))
	copy(cp, vals)
	sort.Float64s(cp)
	if len(cp) == 1 {
		return cp[0]
	}
	pos := (p / 100.0) * float64(len(cp)-1)
	lo := int(math.Floor(pos))
	hi := int(math.Ceil(pos))
	if lo == hi {
		return cp[lo]
	}
	frac := pos - float64(lo)
	return cp[lo]*(1-frac) + cp[hi]*frac
}

func intersectStrings(a, b []string) []string {
	if len(a) == 0 || len(b) == 0 {
		return []string{}
	}
	set := make(map[string]struct{}, len(a))
	for _, s := range a {
		set[s] = struct{}{}
	}
	out := make([]string, 0)
	for _, s := range b {
		if _, ok := set[s]; ok {
			out = append(out, s)
		}
	}
	sort.Strings(out)
	return out
}

func absInt(v int) int {
	if v < 0 {
		return -v
	}
	return v
}
