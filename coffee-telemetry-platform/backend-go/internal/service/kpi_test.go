package service

import (
	"math"
	"testing"

	"coffee-telemetry-platform/backend-go/internal/db"
)

func TestSavitzkyGolayAndEspressoKPIs(t *testing.T) {
	// Verify exact quadratic preservation
	quad := make([]float64, 25)
	for i := range quad {
		x := float64(i)
		quad[i] = 2.5 - 0.4*x + 0.08*x*x
	}
	smoothed := SavitzkyGolayQuadratic(quad, 9)
	for i := range quad {
		if math.Abs(smoothed[i]-quad[i]) > 1e-9 {
			t.Fatalf("expected exact quadratic preservation at %d: got %f, want %f", i, smoothed[i], quad[i])
		}
	}

	// Verify drip-tail trimming and late-to-mid ratio on a simulated 34s espresso shot
	points := make([]db.BrewCurvePoint, 0, 171)
	weight := 0.0
	for step := 0; step <= 170; step++ {
		ts := float64(step) * 0.2
		var flow float64
		switch {
		case ts < 4.0:
			flow = 0.25 * ts
		case ts < 19.0:
			flow = 1.0
		case ts < 26.0:
			flow = 1.0 + 0.5*((ts-19.0)/7.0)
		case ts < 27.0:
			flow = 0.4
		case ts < 30.0:
			flow = 0.05
		default:
			flow = 0.0
		}
		weight += flow * 0.2
		points = append(points, db.BrewCurvePoint{
			ElapsedMs:   int32(step * 200),
			WeightG:     roundTo(weight, 1),
			FlowRateGps: roundTo(flow, 2),
		})
	}

	kpi := ComputeEspressoKPIs(points)
	if kpi.PeakFlowGps < 1.35 || kpi.PeakFlowGps > 1.55 {
		t.Fatalf("unexpected peak_flow_gps: %f", kpi.PeakFlowGps)
	}
	if kpi.ActiveDurationMs < 25000 || kpi.ActiveDurationMs > 28000 {
		t.Fatalf("expected drip tail trimmed around 26s, got active_duration_ms=%d", kpi.ActiveDurationMs)
	}
	if kpi.LateToMidFlowRatio == nil || *kpi.LateToMidFlowRatio < 1.15 || *kpi.LateToMidFlowRatio > 1.45 {
		t.Fatalf("unexpected late_to_mid_flow_ratio: %v", kpi.LateToMidFlowRatio)
	}
	if kpi.Phases == nil || kpi.Phases.RampEndMs <= 0 || kpi.Phases.TailStartMs < kpi.Phases.PeakMs {
		t.Fatalf("unexpected phases: %+v", kpi.Phases)
	}
}
