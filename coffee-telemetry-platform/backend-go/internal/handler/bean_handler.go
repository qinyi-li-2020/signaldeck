package handler

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"coffee-telemetry-platform/backend-go/internal/service"
)

func (h *BrewHandler) ListBeans(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	items, err := h.svc.ListBeans(r.Context(), q)
	if err != nil {
		h.logger.Error("failed to list coffee beans", "error", err)
		writeError(w, http.StatusInternalServerError, "failed to fetch coffee beans")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *BrewHandler) GetBean(w http.ResponseWriter, r *http.Request) {
	id, err := parseUUIDParam(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid bean id")
		return
	}
	bean, err := h.svc.GetBean(r.Context(), id)
	if err != nil {
		if errors.Is(err, service.ErrBeanNotFound) {
			writeError(w, http.StatusNotFound, "coffee bean not found")
			return
		}
		h.logger.Error("failed to get coffee bean", "bean_id", id, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to fetch coffee bean")
		return
	}
	writeJSON(w, http.StatusOK, bean)
}

func (h *BrewHandler) CreateBean(w http.ResponseWriter, r *http.Request) {
	var body service.BeanInput
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	bean, err := h.svc.CreateBean(r.Context(), body)
	if err != nil {
		switch {
		case errors.Is(err, service.ErrInvalidBean):
			writeError(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, service.ErrBeanAlreadyExists):
			writeError(w, http.StatusConflict, err.Error())
		default:
			h.logger.Error("failed to create coffee bean", "error", err)
			writeError(w, http.StatusInternalServerError, "failed to create coffee bean")
		}
		return
	}

	writeJSON(w, http.StatusCreated, bean)
}

func (h *BrewHandler) UpdateBean(w http.ResponseWriter, r *http.Request) {
	id, err := parseUUIDParam(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid bean id")
		return
	}

	var body service.BeanInput
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	bean, err := h.svc.UpdateBean(r.Context(), id, body)
	if err != nil {
		switch {
		case errors.Is(err, service.ErrInvalidBean):
			writeError(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, service.ErrBeanNotFound):
			writeError(w, http.StatusNotFound, "coffee bean not found")
		case errors.Is(err, service.ErrBeanAlreadyExists):
			writeError(w, http.StatusConflict, err.Error())
		default:
			h.logger.Error("failed to update coffee bean", "bean_id", id, "error", err)
			writeError(w, http.StatusInternalServerError, "failed to update coffee bean")
		}
		return
	}

	writeJSON(w, http.StatusOK, bean)
}

func (h *BrewHandler) DeleteBean(w http.ResponseWriter, r *http.Request) {
	id, err := parseUUIDParam(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid bean id")
		return
	}
	if err := h.svc.DeleteBean(r.Context(), id); err != nil {
		if errors.Is(err, service.ErrBeanNotFound) {
			writeError(w, http.StatusNotFound, "coffee bean not found")
			return
		}
		h.logger.Error("failed to delete coffee bean", "bean_id", id, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to delete coffee bean")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
