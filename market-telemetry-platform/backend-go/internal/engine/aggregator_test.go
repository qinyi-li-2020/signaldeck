package engine

import (
	"testing"
	"time"

	"market-telemetry-platform/backend-go/internal/feed"
)

func TestAggregateBars5m(t *testing.T) {
	base := int64(1700000100) // aligned to 5m (divisible by 300)
	bars1m := []feed.Bar{
		{Symbol: "BTCUSDT", Time: base, Open: 100, High: 105, Low: 99, Close: 102, Volume: 10},
		{Symbol: "BTCUSDT", Time: base + 60, Open: 102, High: 108, Low: 101, Close: 104, Volume: 15},
		{Symbol: "BTCUSDT", Time: base + 300, Open: 104, High: 110, Low: 103, Close: 109, Volume: 20},
	}

	out := aggregateBars(bars1m, 300)
	if len(out) != 2 {
		t.Fatalf("got %d bars, want 2", len(out))
	}
	if out[0].Open != 100 || out[0].High != 108 || out[0].Low != 99 || out[0].Close != 104 || out[0].Volume != 25 {
		t.Fatalf("unexpected first 5m bar: %+v", out[0])
	}
	if out[1].Time != base+300 || out[1].Close != 109 {
		t.Fatalf("unexpected second 5m bar: %+v", out[1])
	}
}

func TestCurrentSessionUSRegularAndCrypto(t *testing.T) {
	if got := CurrentSession(feed.AssetCrypto, time.Now()); got != Session24x7 {
		t.Fatalf("crypto session = %s, want 24/7", got)
	}
	// Wednesday 2026-11-25 10:00 America/New_York = 15:00 UTC -> OPEN
	wedRegular := time.Date(2026, 11, 25, 15, 0, 0, 0, time.UTC)
	if got := CurrentSession(feed.AssetEquity, wedRegular); got != SessionRegular {
		t.Fatalf("expected OPEN, got %s", got)
	}
	// Thursday 2026-11-26 (US Thanksgiving) 11:00 EST -> CLOSED
	thanksgiving := time.Date(2026, 11, 26, 16, 0, 0, 0, time.UTC)
	if got := CurrentSession(feed.AssetEquity, thanksgiving); got != SessionClosed {
		t.Fatalf("expected CLOSED on Thanksgiving, got %s", got)
	}
	// Saturday -> CLOSED
	sat := time.Date(2026, 11, 28, 15, 0, 0, 0, time.UTC)
	if got := CurrentSession(feed.AssetETF, sat); got != SessionClosed {
		t.Fatalf("expected CLOSED on Saturday, got %s", got)
	}
}
