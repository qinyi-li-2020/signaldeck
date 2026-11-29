package queue

import (
	"context"

	"github.com/google/uuid"
)

// JobHandler processes a single brew session job.
type JobHandler func(ctx context.Context, sessionID uuid.UUID) error

// JobQueue abstracts asynchronous job scheduling so the in-memory channel worker
// can later be swapped for Redis / Kafka / RocketMQ without changing handlers or services.
type JobQueue interface {
	Enqueue(ctx context.Context, sessionID uuid.UUID) error
	Start(ctx context.Context, handler JobHandler) error
	Stop()
}
