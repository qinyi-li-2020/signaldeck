package cvclient

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

type AnalyzeRequest struct {
	SessionID        string       `json:"session_id"`
	VideoPath        string       `json:"video_path"`
	SampleIntervalMs int          `json:"sample_interval_ms"`
	ROICorners       [][2]float64 `json:"roi_corners"`
}

type ExtractionPhases struct {
	RampEndMs   int32 `json:"ramp_end_ms"`
	PeakMs      int32 `json:"peak_ms"`
	TailStartMs int32 `json:"tail_start_ms"`
}

type AnalyzeSummary struct {
	TotalDurationMs    int32             `json:"total_duration_ms"`
	TotalWeightG       float64           `json:"total_weight_g"`
	MaxFlowGps         float64           `json:"max_flow_gps"`
	AvgFlowGps         float64           `json:"avg_flow_gps"`
	BrewStartOffsetMs  int32             `json:"brew_start_offset_ms,omitempty"`
	PeakFlowGps        float64           `json:"peak_flow_gps"`
	TimeToPeakS        float64           `json:"time_to_peak_s"`
	ActiveDurationMs   int32             `json:"active_duration_ms"`
	MeanFlowGps        float64           `json:"mean_flow_gps"`
	LateToMidFlowRatio *float64          `json:"late_to_mid_flow_ratio,omitempty"`
	Phases             *ExtractionPhases `json:"phases,omitempty"`
}

type CurvePoint struct {
	ElapsedMs   int32   `json:"elapsed_ms"`
	WeightG     float64 `json:"weight_g"`
	FlowRateGps float64 `json:"flow_rate_gps"`
}

type AnalyzeResponse struct {
	SessionID string         `json:"session_id"`
	Summary   AnalyzeSummary `json:"summary"`
	Points    []CurvePoint   `json:"points"`
}

type Client struct {
	baseURL    string
	httpClient *http.Client
}

func New(baseURL string, timeout time.Duration) *Client {
	return &Client{
		baseURL: strings.TrimRight(baseURL, "/"),
		httpClient: &http.Client{
			Timeout: timeout,
		},
	}
}

func (c *Client) Analyze(ctx context.Context, req AnalyzeRequest) (*AnalyzeResponse, error) {
	payload, err := json.Marshal(req)
	if err != nil {
		return nil, fmt.Errorf("marshal analyze request: %w", err)
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/internal/analyze", bytes.NewReader(payload))
	if err != nil {
		return nil, fmt.Errorf("create analyze request: %w", err)
	}
	httpReq.Header.Set("Content-Type", "application/json")

	resp, err := c.httpClient.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("call cv service: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 32*1024*1024))
	if err != nil {
		return nil, fmt.Errorf("read cv response: %w", err)
	}

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("cv service returned status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	var parsed AnalyzeResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, fmt.Errorf("decode cv response: %w", err)
	}
	return &parsed, nil
}

func (c *Client) Health(ctx context.Context) error {
	healthCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(healthCtx, http.MethodGet, c.baseURL+"/health", nil)
	if err != nil {
		return err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("cv health returned status %d", resp.StatusCode)
	}
	return nil
}
