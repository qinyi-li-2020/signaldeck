package engine

import (
	"strings"
	"time"
	_ "time/tzdata" // Embed IANA timezone DB so America/New_York works inside distroless containers

	"market-telemetry-platform/backend-go/internal/feed"
)

type MarketSession string

const (
	Session24x7       MarketSession = "24/7"
	SessionPreMarket  MarketSession = "PRE"
	SessionRegular    MarketSession = "OPEN"
	SessionAfterHours MarketSession = "POST"
	SessionClosed     MarketSession = "CLOSED"
)

var nyLoc = func() *time.Location {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		return time.FixedZone("EST", -5*3600)
	}
	return loc
}()

// CurrentSession computes the current trading session using IANA America/New_York rules,
// including NYSE/NASDAQ full-day holidays and 13:00 ET early-close half-days.
func CurrentSession(asset feed.AssetClass, now time.Time) MarketSession {
	if asset == feed.AssetCrypto {
		return Session24x7
	}
	if asset == feed.AssetCommodity {
		// Spot Gold & FX trade Sun 18:00 ET -> Fri 17:00 ET
		ny := now.In(nyLoc)
		wd := ny.Weekday()
		mins := ny.Hour()*60 + ny.Minute()
		if wd == time.Saturday {
			return SessionClosed
		}
		if wd == time.Sunday && mins < 18*60 {
			return SessionClosed
		}
		if wd == time.Friday && mins >= 17*60 {
			return SessionClosed
		}
		return Session24x7
	}

	// US Equities & ETFs (NYSE / NASDAQ hours in America/New_York)
	ny := now.In(nyLoc)
	wd := ny.Weekday()
	if wd == time.Saturday || wd == time.Sunday {
		return SessionClosed
	}
	if isNYSEHoliday(ny) {
		return SessionClosed
	}

	closeMin := 16 * 60
	afterEndMin := 20 * 60
	if isNYSEHalfDay(ny) {
		closeMin = 13 * 60
		afterEndMin = 17 * 60
	}

	mins := ny.Hour()*60 + ny.Minute()
	switch {
	case mins >= 4*60 && mins < 9*60+30:
		return SessionPreMarket
	case mins >= 9*60+30 && mins < closeMin:
		return SessionRegular
	case mins >= closeMin && mins < afterEndMin:
		return SessionAfterHours
	default:
		return SessionClosed
	}
}

// isNYSEHoliday checks major NYSE/NASDAQ full-day market holidays (observed rules included).
func isNYSEHoliday(ny time.Time) bool {
	y, m, d := ny.Date()
	wd := ny.Weekday()

	// Fixed-date observed holidays (Sat -> Fri, Sun -> Mon)
	isObserved := func(month time.Month, day int) bool {
		t := time.Date(y, month, day, 0, 0, 0, 0, nyLoc)
		switch t.Weekday() {
		case time.Saturday:
			t = t.AddDate(0, 0, -1)
		case time.Sunday:
			t = t.AddDate(0, 0, 1)
		}
		return t.Month() == m && t.Day() == d
	}

	// New Year's Day (Jan 1), Juneteenth (Jun 19), Independence Day (Jul 4), Christmas (Dec 25)
	if isObserved(time.January, 1) || isObserved(time.June, 19) || isObserved(time.July, 4) || isObserved(time.December, 25) {
		return true
	}
	// If Dec 31 is Friday (New Year's Day on Sat next year)
	if m == time.December && d == 31 && wd == time.Friday {
		return true
	}
	// MLK Day: 3rd Monday of January
	if m == time.January && wd == time.Monday && d >= 15 && d <= 21 {
		return true
	}
	// Presidents' Day: 3rd Monday of February
	if m == time.February && wd == time.Monday && d >= 15 && d <= 21 {
		return true
	}
	// Good Friday: 2 days before Easter Sunday (Meeus/Jones/Butcher Gregorian algorithm)
	easter := gregorianEaster(y)
	goodFriday := easter.AddDate(0, 0, -2)
	if goodFriday.Month() == m && goodFriday.Day() == d {
		return true
	}
	// Memorial Day: Last Monday of May
	if m == time.May && wd == time.Monday && d >= 25 {
		return true
	}
	// Labor Day: 1st Monday of September
	if m == time.September && wd == time.Monday && d <= 7 {
		return true
	}
	// Thanksgiving Day: 4th Thursday of November
	if m == time.November && wd == time.Thursday && d >= 22 && d <= 28 {
		return true
	}
	return false
}

// isNYSEHalfDay checks standard 13:00 ET early-close sessions (day after Thanksgiving, July 3, Dec 24).
func isNYSEHalfDay(ny time.Time) bool {
	_, m, d := ny.Date()
	wd := ny.Weekday()
	// Black Friday (Friday after 4th Thursday of Nov)
	if m == time.November && wd == time.Friday && d >= 23 && d <= 29 {
		return true
	}
	// Day before Independence Day (Jul 3 if Mon-Thu)
	if m == time.July && d == 3 && wd >= time.Monday && wd <= time.Thursday {
		return true
	}
	// Christmas Eve (Dec 24 if Mon-Thu)
	if m == time.December && d == 24 && wd >= time.Monday && wd <= time.Thursday {
		return true
	}
	return false
}

func gregorianEaster(year int) time.Time {
	a := year % 19
	b := year / 100
	c := year % 100
	d := b / 4
	e := b % 4
	f := (b + 8) / 25
	g := (b - f + 1) / 3
	h := (19*a + b - d - g + 15) % 30
	i := c / 4
	k := c % 4
	l := (32 + 2*e + 2*i - h - k) % 7
	m := (a + 11*h + 22*l) / 451
	month := (h + l - 7*m + 114) / 31
	day := ((h + l - 7*m + 114) % 31) + 1
	return time.Date(year, time.Month(month), day, 0, 0, 0, 0, nyLoc)
}

// MarketTimezoneFor returns the authoritative native IANA market timezone for a symbol/provider.
func MarketTimezoneFor(provider feed.ProviderName, asset feed.AssetClass, symbol string) string {
	sym := strings.ToUpper(strings.TrimSpace(symbol))
	switch provider {
	case feed.ProviderBinance:
		return "UTC"
	case feed.ProviderAlpaca:
		return "America/New_York"
	case feed.ProviderOanda:
		switch {
		case strings.HasPrefix(sym, "JP225"):
			return "Asia/Tokyo"
		case strings.HasPrefix(sym, "HK33"):
			return "Asia/Hong_Kong"
		case strings.HasPrefix(sym, "AU200"):
			return "Australia/Sydney"
		case strings.HasPrefix(sym, "UK100"):
			return "Europe/London"
		case strings.HasPrefix(sym, "DE30") || strings.HasPrefix(sym, "EU50") || strings.HasPrefix(sym, "FR40"):
			return "Europe/Berlin"
		default:
			// OANDA FX, Spot Gold/Silver, and US Index CFDs use NY 17:00 daily rollover
			return "America/New_York"
		}
	default:
		if asset == feed.AssetCrypto {
			return "UTC"
		}
		return "America/New_York"
	}
}
