package service

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"coffee-telemetry-platform/backend-go/internal/db"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var (
	ErrBagNotFound = errors.New("coffee bean bag not found")
	ErrInvalidBag  = errors.New("invalid coffee bean bag parameters")
)

type BagInput struct {
	RoastDate  string   `json:"roast_date"`
	BagWeightG *float64 `json:"bag_weight_g"`
	Status     string   `json:"status"`
	OpenedAt   string   `json:"opened_at"`
	Notes      string   `json:"notes"`
}

func normalizeBagInput(in BagInput) (BagInput, error) {
	in.RoastDate = strings.TrimSpace(in.RoastDate)
	in.OpenedAt = strings.TrimSpace(in.OpenedAt)
	in.Notes = strings.TrimSpace(in.Notes)
	in.Status = strings.ToLower(strings.TrimSpace(in.Status))
	if in.Status == "" {
		in.Status = "active"
	}
	switch in.Status {
	case "active", "finished", "frozen":
	default:
		return in, fmt.Errorf("%w: status must be active, finished, or frozen", ErrInvalidBag)
	}
	if in.BagWeightG != nil && *in.BagWeightG <= 0 {
		in.BagWeightG = nil
	}
	return in, nil
}

func (s *BrewService) ListBags(ctx context.Context, beanID *uuid.UUID, status string) ([]db.ListCoffeeBeanBagsRow, error) {
	items, err := s.queries.ListCoffeeBeanBags(ctx, db.ListCoffeeBeanBagsParams{
		BeanID: beanID,
		Status: strings.TrimSpace(status),
	})
	if err != nil {
		return nil, fmt.Errorf("list coffee bean bags: %w", err)
	}
	return items, nil
}

func (s *BrewService) GetBag(ctx context.Context, id uuid.UUID) (db.CoffeeBeanBag, error) {
	bag, err := s.queries.GetCoffeeBeanBagByID(ctx, id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return db.CoffeeBeanBag{}, ErrBagNotFound
		}
		return db.CoffeeBeanBag{}, fmt.Errorf("get coffee bean bag: %w", err)
	}
	return bag, nil
}

func (s *BrewService) CreateBag(ctx context.Context, beanID uuid.UUID, raw BagInput) (db.CoffeeBeanBag, error) {
	if _, err := s.GetBean(ctx, beanID); err != nil {
		return db.CoffeeBeanBag{}, err
	}
	in, err := normalizeBagInput(raw)
	if err != nil {
		return db.CoffeeBeanBag{}, err
	}

	bag, err := s.queries.CreateCoffeeBeanBag(ctx, db.CreateCoffeeBeanBagParams{
		ID:         uuid.New(),
		BeanID:     beanID,
		RoastDate:  in.RoastDate,
		BagWeightG: in.BagWeightG,
		Status:     in.Status,
		OpenedAt:   in.OpenedAt,
		Notes:      in.Notes,
	})
	if err != nil {
		return db.CoffeeBeanBag{}, fmt.Errorf("create coffee bean bag: %w", err)
	}
	return bag, nil
}

func (s *BrewService) UpdateBag(ctx context.Context, id uuid.UUID, raw BagInput) (db.CoffeeBeanBag, error) {
	in, err := normalizeBagInput(raw)
	if err != nil {
		return db.CoffeeBeanBag{}, err
	}

	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return db.CoffeeBeanBag{}, fmt.Errorf("begin bag update tx: %w", err)
	}
	defer func() {
		_ = tx.Rollback(ctx)
	}()

	qtx := s.queries.WithTx(tx)
	bag, err := qtx.UpdateCoffeeBeanBag(ctx, db.UpdateCoffeeBeanBagParams{
		ID:         id,
		RoastDate:  in.RoastDate,
		BagWeightG: in.BagWeightG,
		Status:     in.Status,
		OpenedAt:   in.OpenedAt,
		Notes:      in.Notes,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return db.CoffeeBeanBag{}, ErrBagNotFound
		}
		return db.CoffeeBeanBag{}, fmt.Errorf("update coffee bean bag: %w", err)
	}

	// Keep linked brews' roast_date in sync with the bag's roast_date
	if in.RoastDate != "" {
		bagIDCopy := bag.ID
		if err := qtx.SyncBagRoastDateToSessions(ctx, db.SyncBagRoastDateToSessionsParams{
			BagID:     &bagIDCopy,
			RoastDate: in.RoastDate,
		}); err != nil {
			return db.CoffeeBeanBag{}, fmt.Errorf("sync bag roast date to sessions: %w", err)
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return db.CoffeeBeanBag{}, fmt.Errorf("commit bag update tx: %w", err)
	}
	return bag, nil
}

func (s *BrewService) DeleteBag(ctx context.Context, id uuid.UUID) error {
	if _, err := s.queries.DeleteCoffeeBeanBag(ctx, id); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrBagNotFound
		}
		return fmt.Errorf("delete coffee bean bag: %w", err)
	}
	return nil
}

// resolveOrCreateBag finds an explicit bag_id or auto-links/creates a bag for (beanID, roastDate).
func (s *BrewService) resolveOrCreateBag(
	ctx context.Context,
	explicitBagID *uuid.UUID,
	beanID *uuid.UUID,
	roastDate string,
) (*db.CoffeeBeanBag, error) {
	if explicitBagID != nil {
		bag, err := s.GetBag(ctx, *explicitBagID)
		if err != nil {
			return nil, err
		}
		return &bag, nil
	}
	if beanID == nil {
		return nil, nil
	}
	rd := strings.TrimSpace(roastDate)
	if rd == "" {
		return nil, nil
	}
	existing, err := s.queries.FindCoffeeBeanBagByBeanAndRoastDate(ctx, db.FindCoffeeBeanBagByBeanAndRoastDateParams{
		BeanID:    *beanID,
		RoastDate: rd,
	})
	if err == nil {
		return &existing, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, fmt.Errorf("lookup coffee bean bag: %w", err)
	}
	created, err := s.queries.CreateCoffeeBeanBag(ctx, db.CreateCoffeeBeanBagParams{
		ID:        uuid.New(),
		BeanID:    *beanID,
		RoastDate: rd,
		Status:    "active",
	})
	if err != nil {
		return nil, fmt.Errorf("auto-create coffee bean bag: %w", err)
	}
	return &created, nil
}
