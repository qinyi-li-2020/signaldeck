package queue

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestMemoryQueueConcurrencyAndDeduplication(t *testing.T) {
	q := NewMemoryQueue(2, 16, nil)

	var active atomic.Int32
	var maxActive atomic.Int32
	var processed atomic.Int32

	ctx := context.Background()
	err := q.Start(ctx, func(ctx context.Context, id uuid.UUID) error {
		cur := active.Add(1)
		for {
			prev := maxActive.Load()
			if cur <= prev || maxActive.CompareAndSwap(prev, cur) {
				break
			}
		}
		time.Sleep(40 * time.Millisecond)
		active.Add(-1)
		processed.Add(1)
		return nil
	})
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}

	dupID := uuid.New()
	ids := []uuid.UUID{dupID, dupID, uuid.New(), uuid.New(), uuid.New()}
	for _, id := range ids {
		if err := q.Enqueue(ctx, id); err != nil {
			t.Fatalf("Enqueue failed: %v", err)
		}
	}

	deadline := time.Now().Add(2 * time.Second)
	for processed.Load() < 4 && time.Now().Before(deadline) {
		time.Sleep(15 * time.Millisecond)
	}

	q.Stop()

	if got := processed.Load(); got != 4 {
		t.Fatalf("expected 4 unique jobs processed, got %d", got)
	}
	if got := maxActive.Load(); got > 2 {
		t.Fatalf("expected concurrency <= 2, got %d", got)
	}
	if err := q.Enqueue(ctx, uuid.New()); err != ErrQueueStopped {
		t.Fatalf("expected ErrQueueStopped after Stop, got %v", err)
	}
}
