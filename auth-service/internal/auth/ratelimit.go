package auth

import (
	"sync"
	"time"
)

// RateLimiter implements a simple sliding-window attempt limiter for login & MFA brute-force protection.
type RateLimiter struct {
	mu       sync.Mutex
	attempts map[string][]time.Time
	limit    int
	window   time.Duration
}

func NewRateLimiter(limit int, window time.Duration) *RateLimiter {
	return &RateLimiter{
		attempts: make(map[string][]time.Time),
		limit:    limit,
		window:   window,
	}
}

func (r *RateLimiter) Allow(key string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()

	now := time.Now()
	cutoff := now.Add(-r.window)

	existing := r.attempts[key]
	pruned := existing[:0]
	for _, ts := range existing {
		if ts.After(cutoff) {
			pruned = append(pruned, ts)
		}
	}

	if len(pruned) >= r.limit {
		r.attempts[key] = pruned
		return false
	}

	pruned = append(pruned, now)
	r.attempts[key] = pruned

	// Opportunistic cleanup to keep memory bounded under scanner attacks
	if len(r.attempts) > 4096 {
		for k, list := range r.attempts {
			if len(list) == 0 || list[len(list)-1].Before(cutoff) {
				delete(r.attempts, k)
			}
		}
	}
	return true
}

func (r *RateLimiter) Reset(key string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.attempts, key)
}
