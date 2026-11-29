package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"coffee-telemetry-platform/backend-go/internal/db"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	ErrBeanNotFound      = errors.New("coffee bean not found")
	ErrBeanAlreadyExists = errors.New("a coffee bean with the same roaster, bean name, and version already exists")
	ErrInvalidBean       = errors.New("bean_name is required")
)

type BeanInput struct {
	Roaster      string          `json:"roaster"`
	BeanName     string          `json:"bean_name"`
	Version      string          `json:"version"`
	RoastLevel   string          `json:"roast_level"`
	Origins      json.RawMessage `json:"origins"`
	TastingNotes json.RawMessage `json:"tasting_notes"`
}

func normalizeBeanInput(in BeanInput) (BeanInput, error) {
	in.Roaster = strings.TrimSpace(in.Roaster)
	in.BeanName = strings.TrimSpace(in.BeanName)
	in.Version = strings.TrimSpace(in.Version)
	in.RoastLevel = strings.TrimSpace(in.RoastLevel)

	if in.BeanName == "" {
		return in, ErrInvalidBean
	}
	if in.Version == "" {
		in.Version = "v1"
	}
	if len(in.Origins) == 0 || string(in.Origins) == "null" {
		in.Origins = json.RawMessage("[]")
	}
	if len(in.TastingNotes) == 0 || string(in.TastingNotes) == "null" {
		in.TastingNotes = json.RawMessage("[]")
	}
	return in, nil
}

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

func beanToProfileMap(bean db.CoffeeBean) map[string]any {
	var origins any = []any{}
	if len(bean.Origins) > 0 {
		_ = json.Unmarshal(bean.Origins, &origins)
	}
	var notes any = []any{}
	if len(bean.TastingNotes) > 0 {
		_ = json.Unmarshal(bean.TastingNotes, &notes)
	}
	m := map[string]any{
		"bean_id":       bean.ID.String(),
		"roaster":       bean.Roaster,
		"bean_name":     bean.BeanName,
		"version":       bean.Version,
		"roast_level":   bean.RoastLevel,
		"origins":       origins,
		"tasting_notes": notes,
	}
	return m
}

func (s *BrewService) ListBeans(ctx context.Context, search string) ([]db.ListCoffeeBeansRow, error) {
	items, err := s.queries.ListCoffeeBeans(ctx, strings.TrimSpace(search))
	if err != nil {
		return nil, fmt.Errorf("list coffee beans: %w", err)
	}
	return items, nil
}

func (s *BrewService) GetBean(ctx context.Context, id uuid.UUID) (db.CoffeeBean, error) {
	bean, err := s.queries.GetCoffeeBeanByID(ctx, id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return db.CoffeeBean{}, ErrBeanNotFound
		}
		return db.CoffeeBean{}, fmt.Errorf("get coffee bean: %w", err)
	}
	return bean, nil
}

func (s *BrewService) CreateBean(ctx context.Context, raw BeanInput) (db.CoffeeBean, error) {
	in, err := normalizeBeanInput(raw)
	if err != nil {
		return db.CoffeeBean{}, err
	}

	bean, err := s.queries.CreateCoffeeBean(ctx, db.CreateCoffeeBeanParams{
		ID:           uuid.New(),
		Roaster:      in.Roaster,
		BeanName:     in.BeanName,
		Version:      in.Version,
		RoastLevel:   in.RoastLevel,
		Origins:      in.Origins,
		TastingNotes: in.TastingNotes,
	})
	if err != nil {
		if isUniqueViolation(err) {
			return db.CoffeeBean{}, ErrBeanAlreadyExists
		}
		return db.CoffeeBean{}, fmt.Errorf("create coffee bean: %w", err)
	}
	return bean, nil
}

func (s *BrewService) UpdateBean(ctx context.Context, id uuid.UUID, raw BeanInput) (db.CoffeeBean, error) {
	in, err := normalizeBeanInput(raw)
	if err != nil {
		return db.CoffeeBean{}, err
	}

	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return db.CoffeeBean{}, fmt.Errorf("begin bean update tx: %w", err)
	}
	defer func() {
		_ = tx.Rollback(ctx)
	}()

	qtx := s.queries.WithTx(tx)
	bean, err := qtx.UpdateCoffeeBean(ctx, db.UpdateCoffeeBeanParams{
		ID:           id,
		Roaster:      in.Roaster,
		BeanName:     in.BeanName,
		Version:      in.Version,
		RoastLevel:   in.RoastLevel,
		Origins:      in.Origins,
		TastingNotes: in.TastingNotes,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return db.CoffeeBean{}, ErrBeanNotFound
		}
		if isUniqueViolation(err) {
			return db.CoffeeBean{}, ErrBeanAlreadyExists
		}
		return db.CoffeeBean{}, fmt.Errorf("update coffee bean: %w", err)
	}

	// Propagate bean-level metadata to all linked brew_sessions while preserving each brew's roast_date.
	profilePatchBytes, err := json.Marshal(beanToProfileMap(bean))
	if err != nil {
		return db.CoffeeBean{}, fmt.Errorf("marshal bean profile patch: %w", err)
	}
	beanIDCopy := bean.ID
	if err := qtx.SyncBeanProfileToSessions(ctx, db.SyncBeanProfileToSessionsParams{
		BeanID:      &beanIDCopy,
		BeanProfile: profilePatchBytes,
	}); err != nil {
		return db.CoffeeBean{}, fmt.Errorf("sync bean profile to sessions: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return db.CoffeeBean{}, fmt.Errorf("commit bean update tx: %w", err)
	}

	return bean, nil
}

func (s *BrewService) DeleteBean(ctx context.Context, id uuid.UUID) error {
	if _, err := s.queries.DeleteCoffeeBean(ctx, id); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrBeanNotFound
		}
		return fmt.Errorf("delete coffee bean: %w", err)
	}
	return nil
}

// resolveOrCreateBeanFromMetadata links an explicit bean_id or finds/creates a coffee_beans row
// when bean_profile.bean_name is provided, returning the resolved beanID and hydrated bean_profile map.
func (s *BrewService) resolveOrCreateBeanFromMetadata(
	ctx context.Context,
	explicitBeanID *uuid.UUID,
	summaryMap map[string]any,
) (*uuid.UUID, error) {
	bpRaw, _ := summaryMap["bean_profile"].(map[string]any)
	var roastDate string
	if bpRaw != nil {
		if rd, ok := bpRaw["roast_date"].(string); ok {
			roastDate = strings.TrimSpace(rd)
		}
	}
	if roastDate == "" {
		if rd, ok := summaryMap["roast_date"].(string); ok {
			roastDate = strings.TrimSpace(rd)
		}
	}

	if explicitBeanID != nil {
		bean, err := s.GetBean(ctx, *explicitBeanID)
		if err != nil {
			return nil, err
		}
		hydrated := beanToProfileMap(bean)
		if roastDate != "" {
			hydrated["roast_date"] = roastDate
		}
		summaryMap["bean_profile"] = hydrated
		if roastDate != "" {
			summaryMap["roast_date"] = roastDate
		}
		idCopy := bean.ID
		return &idCopy, nil
	}

	if bpRaw == nil {
		return nil, nil
	}
	beanName, _ := bpRaw["bean_name"].(string)
	beanName = strings.TrimSpace(beanName)
	if beanName == "" {
		return nil, nil
	}

	roaster, _ := bpRaw["roaster"].(string)
	roaster = strings.TrimSpace(roaster)
	version, _ := bpRaw["version"].(string)
	version = strings.TrimSpace(version)
	if version == "" {
		version = "v1"
	}
	roastLevel, _ := bpRaw["roast_level"].(string)
	roastLevel = strings.TrimSpace(roastLevel)

	originsBytes := json.RawMessage("[]")
	if originsVal, ok := bpRaw["origins"]; ok && originsVal != nil {
		if b, err := json.Marshal(originsVal); err == nil {
			originsBytes = b
		}
	}
	notesBytes := json.RawMessage("[]")
	if notesVal, ok := bpRaw["tasting_notes"]; ok && notesVal != nil {
		if b, err := json.Marshal(notesVal); err == nil {
			notesBytes = b
		}
	}

	existing, err := s.queries.FindCoffeeBeanByIdentity(ctx, db.FindCoffeeBeanByIdentityParams{
		Roaster:  roaster,
		BeanName: beanName,
		Version:  version,
	})
	var resolved db.CoffeeBean
	if err == nil {
		resolved = existing
	} else if errors.Is(err, pgx.ErrNoRows) {
		created, createErr := s.CreateBean(ctx, BeanInput{
			Roaster:      roaster,
			BeanName:     beanName,
			Version:      version,
			RoastLevel:   roastLevel,
			Origins:      originsBytes,
			TastingNotes: notesBytes,
		})
		if createErr != nil {
			return nil, createErr
		}
		resolved = created
	} else {
		return nil, fmt.Errorf("lookup coffee bean: %w", err)
	}

	hydrated := beanToProfileMap(resolved)
	if roastDate != "" {
		hydrated["roast_date"] = roastDate
	}
	summaryMap["bean_profile"] = hydrated
	if roastDate != "" {
		summaryMap["roast_date"] = roastDate
	}
	idCopy := resolved.ID
	return &idCopy, nil
}
