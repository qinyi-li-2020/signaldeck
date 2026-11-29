package service

import (
	"context"
	"encoding/json"
	"fmt"
	"math"

	"coffee-telemetry-platform/backend-go/internal/cvclient"
	"coffee-telemetry-platform/backend-go/internal/db"
)

type EspressoKPIPatch struct {
	PeakFlowGps        float64                    `json:"peak_flow_gps"`
	TimeToPeakS        float64                    `json:"time_to_peak_s"`
	ActiveDurationMs   int32                      `json:"active_duration_ms"`
	MeanFlowGps        float64                    `json:"mean_flow_gps"`
	LateToMidFlowRatio *float64                   `json:"late_to_mid_flow_ratio"`
	Phases             *cvclient.ExtractionPhases `json:"phases"`
}

type BackfillResult struct {
	Updated        int `json:"updated"`
	TotalCompleted int `json:"total_completed"`
}

func roundTo(v float64, decimals int) float64 {
	p := math.Pow(10, float64(decimals))
	return math.Round(v*p) / p
}

func solve3x3(a [3][3]float64, b [3]float64) [3]float64 {
	var m [3][4]float64
	for r := 0; r < 3; r++ {
		for c := 0; c < 3; c++ {
			m[r][c] = a[r][c]
		}
		m[r][3] = b[r]
	}

	for col := 0; col < 3; col++ {
		pivotRow := col
		for r := col + 1; r < 3; r++ {
			if math.Abs(m[r][col]) > math.Abs(m[pivotRow][col]) {
				pivotRow = r
			}
		}
		if pivotRow != col {
			m[col], m[pivotRow] = m[pivotRow], m[col]
		}
		pivot := m[col][col]
		if math.Abs(pivot) < 1e-12 {
			return [3]float64{b[0], 0, 0}
		}
		for r := col + 1; r < 3; r++ {
			factor := m[r][col] / pivot
			for c := col; c < 4; c++ {
				m[r][c] -= factor * m[col][c]
			}
		}
	}

	var x [3]float64
	for r := 2; r >= 0; r-- {
		sum := m[r][3]
		for c := r + 1; c < 3; c++ {
			sum -= m[r][c] * x[c]
		}
		x[r] = sum / m[r][r]
	}
	return x
}

func fitQuadratic(ys []float64) [3]float64 {
	n := len(ys)
	s0 := float64(n)
	var s1, s2, s3, s4, b0, b1, b2 float64
	for i := 0; i < n; i++ {
		x := float64(i)
		x2 := x * x
		y := ys[i]
		s1 += x
		s2 += x2
		s3 += x2 * x
		s4 += x2 * x2
		b0 += y
		b1 += x * y
		b2 += x2 * y
	}
	return solve3x3(
		[3][3]float64{
			{s0, s1, s2},
			{s1, s2, s3},
			{s2, s3, s4},
		},
		[3]float64{b0, b1, b2},
	)
}

// SavitzkyGolayQuadratic matches Python cv-worker and frontend telemetry.ts (p=2, scipy 'interp' edges).
func SavitzkyGolayQuadratic(values []float64, requestedWindow int) []float64 {
	n := len(values)
	out := make([]float64, n)
	copy(out, values)
	if n < 5 {
		return out
	}

	win := requestedWindow
	if win > n {
		win = n
	}
	if win%2 == 0 {
		win--
	}
	if win < 5 {
		return out
	}

	m := (win - 1) / 2
	denom := float64((2*m - 1) * (2*m + 1) * (2*m + 3))
	coeffs := make([]float64, win)
	for k := -m; k <= m; k++ {
		coeffs[k+m] = (3.0 * float64(3*m*m+3*m-1-5*k*k)) / denom
	}

	// Left edge quadratic
	la := fitQuadratic(values[:win])
	for i := 0; i < m; i++ {
		x := float64(i)
		out[i] = la[0] + la[1]*x + la[2]*x*x
	}

	// Interior symmetric SG convolution
	for i := m; i < n-m; i++ {
		var acc float64
		for k := -m; k <= m; k++ {
			acc += values[i+k] * coeffs[k+m]
		}
		out[i] = acc
	}

	// Right edge quadratic
	ra := fitQuadratic(values[n-win:])
	for i := n - m; i < n; i++ {
		x := float64(i - (n - win))
		out[i] = ra[0] + ra[1]*x + ra[2]*x*x
	}

	return out
}

// ComputeEspressoKPIs computes deterministic SG-smoothed espresso extraction KPIs & phase markers.
func ComputeEspressoKPIs(points []db.BrewCurvePoint) EspressoKPIPatch {
	n := len(points)
	if n == 0 {
		return EspressoKPIPatch{}
	}

	rawWeights := make([]float64, n)
	rawFlows := make([]float64, n)
	allNonNeg := true
	totalW := 0.0
	for i, p := range points {
		rawWeights[i] = p.WeightG
		rawFlows[i] = p.FlowRateGps
		if p.WeightG < 0 {
			allNonNeg = false
		}
		if p.WeightG > totalW {
			totalW = p.WeightG
		}
	}

	sgFlows := SavitzkyGolayQuadratic(rawFlows, 9)
	sgWeights := SavitzkyGolayQuadratic(rawWeights, 9)
	for i := 0; i < n; i++ {
		if sgFlows[i] < 0 {
			sgFlows[i] = 0
		}
		if allNonNeg && sgWeights[i] < 0 {
			sgWeights[i] = 0
		}
	}

	peakIdx := 0
	for i := 1; i < n; i++ {
		if sgFlows[i] > sgFlows[peakIdx] {
			peakIdx = i
		}
	}
	peakFlow := roundTo(sgFlows[peakIdx], 2)
	peakMs := points[peakIdx].ElapsedMs
	timeToPeakS := roundTo(float64(peakMs)/1000.0, 2)

	rampIdx := 0
	if peakFlow > 0.05 {
		rampThresh := 0.70 * peakFlow
		for i := 0; i <= peakIdx; i++ {
			if sgFlows[i] >= rampThresh {
				rampIdx = i
				break
			}
		}
	}
	rampEndMs := points[rampIdx].ElapsedMs

	tailIdx := n - 1
	if peakFlow > 0.05 && totalW > 0.5 {
		lowFlowAbs := math.Max(0.20, 0.25*peakFlow)
		for i := peakIdx + 1; i < n; i++ {
			wRatio := sgWeights[i] / totalW
			if (sgFlows[i] < lowFlowAbs && wRatio >= 0.85) || (wRatio >= 0.95 && sgFlows[i] < 0.45*peakFlow) {
				tailIdx = i
				break
			}
		}
	}

	tailStartMs := points[tailIdx].ElapsedMs
	activeDurationMs := tailStartMs
	if activeDurationMs <= 0 {
		activeDurationMs = points[n-1].ElapsedMs
	}

	var activeSum float64
	for i := 0; i <= tailIdx; i++ {
		activeSum += sgFlows[i]
	}
	meanFlow := roundTo(activeSum/float64(tailIdx+1), 2)

	var ltmRatio *float64
	if activeDurationMs >= 2000 && tailIdx >= 4 {
		tQ1 := 0.25 * float64(activeDurationMs)
		tQ3 := 0.75 * float64(activeDurationMs)
		var midSum, lateSum float64
		var midCnt, lateCnt int
		for i := 0; i <= tailIdx; i++ {
			t := float64(points[i].ElapsedMs)
			if t >= tQ1 && t <= tQ3 {
				midSum += sgFlows[i]
				midCnt++
			} else if t > tQ3 && t <= float64(activeDurationMs) {
				lateSum += sgFlows[i]
				lateCnt++
			}
		}
		if midCnt > 0 && lateCnt > 0 {
			midMean := midSum / float64(midCnt)
			lateMean := lateSum / float64(lateCnt)
			if midMean >= 0.05 {
				val := roundTo(lateMean/midMean, 2)
				ltmRatio = &val
			}
		}
	}

	return EspressoKPIPatch{
		PeakFlowGps:        peakFlow,
		TimeToPeakS:        timeToPeakS,
		ActiveDurationMs:   activeDurationMs,
		MeanFlowGps:        meanFlow,
		LateToMidFlowRatio: ltmRatio,
		Phases: &cvclient.ExtractionPhases{
			RampEndMs:   rampEndMs,
			PeakMs:      peakMs,
			TailStartMs: tailStartMs,
		},
	}
}

// BackfillEspressoKPIs computes and persists SG espresso KPIs for existing completed sessions.
func (s *BrewService) BackfillEspressoKPIs(ctx context.Context, force bool) (BackfillResult, error) {
	sessions, err := s.queries.ListCompletedSessions(ctx)
	if err != nil {
		return BackfillResult{}, fmt.Errorf("list completed sessions: %w", err)
	}

	res := BackfillResult{TotalCompleted: len(sessions)}
	for _, sess := range sessions {
		if ctx.Err() != nil {
			return res, ctx.Err()
		}
		if !force && summaryHasEspressoKPIs(sess.Summary) {
			continue
		}

		points, err := s.queries.ListCurvePointsBySession(ctx, sess.ID)
		if err != nil || len(points) == 0 {
			continue
		}

		kpiPatch := ComputeEspressoKPIs(points)
		patchBytes, err := json.Marshal(kpiPatch)
		if err != nil {
			continue
		}

		if _, err := s.queries.CompleteBrewSession(ctx, db.CompleteBrewSessionParams{
			ID:      sess.ID,
			Summary: patchBytes,
		}); err != nil {
			s.logger.Warn("failed to backfill espresso KPIs for session", "session_id", sess.ID, "error", err)
			continue
		}
		res.Updated++
	}
	return res, nil
}

func summaryHasEspressoKPIs(raw json.RawMessage) bool {
	if len(raw) == 0 {
		return false
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return false
	}
	_, hasPhases := m["phases"]
	_, hasPeak := m["peak_flow_gps"]
	return hasPhases && hasPeak
}
