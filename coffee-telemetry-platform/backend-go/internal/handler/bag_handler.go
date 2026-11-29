package handler

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"coffee-telemetry-platform/backend-go/internal/service"

	"github.com/google/uuid"
)

func (h *BrewHandler) ListBags(w http.ResponseWriter, r *http.Request) {
	var beanID *uuid.UUID
	if rawBeanID := strings.TrimSpace(r.URL.Query().Get("bean_id")); rawBeanID != "" {
		parsed, err := uuid.Parse(rawBeanID)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid bean_id query parameter")
			return
		}
		beanID = &parsed
	}
	status := strings.TrimSpace(r.URL.Query().Get("status"))

	items, err := h.svc.ListBags(r.Context(), beanID, status)
	if err != nil {
		h.logger.Error("failed to list coffee bean bags", "error", err)
		writeError(w, http.StatusInternalServerError, "failed to fetch coffee bean bags")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *BrewHandler) ListBagsByBean(w http.ResponseWriter, r *http.Request) {
	beanID, err := parseUUIDParam(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid bean id")
		return
	}
	status := strings.TrimSpace(r.URL.Query().Get("status"))
	items, err := h.svc.ListBags(r.Context(), &beanID, status)
	if err != nil {
		h.logger.Error("failed to list bags for bean", "bean_id", beanID, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to fetch coffee bean bags")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *BrewHandler) CreateBag(w http.ResponseWriter, r *http.Request) {
	beanID, err := parseUUIDParam(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid bean id")
		return
	}

	var body service.BagInput
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	bag, err := h.svc.CreateBag(r.Context(), beanID, body)
	if err != nil {
		switch {
		case errors.Is(err, service.ErrBeanNotFound):
			writeError(w, http.StatusNotFound, "coffee bean not found")
		case errors.Is(err, service.ErrInvalidBag):
			writeError(w, http.StatusBadRequest, err.Error())
		default:
			h.logger.Error("failed to create coffee bean bag", "bean_id", beanID, "error", err)
			writeError(w, http.StatusInternalServerError, "failed to create coffee bean bag")
		}
		return
	}
	writeJSON(w, http.StatusCreated, bag)
}

func (h *BrewHandler) UpdateBag(w http.ResponseWriter, r *http.Request) {
	id, err := parseUUIDParam(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid bag id")
		return
	}

	var body service.BagInput
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	bag, err := h.svc.UpdateBag(r.Context(), id, body)
	if err != nil {
		switch {
		case errors.Is(err, service.ErrBagNotFound):
			writeError(w, http.StatusNotFound, "coffee bean bag not found")
		case errors.Is(err, service.ErrInvalidBag):
			writeError(w, http.StatusBadRequest, err.Error())
		default:
			h.logger.Error("failed to update coffee bean bag", "bag_id", id, "error", err)
			writeError(w, http.StatusInternalServerError, "failed to update coffee bean bag")
		}
		return
	}
	writeJSON(w, http.StatusOK, bag)
}

func (h *BrewHandler) DeleteBag(w http.ResponseWriter, r *http.Request) {
	id, err := parseUUIDParam(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid bag id")
		return
	}
	if err := h.svc.DeleteBag(r.Context(), id); err != nil {
		if errors.Is(err, service.ErrBagNotFound) {
			writeError(w, http.StatusNotFound, "coffee bean bag not found")
			return
		}
		h.logger.Error("failed to delete coffee bean bag", "bag_id", id, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to delete coffee bean bag")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
