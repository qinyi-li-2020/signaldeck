package ws

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"market-telemetry-platform/backend-go/internal/authclient"
	"market-telemetry-platform/backend-go/internal/engine"
	"market-telemetry-platform/backend-go/internal/feed"
)

type ServerFrame struct {
	Type       string                `json:"type"`
	ServerTsMs int64                 `json:"server_ts_ms"`
	ClientTsMs int64                 `json:"client_ts_ms,omitempty"`
	Quotes     []engine.SymbolSnapshot `json:"quotes,omitempty"`
	Bars       []feed.Bar            `json:"bars,omitempty"`
	Providers  []feed.ProviderStatus `json:"providers,omitempty"`
	Symbol     string                `json:"symbol,omitempty"`
	Message    string                `json:"message,omitempty"`
}

type ClientCommand struct {
	Type       string   `json:"type"` // "subscribe", "unsubscribe", "ping"
	Symbols    []string `json:"symbols,omitempty"`
	ClientTsMs int64    `json:"client_ts_ms,omitempty"`
}

type clientConn struct {
	conn           *websocket.Conn
	ip             string
	user           *authclient.User
	canLiveUS      bool
	mu             sync.Mutex
	subs           map[string]struct{}
	pendingQuotes  map[string]engine.SymbolSnapshot
	pendingBars    map[string]feed.Bar
	notifyCh       chan struct{}
	controlCh      chan ServerFrame
	closed         atomic.Bool
}

type Hub struct {
	eng            *engine.Engine
	authClient     *authclient.Client
	allowedOrigins map[string]struct{}
	maxConnsPerIP  int
	coalesceEvery  time.Duration
	logger         *slog.Logger

	mu          sync.RWMutex
	clients     map[*clientConn]struct{}
	connsByIP   map[string]int
	totalFrames atomic.Int64
	droppedSlow atomic.Int64
}

func NewHub(eng *engine.Engine, authClient *authclient.Client, allowedOrigins []string, maxConnsPerIP int, coalesceEvery time.Duration, logger *slog.Logger) *Hub {
	originSet := make(map[string]struct{}, len(allowedOrigins))
	for _, o := range allowedOrigins {
		clean := strings.ToLower(strings.TrimRight(strings.TrimSpace(o), "/"))
		if clean != "" {
			originSet[clean] = struct{}{}
		}
	}
	return &Hub{
		eng:            eng,
		authClient:     authClient,
		allowedOrigins: originSet,
		maxConnsPerIP:  maxConnsPerIP,
		coalesceEvery:  coalesceEvery,
		logger:         logger.With("component", "ws_hub"),
		clients:        make(map[*clientConn]struct{}),
		connsByIP:      make(map[string]int),
	}
}

func (h *Hub) ActiveClients() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.clients)
}

func (h *Hub) Stats() (activeClients int, totalFrames int64, droppedSlow int64) {
	return h.ActiveClients(), h.totalFrames.Load(), h.droppedSlow.Load()
}

// BroadcastEvent queues a coalesced quote/bar update to every subscribed client without ever blocking.
func (h *Hub) BroadcastEvent(ev engine.StreamEvent) {
	h.mu.RLock()
	for c := range h.clients {
		if !c.canLiveUS && ev.AssetClass != feed.AssetCrypto {
			continue
		}
		c.enqueue(ev)
	}
	h.mu.RUnlock()
}

// BroadcastProviderStatus pushes upstream provider state changes immediately to all connected clients.
func (h *Hub) BroadcastProviderStatus(st feed.ProviderStatus) {
	frame := ServerFrame{
		Type:       "providers",
		ServerTsMs: time.Now().UnixMilli(),
		Providers:  []feed.ProviderStatus{st},
	}
	h.mu.RLock()
	for c := range h.clients {
		c.sendControl(frame)
	}
	h.mu.RUnlock()
}

func (h *Hub) ServeWS(w http.ResponseWriter, r *http.Request, user *authclient.User, clientIP string) {
	// 1. Strict CSWSH Origin Validation
	origin := strings.ToLower(strings.TrimRight(strings.TrimSpace(r.Header.Get("Origin")), "/"))
	if origin == "" || !h.isOriginAllowed(origin, r.Host) {
		h.logger.Warn("rejected websocket connection due to invalid Origin", "origin", origin, "host", r.Host, "ip", clientIP)
		h.authClient.RecordAudit(r.Context(), "ws_origin_rejected", userIDPtr(user), usernameOf(user), clientIP, map[string]any{
			"origin": origin,
			"host":   r.Host,
		})
		http.Error(w, "forbidden origin", http.StatusForbidden)
		return
	}

	// 2. Per-IP Connection Cap (DoS protection)
	if !h.acquireIPSlot(clientIP) {
		h.logger.Warn("rejected websocket connection: per-IP limit reached", "ip", clientIP, "limit", h.maxConnsPerIP)
		http.Error(w, "too many concurrent connections", http.StatusTooManyRequests)
		return
	}

	// We already validated Origin strictly above, so InsecureSkipVerify bypasses coder/websocket's
	// duplicate host-only check when behind Cloudflare/Caddy reverse proxies.
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify: true,
		CompressionMode:    websocket.CompressionDisabled, // Lowest latency for tiny tick frames
	})
	if err != nil {
		h.releaseIPSlot(clientIP)
		return
	}

	conn.SetReadLimit(4096) // Control frames only

	canLiveUS := h.authClient.CanAccessLiveUSMarkets(user)
	c := &clientConn{
		conn:          conn,
		ip:            clientIP,
		user:          user,
		canLiveUS:     canLiveUS,
		subs:          make(map[string]struct{}),
		pendingQuotes: make(map[string]engine.SymbolSnapshot),
		pendingBars:   make(map[string]feed.Bar),
		notifyCh:      make(chan struct{}, 1),
		controlCh:     make(chan ServerFrame, 16),
	}

	// Default subscription: all watchlist symbols the client is authorized to stream
	for _, snap := range h.eng.WatchlistSnapshots(canLiveUS) {
		if canLiveUS || snap.AssetClass == feed.AssetCrypto {
			c.subs[snap.Symbol] = struct{}{}
		}
	}

	h.register(c)
	defer func() {
		c.closed.Store(true)
		h.unregister(c)
		h.releaseIPSlot(clientIP)
		_ = conn.Close(websocket.StatusNormalClosure, "bye")
	}()

	// Send initial provider statuses + authorized watchlist snapshot immediately
	c.sendControl(ServerFrame{
		Type:       "hello",
		ServerTsMs: time.Now().UnixMilli(),
		Providers:  h.eng.ProviderStatuses(),
		Quotes:     h.eng.WatchlistSnapshots(canLiveUS),
	})

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	go h.writeLoop(ctx, cancel, c)
	h.readLoop(ctx, c)
}

func (h *Hub) readLoop(ctx context.Context, c *clientConn) {
	for {
		_, raw, err := c.conn.Read(ctx)
		if err != nil {
			return
		}
		var cmd ClientCommand
		if err := json.Unmarshal(raw, &cmd); err != nil {
			continue
		}
		switch strings.ToLower(cmd.Type) {
		case "ping":
			c.sendControl(ServerFrame{
				Type:       "pong",
				ClientTsMs: cmd.ClientTsMs,
				ServerTsMs: time.Now().UnixMilli(),
			})

		case "subscribe":
			for _, sym := range cmd.Symbols {
				clean := strings.ToUpper(strings.TrimSpace(sym))
				if clean == "" {
					continue
				}
				meta, ok := h.eng.GetSymbolMeta(clean)
				if !ok {
					continue
				}
				if !c.canLiveUS && meta.AssetClass != feed.AssetCrypto {
					c.sendControl(ServerFrame{
						Type:       "auth_required",
						ServerTsMs: time.Now().UnixMilli(),
						Symbol:     clean,
						Message:    "Sign in with markets:live_stream permission for real-time US equities & ETFs",
					})
					continue
				}
				c.mu.Lock()
				if len(c.subs) < 60 {
					c.subs[clean] = struct{}{}
				}
				c.mu.Unlock()
			}

		case "unsubscribe":
			c.mu.Lock()
			for _, sym := range cmd.Symbols {
				delete(c.subs, strings.ToUpper(strings.TrimSpace(sym)))
			}
			c.mu.Unlock()
		}
	}
}

func (h *Hub) writeLoop(ctx context.Context, cancel context.CancelFunc, c *clientConn) {
	flushTicker := time.NewTicker(h.coalesceEvery)
	// 15s keepalive ping keeps Cloudflare's 100s WS idle timeout alive and catches dead clients fast
	pingTicker := time.NewTicker(15 * time.Second)
	defer func() {
		flushTicker.Stop()
		pingTicker.Stop()
		cancel()
	}()

	writeJSON := func(frame ServerFrame) error {
		payload, err := json.Marshal(frame)
		if err != nil {
			return err
		}
		wCtx, wCancel := context.WithTimeout(ctx, 5*time.Second)
		err = c.conn.Write(wCtx, websocket.MessageText, payload)
		wCancel()
		if err == nil {
			h.totalFrames.Add(1)
		}
		return err
	}

	for {
		select {
		case <-ctx.Done():
			return

		case ctrl := <-c.controlCh:
			if err := writeJSON(ctrl); err != nil {
				return
			}

		case <-pingTicker.C:
			pCtx, pCancel := context.WithTimeout(ctx, 5*time.Second)
			err := c.conn.Ping(pCtx)
			pCancel()
			if err != nil {
				return
			}

		case <-flushTicker.C:
			quotes, bars := c.drainPending()
			if len(quotes) == 0 && len(bars) == 0 {
				continue
			}
			if err := writeJSON(ServerFrame{
				Type:       "tick",
				ServerTsMs: time.Now().UnixMilli(),
				Quotes:     quotes,
				Bars:       bars,
			}); err != nil {
				return
			}
		}
	}
}

func (c *clientConn) enqueue(ev engine.StreamEvent) {
	if c.closed.Load() {
		return
	}
	c.mu.Lock()
	if _, ok := c.subs[ev.Symbol]; !ok {
		c.mu.Unlock()
		return
	}
	// Latest-value coalescing: newer quote/bar supersedes unsent value for this symbol
	c.pendingQuotes[ev.Symbol] = ev.Quote
	if ev.Bar1m != nil {
		c.pendingBars[ev.Symbol] = *ev.Bar1m
	}
	c.mu.Unlock()

	select {
	case c.notifyCh <- struct{}{}:
	default:
	}
}

func (c *clientConn) drainPending() ([]engine.SymbolSnapshot, []feed.Bar) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.pendingQuotes) == 0 && len(c.pendingBars) == 0 {
		return nil, nil
	}
	quotes := make([]engine.SymbolSnapshot, 0, len(c.pendingQuotes))
	for k, q := range c.pendingQuotes {
		quotes = append(quotes, q)
		delete(c.pendingQuotes, k)
	}
	bars := make([]feed.Bar, 0, len(c.pendingBars))
	for k, b := range c.pendingBars {
		bars = append(bars, b)
		delete(c.pendingBars, k)
	}
	return quotes, bars
}

func (c *clientConn) sendControl(frame ServerFrame) {
	if c.closed.Load() {
		return
	}
	select {
	case c.controlCh <- frame:
	default:
	}
}

func (h *Hub) isOriginAllowed(origin, host string) bool {
	if _, ok := h.allowedOrigins[origin]; ok {
		return true
	}
	// Allow exact same-host origin in case SITE_ADDRESS is accessed via direct host
	if host != "" && (origin == "https://"+strings.ToLower(host) || origin == "http://"+strings.ToLower(host)) {
		return true
	}
	return false
}

func (h *Hub) acquireIPSlot(ip string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.connsByIP[ip] >= h.maxConnsPerIP {
		return false
	}
	h.connsByIP[ip]++
	return true
}

func (h *Hub) releaseIPSlot(ip string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.connsByIP[ip] <= 1 {
		delete(h.connsByIP, ip)
	} else {
		h.connsByIP[ip]--
	}
}

func (h *Hub) register(c *clientConn) {
	h.mu.Lock()
	h.clients[c] = struct{}{}
	h.mu.Unlock()
}

func (h *Hub) unregister(c *clientConn) {
	h.mu.Lock()
	delete(h.clients, c)
	h.mu.Unlock()
}

func userIDPtr(u *authclient.User) *uuid.UUID {
	if u == nil {
		return nil
	}
	id := u.ID
	return &id
}

func usernameOf(u *authclient.User) string {
	if u == nil {
		return "guest"
	}
	return u.Username
}
