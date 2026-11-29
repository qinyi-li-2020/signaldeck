package feed

import (
	"io"
	"log/slog"
	"testing"
)

func TestOandaInstrumentMapping(t *testing.T) {
	cases := []struct {
		canonical string
		want      string
	}{
		{"XAUUSD", "XAU_USD"},
		{"XAGUSD", "XAG_USD"},
		{"NDQ", "NAS100_USD"},
		{"SPX500", "SPX500_USD"},
		{"USDJPY", "USD_JPY"},
		{"XAU_USD", "XAU_USD"},
	}
	for _, tc := range cases {
		if got := toOandaInstrument(tc.canonical); got != tc.want {
			t.Fatalf("toOandaInstrument(%q) = %q, want %q", tc.canonical, got, tc.want)
		}
	}
}

func TestOandaHandleStreamLine(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	p := NewOandaProvider("tok", "acct", "practice", "", "", logger)

	var trades []TradeTick
	var quotes []QuoteUpdate
	raw := []byte(`{"type":"PRICE","instrument":"XAU_USD","time":"2026-11-26T16:10:01.250000000Z","bids":[{"price":"2654.10","liquidity":100}],"asks":[{"price":"2654.50","liquidity":100}]}`)
	p.handleStreamLine(raw, map[string]string{"XAU_USD": "XAUUSD"}, Callbacks{
		OnTrade: func(tk TradeTick) { trades = append(trades, tk) },
		OnQuote: func(q QuoteUpdate) { quotes = append(quotes, q) },
	})

	if len(quotes) != 1 || quotes[0].Bid != 2654.10 || quotes[0].Ask != 2654.50 {
		t.Fatalf("unexpected quotes: %+v", quotes)
	}
	if len(trades) != 1 || trades[0].Symbol != "XAUUSD" || trades[0].Price != 2654.30 || trades[0].Source != "oanda" {
		t.Fatalf("unexpected trades: %+v", trades)
	}
}
