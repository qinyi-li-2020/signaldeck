package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"coffee-telemetry-platform/backend-go/internal/config"
	"coffee-telemetry-platform/backend-go/internal/cvclient"
	"coffee-telemetry-platform/backend-go/internal/db"
	"coffee-telemetry-platform/backend-go/internal/queue"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrSessionNotFound = errors.New("brew session not found")
	ErrVideoNotFound   = errors.New("video file not found")
)

type BrewService struct {
	pool     *pgxpool.Pool
	authPool *pgxpool.Pool
	queries  *db.Queries
	queue    queue.JobQueue
	cvClient *cvclient.Client
	cfg      *config.Config
	logger   *slog.Logger
}

func NewBrewService(
	pool *pgxpool.Pool,
	q queue.JobQueue,
	cvClient *cvclient.Client,
	cfg *config.Config,
	logger *slog.Logger,
) *BrewService {
	if logger == nil {
		logger = slog.Default()
	}
	return &BrewService{
		pool:     pool,
		queries:  db.New(pool),
		queue:    q,
		cvClient: cvClient,
		cfg:      cfg,
		logger:   logger,
	}
}

type CreateSessionInput struct {
	ID         uuid.UUID
	BeanID     *uuid.UUID
	BagID      *uuid.UUID
	Title      string
	RecordedAt time.Time
	VideoPath  string // Relative path stored in DB, e.g. videos/<uuid>.mp4
	Metadata   map[string]any
	ROICorners [][2]float64
}

type UpdateSessionInput struct {
	Title      *string
	RecordedAt *time.Time
	BeanIDSet  bool
	BeanID     *uuid.UUID
	BagIDSet   bool
	BagID      *uuid.UUID
	RoastDate  *string
	Metadata   map[string]any
}

type SessionListResult struct {
	Items  []db.BrewSession `json:"items"`
	Total  int64            `json:"total"`
	Limit  int32            `json:"limit"`
	Offset int32            `json:"offset"`
}

type SessionDetailResult struct {
	Session db.BrewSession      `json:"session"`
	Points  []db.BrewCurvePoint `json:"points"`
}

type HealthStatus struct {
	Status   string `json:"status"`
	Postgres string `json:"postgres"`
	CVWorker string `json:"cv_worker"`
}

func (s *BrewService) CreateSession(ctx context.Context, input CreateSessionInput) (db.BrewSession, error) {
	summaryMap := make(map[string]any)
	for k, v := range input.Metadata {
		summaryMap[k] = v
	}
	if len(input.ROICorners) == 4 {
		summaryMap["roi_corners"] = input.ROICorners
	}

	beanID := input.BeanID
	if beanID == nil {
		if rawID, ok := summaryMap["bean_id"].(string); ok && rawID != "" {
			if parsed, err := uuid.Parse(rawID); err == nil {
				beanID = &parsed
			}
		}
	}
	delete(summaryMap, "bean_id")

	bagID := input.BagID
	if bagID == nil {
		if rawID, ok := summaryMap["bag_id"].(string); ok && rawID != "" {
			if parsed, err := uuid.Parse(rawID); err == nil {
				bagID = &parsed
			}
		}
	}
	delete(summaryMap, "bag_id")

	// If an explicit bag_id is supplied, resolve its parent bean_id & roast_date first.
	var resolvedBag *db.CoffeeBeanBag
	if bagID != nil {
		bag, bagErr := s.GetBag(ctx, *bagID)
		if bagErr != nil {
			return db.BrewSession{}, fmt.Errorf("resolve coffee bean bag: %w", bagErr)
		}
		resolvedBag = &bag
		bID := bag.BeanID
		beanID = &bID
		if bag.RoastDate != "" {
			if _, hasRD := summaryMap["roast_date"]; !hasRD {
				summaryMap["roast_date"] = bag.RoastDate
			}
		}
	}

	resolvedBeanID, err := s.resolveOrCreateBeanFromMetadata(ctx, beanID, summaryMap)
	if err != nil {
		return db.BrewSession{}, fmt.Errorf("resolve coffee bean: %w", err)
	}

	if resolvedBag == nil && resolvedBeanID != nil {
		roastDate, _ := summaryMap["roast_date"].(string)
		if roastDate == "" {
			if bp, ok := summaryMap["bean_profile"].(map[string]any); ok {
				roastDate, _ = bp["roast_date"].(string)
			}
		}
		if autoBag, bagErr := s.resolveOrCreateBag(ctx, nil, resolvedBeanID, roastDate); bagErr == nil && autoBag != nil {
			resolvedBag = autoBag
		}
	}

	var finalBagID *uuid.UUID
	if resolvedBag != nil {
		idCopy := resolvedBag.ID
		finalBagID = &idCopy
		if bp, ok := summaryMap["bean_profile"].(map[string]any); ok {
			bp["bag_id"] = resolvedBag.ID.String()
			if resolvedBag.RoastDate != "" {
				bp["roast_date"] = resolvedBag.RoastDate
				summaryMap["roast_date"] = resolvedBag.RoastDate
			}
		}
	}

	summaryBytes, err := json.Marshal(summaryMap)
	if err != nil {
		return db.BrewSession{}, fmt.Errorf("marshal initial summary: %w", err)
	}

	session, err := s.queries.CreateBrewSession(ctx, db.CreateBrewSessionParams{
		ID:         input.ID,
		BeanID:     resolvedBeanID,
		BagID:      finalBagID,
		Title:      input.Title,
		RecordedAt: input.RecordedAt,
		VideoPath:  input.VideoPath,
		Status:     "queued",
		Summary:    summaryBytes,
	})
	if err != nil {
		return db.BrewSession{}, fmt.Errorf("insert brew session: %w", err)
	}

	if err := s.queue.Enqueue(ctx, session.ID); err != nil {
		s.logger.Warn("failed to enqueue brew session immediately; will recover on restart", "session_id", session.ID, "error", err)
	}

	return session, nil
}

func (s *BrewService) UpdateSession(ctx context.Context, id uuid.UUID, input UpdateSessionInput) (db.BrewSession, error) {
	existing, err := s.queries.GetBrewSessionByID(ctx, id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return db.BrewSession{}, ErrSessionNotFound
		}
		return db.BrewSession{}, fmt.Errorf("load session for update: %w", err)
	}

	title := existing.Title
	if input.Title != nil {
		title = *input.Title
	}
	recordedAt := existing.RecordedAt
	if input.RecordedAt != nil {
		recordedAt = *input.RecordedAt
	}

	patchMap := make(map[string]any)
	for k, v := range input.Metadata {
		// Prevent accidental overwrite of CV telemetry metrics via metadata edit
		switch k {
		case "total_duration_ms", "total_weight_g", "max_flow_gps", "avg_flow_gps", "brew_start_offset_ms", "roi_corners",
			"peak_flow_gps", "time_to_peak_s", "active_duration_ms", "mean_flow_gps", "late_to_mid_flow_ratio", "phases":
			continue
		default:
			patchMap[k] = v
		}
	}

	var existingSummary map[string]any
	if len(existing.Summary) > 0 {
		_ = json.Unmarshal(existing.Summary, &existingSummary)
	}
	if existingSummary == nil {
		existingSummary = map[string]any{}
	}

	nextBeanID := existing.BeanID
	if input.BeanIDSet {
		nextBeanID = input.BeanID
	}
	nextBagID := existing.BagID
	if input.BagIDSet {
		nextBagID = input.BagID
	} else if input.BeanIDSet && (existing.BeanID == nil || nextBeanID == nil || *existing.BeanID != *nextBeanID) {
		// Bean changed without an explicit bag_id: clear stale bag link so it can re-resolve below
		nextBagID = nil
	}

	// Preserve or update roast_date on brew-level summary & bean_profile snapshot
	effectiveRoastDate := ""
	if bp, ok := existingSummary["bean_profile"].(map[string]any); ok {
		if rd, ok := bp["roast_date"].(string); ok {
			effectiveRoastDate = rd
		}
	}
	if rd, ok := existingSummary["roast_date"].(string); ok && effectiveRoastDate == "" {
		effectiveRoastDate = rd
	}
	if input.RoastDate != nil {
		effectiveRoastDate = strings.TrimSpace(*input.RoastDate)
		patchMap["roast_date"] = effectiveRoastDate
	}

	// Resolve explicit bag_id or auto-link bag for (nextBeanID, effectiveRoastDate)
	if nextBagID != nil {
		bag, bagErr := s.GetBag(ctx, *nextBagID)
		if bagErr != nil {
			return db.BrewSession{}, bagErr
		}
		bID := bag.BeanID
		nextBeanID = &bID
		if input.BagIDSet && bag.RoastDate != "" && (input.RoastDate == nil || effectiveRoastDate == "") {
			effectiveRoastDate = bag.RoastDate
			patchMap["roast_date"] = effectiveRoastDate
		}
	} else if nextBeanID != nil && effectiveRoastDate != "" && (!input.BagIDSet || input.RoastDate != nil) {
		if autoBag, bagErr := s.resolveOrCreateBag(ctx, nil, nextBeanID, effectiveRoastDate); bagErr == nil && autoBag != nil {
			idCopy := autoBag.ID
			nextBagID = &idCopy
		}
	}

	if nextBeanID != nil {
		bean, beanErr := s.GetBean(ctx, *nextBeanID)
		if beanErr != nil {
			return db.BrewSession{}, beanErr
		}
		hydrated := beanToProfileMap(bean)
		if effectiveRoastDate != "" {
			hydrated["roast_date"] = effectiveRoastDate
		}
		if nextBagID != nil {
			hydrated["bag_id"] = nextBagID.String()
		}
		patchMap["bean_profile"] = hydrated
	} else if input.BeanIDSet && nextBeanID == nil {
		// Explicitly unlinked bean
		nextBagID = nil
		if effectiveRoastDate != "" {
			patchMap["bean_profile"] = map[string]any{"roast_date": effectiveRoastDate}
		} else {
			patchMap["bean_profile"] = map[string]any{}
		}
	} else if input.RoastDate != nil {
		// Keep existing bean_profile fields, just update roast_date
		mergedBP := map[string]any{}
		if bp, ok := existingSummary["bean_profile"].(map[string]any); ok {
			for k, v := range bp {
				mergedBP[k] = v
			}
		}
		if effectiveRoastDate != "" {
			mergedBP["roast_date"] = effectiveRoastDate
		} else {
			delete(mergedBP, "roast_date")
		}
		patchMap["bean_profile"] = mergedBP
	}

	patchBytes, err := json.Marshal(patchMap)
	if err != nil {
		return db.BrewSession{}, fmt.Errorf("marshal session metadata patch: %w", err)
	}

	updated, err := s.queries.UpdateBrewSessionMetadata(ctx, db.UpdateBrewSessionMetadataParams{
		ID:         id,
		Title:      title,
		RecordedAt: recordedAt,
		BeanID:     nextBeanID,
		BagID:      nextBagID,
		Summary:    patchBytes,
	})
	if err != nil {
		return db.BrewSession{}, fmt.Errorf("update brew session metadata: %w", err)
	}
	return updated, nil
}

// RecoverPending scans the database for queued or processing sessions and re-enqueues them.
func (s *BrewService) RecoverPending(ctx context.Context) error {
	ids, err := s.queries.ListPendingSessionIDs(ctx)
	if err != nil {
		return fmt.Errorf("list pending sessions: %w", err)
	}
	if len(ids) == 0 {
		return nil
	}

	s.logger.Info("recovering unfinished brew sessions", "count", len(ids))
	for _, id := range ids {
		if err := s.queue.Enqueue(ctx, id); err != nil {
			s.logger.Error("failed to re-enqueue recovered session", "session_id", id, "error", err)
		}
	}
	return nil
}

// ProcessSession executes the async CV analysis pipeline and persists curve points in one DB transaction.
func (s *BrewService) ProcessSession(ctx context.Context, sessionID uuid.UUID) error {
	session, err := s.queries.GetBrewSessionByID(ctx, sessionID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			s.logger.Warn("skipping deleted brew session", "session_id", sessionID)
			return nil
		}
		return fmt.Errorf("load brew session: %w", err)
	}

	if _, err := s.queries.UpdateBrewSessionStatus(ctx, db.UpdateBrewSessionStatusParams{
		ID:           sessionID,
		Status:       "processing",
		ErrorMessage: nil,
	}); err != nil {
		return fmt.Errorf("mark session processing: %w", err)
	}

	absVideoPath := s.resolveDiskPath(session.VideoPath)
	if _, err := os.Stat(absVideoPath); err != nil {
		return s.markFailed(sessionID, fmt.Sprintf("video file inaccessible: %v", err))
	}

	roiCorners := extractROICorners(session.Summary)

	cvResp, err := s.cvClient.Analyze(ctx, cvclient.AnalyzeRequest{
		SessionID:        sessionID.String(),
		VideoPath:        absVideoPath,
		SampleIntervalMs: s.cfg.SampleIntervalMs,
		ROICorners:       roiCorners,
	})
	if err != nil {
		if ctx.Err() != nil {
			// Context cancelled due to server shutdown; leave status as processing for recovery on next boot.
			return ctx.Err()
		}
		return s.markFailed(sessionID, err.Error())
	}

	summaryPatch, err := json.Marshal(cvResp.Summary)
	if err != nil {
		return s.markFailed(sessionID, fmt.Sprintf("marshal summary patch: %v", err))
	}

	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return s.markFailed(sessionID, fmt.Sprintf("begin transaction: %v", err))
	}
	defer func() {
		_ = tx.Rollback(ctx)
	}()

	qtx := s.queries.WithTx(tx)

	if err := qtx.DeleteCurvePointsBySession(ctx, sessionID); err != nil {
		return s.markFailed(sessionID, fmt.Sprintf("clear existing curve points: %v", err))
	}

	if len(cvResp.Points) > 0 {
		rows := make([]db.BulkInsertCurvePointsParams, len(cvResp.Points))
		for i, pt := range cvResp.Points {
			rows[i] = db.BulkInsertCurvePointsParams{
				SessionID:   sessionID,
				ElapsedMs:   pt.ElapsedMs,
				WeightG:     pt.WeightG,
				FlowRateGps: pt.FlowRateGps,
			}
		}
		if _, err := qtx.BulkInsertCurvePoints(ctx, rows); err != nil {
			return s.markFailed(sessionID, fmt.Sprintf("copy curve points: %v", err))
		}
	}

	if _, err := qtx.CompleteBrewSession(ctx, db.CompleteBrewSessionParams{
		ID:      sessionID,
		Summary: summaryPatch,
	}); err != nil {
		return s.markFailed(sessionID, fmt.Sprintf("complete session: %v", err))
	}

	if err := tx.Commit(ctx); err != nil {
		return s.markFailed(sessionID, fmt.Sprintf("commit transaction: %v", err))
	}

	return nil
}

func (s *BrewService) markFailed(sessionID uuid.UUID, reason string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if len(reason) > 2000 {
		reason = reason[:2000]
	}
	_, updateErr := s.queries.UpdateBrewSessionStatus(ctx, db.UpdateBrewSessionStatusParams{
		ID:           sessionID,
		Status:       "failed",
		ErrorMessage: &reason,
	})
	if updateErr != nil {
		s.logger.Error("failed to mark brew session as failed", "session_id", sessionID, "error", updateErr)
	}
	return errors.New(reason)
}

func (s *BrewService) ListSessions(ctx context.Context, limit, offset int32) (SessionListResult, error) {
	items, err := s.queries.ListBrewSessions(ctx, db.ListBrewSessionsParams{
		Limit:  limit,
		Offset: offset,
	})
	if err != nil {
		return SessionListResult{}, fmt.Errorf("list brew sessions: %w", err)
	}
	total, err := s.queries.CountBrewSessions(ctx)
	if err != nil {
		return SessionListResult{}, fmt.Errorf("count brew sessions: %w", err)
	}
	return SessionListResult{
		Items:  items,
		Total:  total,
		Limit:  limit,
		Offset: offset,
	}, nil
}

func (s *BrewService) GetSessionDetail(ctx context.Context, id uuid.UUID) (SessionDetailResult, error) {
	session, err := s.queries.GetBrewSessionByID(ctx, id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SessionDetailResult{}, ErrSessionNotFound
		}
		return SessionDetailResult{}, fmt.Errorf("get brew session: %w", err)
	}

	points, err := s.queries.ListCurvePointsBySession(ctx, id)
	if err != nil {
		return SessionDetailResult{}, fmt.Errorf("list curve points: %w", err)
	}

	return SessionDetailResult{
		Session: session,
		Points:  points,
	}, nil
}

func (s *BrewService) ResolveVideoFile(ctx context.Context, id uuid.UUID) (string, error) {
	session, err := s.queries.GetBrewSessionByID(ctx, id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", ErrSessionNotFound
		}
		return "", fmt.Errorf("get brew session: %w", err)
	}

	absPath := s.resolveDiskPath(session.VideoPath)
	if _, err := os.Stat(absPath); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", ErrVideoNotFound
		}
		return "", err
	}
	return absPath, nil
}

func (s *BrewService) ReanalyzeSession(ctx context.Context, id uuid.UUID, roiCorners [][2]float64) (db.BrewSession, error) {
	patch := make(map[string]any)
	if len(roiCorners) == 4 {
		patch["roi_corners"] = roiCorners
	} else if roiCorners != nil && len(roiCorners) == 0 {
		patch["roi_corners"] = nil
	}
	patchBytes, err := json.Marshal(patch)
	if err != nil {
		return db.BrewSession{}, fmt.Errorf("marshal reanalyze patch: %w", err)
	}

	session, err := s.queries.UpdateBrewSessionSummaryAndQueue(ctx, db.UpdateBrewSessionSummaryAndQueueParams{
		ID:      id,
		Summary: patchBytes,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return db.BrewSession{}, ErrSessionNotFound
		}
		return db.BrewSession{}, fmt.Errorf("requeue session: %w", err)
	}

	if err := s.queue.Enqueue(ctx, session.ID); err != nil {
		return db.BrewSession{}, fmt.Errorf("enqueue reanalyze session: %w", err)
	}

	return session, nil
}

func (s *BrewService) DeleteSession(ctx context.Context, id uuid.UUID) error {
	deleted, err := s.queries.DeleteBrewSession(ctx, id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrSessionNotFound
		}
		return fmt.Errorf("delete brew session: %w", err)
	}

	absPath := s.resolveDiskPath(deleted.VideoPath)
	if err := os.Remove(absPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		s.logger.Warn("failed to delete video file from disk", "path", absPath, "error", err)
	}
	return nil
}

func (s *BrewService) Health(ctx context.Context) (HealthStatus, bool) {
	res := HealthStatus{
		Status:   "ok",
		Postgres: "ok",
		CVWorker: "ok",
	}
	healthy := true

	pgCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if err := s.pool.Ping(pgCtx); err != nil {
		res.Postgres = "error: " + err.Error()
		res.Status = "degraded"
		healthy = false
	}

	if err := s.cvClient.Health(ctx); err != nil {
		res.CVWorker = "error: " + err.Error()
		res.Status = "degraded"
		healthy = false
	}

	return res, healthy
}

func (s *BrewService) resolveDiskPath(videoPath string) string {
	// Always resolve basename inside configured VideoStorageDir to prevent path traversal.
	return filepath.Join(s.cfg.VideoStorageDir, filepath.Base(videoPath))
}

func extractROICorners(summary json.RawMessage) [][2]float64 {
	if len(summary) == 0 {
		return nil
	}
	var payload struct {
		ROICorners [][2]float64 `json:"roi_corners"`
	}
	if err := json.Unmarshal(summary, &payload); err != nil {
		return nil
	}
	if len(payload.ROICorners) != 4 {
		return nil
	}
	return payload.ROICorners
}
