package queue

import (
	"context"
	"errors"
	"log/slog"
	"sync"

	"github.com/google/uuid"
)

var (
	ErrQueueStopped = errors.New("job queue is stopped")
	ErrAlreadyStart = errors.New("job queue already started")
)

// MemoryQueue implements JobQueue using a bounded buffered channel and a fixed worker pool.
type MemoryQueue struct {
	concurrency int
	ch          chan uuid.UUID
	stopCh      chan struct{}
	logger      *slog.Logger

	mu       sync.Mutex
	started  bool
	stopped  bool
	inFlight map[uuid.UUID]struct{}
	cancel   context.CancelFunc
	wg       sync.WaitGroup
}

func NewMemoryQueue(concurrency, bufferSize int, logger *slog.Logger) *MemoryQueue {
	if concurrency <= 0 {
		concurrency = 1
	}
	if bufferSize <= 0 {
		bufferSize = 64
	}
	if logger == nil {
		logger = slog.Default()
	}
	return &MemoryQueue{
		concurrency: concurrency,
		ch:          make(chan uuid.UUID, bufferSize),
		stopCh:      make(chan struct{}),
		logger:      logger,
		inFlight:    make(map[uuid.UUID]struct{}),
	}
}

func (m *MemoryQueue) Enqueue(ctx context.Context, sessionID uuid.UUID) error {
	m.mu.Lock()
	if m.stopped {
		m.mu.Unlock()
		return ErrQueueStopped
	}
	if _, exists := m.inFlight[sessionID]; exists {
		m.mu.Unlock()
		return nil
	}
	m.inFlight[sessionID] = struct{}{}
	m.mu.Unlock()

	select {
	case m.ch <- sessionID:
		return nil
	case <-m.stopCh:
		m.clearInFlight(sessionID)
		return ErrQueueStopped
	case <-ctx.Done():
		m.clearInFlight(sessionID)
		return ctx.Err()
	}
}

func (m *MemoryQueue) Start(ctx context.Context, handler JobHandler) error {
	m.mu.Lock()
	if m.started {
		m.mu.Unlock()
		return ErrAlreadyStart
	}
	if m.stopped {
		m.mu.Unlock()
		return ErrQueueStopped
	}
	m.started = true
	workerCtx, cancel := context.WithCancel(ctx)
	m.cancel = cancel
	m.mu.Unlock()

	for i := 0; i < m.concurrency; i++ {
		workerID := i + 1
		m.wg.Add(1)
		go func() {
			defer m.wg.Done()
			m.workerLoop(workerCtx, workerID, handler)
		}()
	}

	m.logger.Info("memory job queue started", "concurrency", m.concurrency, "buffer", cap(m.ch))
	return nil
}

func (m *MemoryQueue) workerLoop(ctx context.Context, workerID int, handler JobHandler) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-m.stopCh:
			return
		case sessionID := <-m.ch:
			m.logger.Info("worker picked up brew session", "worker_id", workerID, "session_id", sessionID)
			func() {
				defer m.clearInFlight(sessionID)
				if err := handler(ctx, sessionID); err != nil {
					m.logger.Error("worker failed brew session", "worker_id", workerID, "session_id", sessionID, "error", err)
				} else {
					m.logger.Info("worker completed brew session", "worker_id", workerID, "session_id", sessionID)
				}
			}()
		}
	}
}

func (m *MemoryQueue) clearInFlight(sessionID uuid.UUID) {
	m.mu.Lock()
	delete(m.inFlight, sessionID)
	m.mu.Unlock()
}

func (m *MemoryQueue) Stop() {
	m.mu.Lock()
	if m.stopped {
		m.mu.Unlock()
		return
	}
	m.stopped = true
	close(m.stopCh)
	if m.cancel != nil {
		m.cancel()
	}
	m.mu.Unlock()

	m.wg.Wait()
	m.logger.Info("memory job queue stopped")
}
