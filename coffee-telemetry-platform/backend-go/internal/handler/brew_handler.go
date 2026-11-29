package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"coffee-telemetry-platform/backend-go/internal/config"
	"coffee-telemetry-platform/backend-go/internal/service"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

type BrewHandler struct {
	svc    *service.BrewService
	cfg    *config.Config
	logger *slog.Logger
}

func NewBrewHandler(svc *service.BrewService, cfg *config.Config, logger *slog.Logger) *BrewHandler {
	if logger == nil {
		logger = slog.Default()
	}
	return &BrewHandler{
		svc:    svc,
		cfg:    cfg,
		logger: logger,
	}
}

func (h *BrewHandler) UploadBrew(w http.ResponseWriter, r *http.Request) {
	// Guard total body size (file limit + 8MB headroom for multipart metadata).
	r.Body = http.MaxBytesReader(w, r.Body, h.cfg.MaxUploadBytes+8*1024*1024)

	mr, err := r.MultipartReader()
	if err != nil {
		writeError(w, http.StatusBadRequest, "expected multipart/form-data request")
		return
	}

	if err := os.MkdirAll(h.cfg.VideoStorageDir, 0o755); err != nil {
		h.logger.Error("failed to ensure video storage dir", "error", err)
		writeError(w, http.StatusInternalServerError, "storage unavailable")
		return
	}

	sessionID := uuid.New()
	var (
		tempFilePath  string
		finalFilePath string
		videoExt      = ".mp4"
		fileReceived  bool
		recordedAtStr string
		title         string
		metadataStr   string
		roiCornersStr string
	)

	cleanup := func() {
		if tempFilePath != "" {
			_ = os.Remove(tempFilePath)
		}
		if finalFilePath != "" {
			_ = os.Remove(finalFilePath)
		}
	}

	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			cleanup()
			writeError(w, http.StatusBadRequest, fmt.Sprintf("invalid multipart stream: %v", err))
			return
		}

		name := part.FormName()
		switch name {
		case "file":
			if fileReceived {
				_ = part.Close()
				cleanup()
				writeError(w, http.StatusBadRequest, "multiple video files are not supported")
				return
			}
			videoExt = sanitizeVideoExt(part.FileName())
			tempFilePath = filepath.Join(h.cfg.VideoStorageDir, sessionID.String()+".uploading")

			out, createErr := os.OpenFile(tempFilePath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
			if createErr != nil {
				_ = part.Close()
				cleanup()
				h.logger.Error("failed to create temp video file", "error", createErr)
				writeError(w, http.StatusInternalServerError, "failed to save uploaded file")
				return
			}

			written, copyErr := io.Copy(out, io.LimitReader(part, h.cfg.MaxUploadBytes+1))
			closeErr := out.Close()
			_ = part.Close()

			if copyErr != nil || closeErr != nil {
				cleanup()
				writeError(w, http.StatusInternalServerError, "failed while streaming video to disk")
				return
			}
			if written == 0 {
				cleanup()
				writeError(w, http.StatusBadRequest, "uploaded video file is empty")
				return
			}
			if written > h.cfg.MaxUploadBytes {
				cleanup()
				writeError(w, http.StatusRequestEntityTooLarge, fmt.Sprintf("video exceeds max upload size of %d MB", h.cfg.MaxUploadBytes/(1024*1024)))
				return
			}
			fileReceived = true

		case "recorded_at":
			val, readErr := readSmallField(part)
			if readErr != nil {
				cleanup()
				writeError(w, http.StatusBadRequest, "failed to read recorded_at")
				return
			}
			recordedAtStr = strings.TrimSpace(val)

		case "title":
			val, readErr := readSmallField(part)
			if readErr != nil {
				cleanup()
				writeError(w, http.StatusBadRequest, "failed to read title")
				return
			}
			title = strings.TrimSpace(val)

		case "metadata":
			val, readErr := readSmallField(part)
			if readErr != nil {
				cleanup()
				writeError(w, http.StatusBadRequest, "failed to read metadata")
				return
			}
			metadataStr = strings.TrimSpace(val)

		case "roi_corners":
			val, readErr := readSmallField(part)
			if readErr != nil {
				cleanup()
				writeError(w, http.StatusBadRequest, "failed to read roi_corners")
				return
			}
			roiCornersStr = strings.TrimSpace(val)

		default:
			_, _ = io.Copy(io.Discard, part)
			_ = part.Close()
		}
	}

	if !fileReceived {
		cleanup()
		writeError(w, http.StatusBadRequest, "missing required form field 'file'")
		return
	}

	var recordedAt time.Time
	if recordedAtStr == "" {
		recordedAt = time.Now().UTC()
	} else {
		parsed, parseErr := time.Parse(time.RFC3339Nano, recordedAtStr)
		if parseErr != nil {
			cleanup()
			writeError(w, http.StatusBadRequest, "recorded_at must be a valid ISO-8601 / RFC3339 timestamp with timezone")
			return
		}
		recordedAt = parsed
	}

	if title == "" {
		title = "Brew " + recordedAt.Format("2006-01-02 15:04")
	}

	var metadata map[string]any
	if metadataStr != "" {
		if err := json.Unmarshal([]byte(metadataStr), &metadata); err != nil {
			cleanup()
			writeError(w, http.StatusBadRequest, "metadata must be a valid JSON object")
			return
		}
	}

	var roiCorners [][2]float64
	if roiCornersStr != "" && roiCornersStr != "null" {
		if err := json.Unmarshal([]byte(roiCornersStr), &roiCorners); err != nil || len(roiCorners) != 4 {
			cleanup()
			writeError(w, http.StatusBadRequest, "roi_corners must be a JSON array of 4 [x, y] coordinate pairs")
			return
		}
	}

	finalFilename := sessionID.String() + videoExt
	finalFilePath = filepath.Join(h.cfg.VideoStorageDir, finalFilename)
	if err := os.Rename(tempFilePath, finalFilePath); err != nil {
		cleanup()
		h.logger.Error("failed to finalize uploaded video", "error", err)
		writeError(w, http.StatusInternalServerError, "failed to finalize video file")
		return
	}
	tempFilePath = ""

	session, err := h.svc.CreateSession(r.Context(), service.CreateSessionInput{
		ID:         sessionID,
		Title:      title,
		RecordedAt: recordedAt,
		VideoPath:  "videos/" + finalFilename,
		Metadata:   metadata,
		ROICorners: roiCorners,
	})
	if err != nil {
		cleanup()
		if errors.Is(err, service.ErrBeanNotFound) {
			writeError(w, http.StatusBadRequest, "referenced coffee bean not found")
			return
		}
		if errors.Is(err, service.ErrBagNotFound) {
			writeError(w, http.StatusBadRequest, "referenced coffee bean bag not found")
			return
		}
		h.logger.Error("failed to create brew session", "error", err)
		writeError(w, http.StatusInternalServerError, "failed to create brew session")
		return
	}

	writeJSON(w, http.StatusAccepted, map[string]any{
		"id":      session.ID,
		"status":  session.Status,
		"session": session,
	})
}

func (h *BrewHandler) ListBrews(w http.ResponseWriter, r *http.Request) {
	limit := int32(20)
	offset := int32(0)

	if qLimit := r.URL.Query().Get("limit"); qLimit != "" {
		if parsed, err := strconv.Atoi(qLimit); err == nil && parsed > 0 {
			if parsed > 100 {
				parsed = 100
			}
			limit = int32(parsed)
		}
	}
	if qOffset := r.URL.Query().Get("offset"); qOffset != "" {
		if parsed, err := strconv.Atoi(qOffset); err == nil && parsed >= 0 {
			offset = int32(parsed)
		}
	}

	res, err := h.svc.ListSessions(r.Context(), limit, offset)
	if err != nil {
		h.logger.Error("failed to list brews", "error", err)
		writeError(w, http.StatusInternalServerError, "failed to fetch brew sessions")
		return
	}

	writeJSON(w, http.StatusOK, res)
}

func (h *BrewHandler) GetBrewDetail(w http.ResponseWriter, r *http.Request) {
	id, err := parseUUIDParam(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid session id")
		return
	}

	detail, err := h.svc.GetSessionDetail(r.Context(), id)
	if err != nil {
		if errors.Is(err, service.ErrSessionNotFound) {
			writeError(w, http.StatusNotFound, "brew session not found")
			return
		}
		h.logger.Error("failed to get brew detail", "session_id", id, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to fetch brew session")
		return
	}

	writeJSON(w, http.StatusOK, detail)
}

func (h *BrewHandler) StreamBrewVideo(w http.ResponseWriter, r *http.Request) {
	id, err := parseUUIDParam(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid session id")
		return
	}

	absPath, err := h.svc.ResolveVideoFile(r.Context(), id)
	if err != nil {
		if errors.Is(err, service.ErrSessionNotFound) || errors.Is(err, service.ErrVideoNotFound) {
			writeError(w, http.StatusNotFound, "video not found")
			return
		}
		h.logger.Error("failed to resolve video file", "session_id", id, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to open video")
		return
	}

	f, err := os.Open(absPath)
	if err != nil {
		writeError(w, http.StatusNotFound, "video file unavailable")
		return
	}
	defer f.Close()

	stat, err := f.Stat()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to stat video")
		return
	}

	if ct := videoContentType(absPath); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	// Allow conditional revalidation (If-Modified-Since via http.ServeContent) while
	// ensuring browsers immediately pick up auto-rotated upright videos after CV processing.
	w.Header().Set("Cache-Control", "private, no-cache")

	// http.ServeContent natively supports HTTP Range requests for seeking.
	http.ServeContent(w, r, filepath.Base(absPath), stat.ModTime(), f)
}

func (h *BrewHandler) ReanalyzeBrew(w http.ResponseWriter, r *http.Request) {
	id, err := parseUUIDParam(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid session id")
		return
	}

	var body struct {
		ROICorners [][2]float64 `json:"roi_corners"`
	}
	if r.Body != nil {
		if decErr := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); decErr != nil && !errors.Is(decErr, io.EOF) {
			writeError(w, http.StatusBadRequest, "invalid JSON body")
			return
		}
	}
	if len(body.ROICorners) != 0 && len(body.ROICorners) != 4 {
		writeError(w, http.StatusBadRequest, "roi_corners must contain exactly 4 [x, y] coordinate pairs")
		return
	}

	session, err := h.svc.ReanalyzeSession(r.Context(), id, body.ROICorners)
	if err != nil {
		if errors.Is(err, service.ErrSessionNotFound) {
			writeError(w, http.StatusNotFound, "brew session not found")
			return
		}
		h.logger.Error("failed to reanalyze brew", "session_id", id, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to requeue brew session")
		return
	}

	writeJSON(w, http.StatusAccepted, map[string]any{
		"id":      session.ID,
		"status":  session.Status,
		"session": session,
	})
}

func (h *BrewHandler) UpdateBrew(w http.ResponseWriter, r *http.Request) {
	id, err := parseUUIDParam(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid session id")
		return
	}

	var raw map[string]json.RawMessage
	if err := json.NewDecoder(io.LimitReader(r.Body, 2<<20)).Decode(&raw); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	var input service.UpdateSessionInput
	if v, ok := raw["title"]; ok {
		var title string
		if err := json.Unmarshal(v, &title); err != nil {
			writeError(w, http.StatusBadRequest, "title must be a string")
			return
		}
		title = strings.TrimSpace(title)
		if title != "" {
			input.Title = &title
		}
	}
	if v, ok := raw["recorded_at"]; ok {
		var ts string
		if err := json.Unmarshal(v, &ts); err != nil {
			writeError(w, http.StatusBadRequest, "recorded_at must be an ISO-8601 string")
			return
		}
		parsed, parseErr := time.Parse(time.RFC3339Nano, strings.TrimSpace(ts))
		if parseErr != nil {
			writeError(w, http.StatusBadRequest, "recorded_at must be a valid RFC3339 timestamp")
			return
		}
		input.RecordedAt = &parsed
	}
	if v, ok := raw["bean_id"]; ok {
		input.BeanIDSet = true
		trimmed := strings.TrimSpace(string(v))
		if trimmed != "null" && trimmed != `""` {
			var idStr string
			if err := json.Unmarshal(v, &idStr); err != nil {
				writeError(w, http.StatusBadRequest, "bean_id must be a UUID string or null")
				return
			}
			if strings.TrimSpace(idStr) != "" {
				parsed, parseErr := uuid.Parse(strings.TrimSpace(idStr))
				if parseErr != nil {
					writeError(w, http.StatusBadRequest, "invalid bean_id UUID")
					return
				}
				input.BeanID = &parsed
			}
		}
	}
	if v, ok := raw["bag_id"]; ok {
		input.BagIDSet = true
		trimmed := strings.TrimSpace(string(v))
		if trimmed != "null" && trimmed != `""` {
			var idStr string
			if err := json.Unmarshal(v, &idStr); err != nil {
				writeError(w, http.StatusBadRequest, "bag_id must be a UUID string or null")
				return
			}
			if strings.TrimSpace(idStr) != "" {
				parsed, parseErr := uuid.Parse(strings.TrimSpace(idStr))
				if parseErr != nil {
					writeError(w, http.StatusBadRequest, "invalid bag_id UUID")
					return
				}
				input.BagID = &parsed
			}
		}
	}
	if v, ok := raw["roast_date"]; ok {
		var rd string
		if strings.TrimSpace(string(v)) != "null" {
			if err := json.Unmarshal(v, &rd); err != nil {
				writeError(w, http.StatusBadRequest, "roast_date must be a string or null")
				return
			}
		}
		rd = strings.TrimSpace(rd)
		input.RoastDate = &rd
	}

	meta := make(map[string]any)
	for _, key := range []string{"brew_setup", "outcome"} {
		if v, ok := raw[key]; ok {
			var obj any
			if err := json.Unmarshal(v, &obj); err != nil {
				writeError(w, http.StatusBadRequest, fmt.Sprintf("invalid %s JSON", key))
				return
			}
			meta[key] = obj
		}
	}
	input.Metadata = meta

	updated, err := h.svc.UpdateSession(r.Context(), id, input)
	if err != nil {
		switch {
		case errors.Is(err, service.ErrSessionNotFound):
			writeError(w, http.StatusNotFound, "brew session not found")
		case errors.Is(err, service.ErrBeanNotFound):
			writeError(w, http.StatusBadRequest, "referenced coffee bean not found")
		case errors.Is(err, service.ErrBagNotFound):
			writeError(w, http.StatusBadRequest, "referenced coffee bean bag not found")
		default:
			h.logger.Error("failed to update brew session", "session_id", id, "error", err)
			writeError(w, http.StatusInternalServerError, "failed to update brew session")
		}
		return
	}

	writeJSON(w, http.StatusOK, updated)
}

func (h *BrewHandler) BackfillKPIs(w http.ResponseWriter, r *http.Request) {
	force := r.URL.Query().Get("force") == "true"
	res, err := h.svc.BackfillEspressoKPIs(r.Context(), force)
	if err != nil {
		h.logger.Error("failed to backfill espresso KPIs", "error", err)
		writeError(w, http.StatusInternalServerError, "failed to backfill espresso KPIs")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *BrewHandler) DeleteBrew(w http.ResponseWriter, r *http.Request) {
	id, err := parseUUIDParam(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid session id")
		return
	}

	if err := h.svc.DeleteSession(r.Context(), id); err != nil {
		if errors.Is(err, service.ErrSessionNotFound) {
			writeError(w, http.StatusNotFound, "brew session not found")
			return
		}
		h.logger.Error("failed to delete brew", "session_id", id, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to delete brew session")
		return
	}

	w.WriteHeader(http.StatusNoContent)
}

func (h *BrewHandler) Health(w http.ResponseWriter, r *http.Request) {
	status, healthy := h.svc.Health(r.Context())
	code := http.StatusOK
	if !healthy {
		code = http.StatusServiceUnavailable
	}
	writeJSON(w, code, status)
}

func parseUUIDParam(r *http.Request, name string) (uuid.UUID, error) {
	return uuid.Parse(chi.URLParam(r, name))
}

func readSmallField(r io.ReadCloser) (string, error) {
	defer r.Close()
	data, err := io.ReadAll(io.LimitReader(r, 1<<20))
	if err != nil {
		return "", err
	}
	return string(data), nil
}

func sanitizeVideoExt(filename string) string {
	ext := strings.ToLower(filepath.Ext(filename))
	switch ext {
	case ".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi":
		return ext
	default:
		return ".mp4"
	}
}

func videoContentType(path string) string {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".mp4", ".m4v":
		return "video/mp4"
	case ".mov":
		return "video/quicktime"
	case ".webm":
		return "video/webm"
	case ".mkv":
		return "video/x-matroska"
	case ".avi":
		return "video/x-msvideo"
	default:
		return mime.TypeByExtension(filepath.Ext(path))
	}
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}
