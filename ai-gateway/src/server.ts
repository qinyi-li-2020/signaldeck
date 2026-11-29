import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import {
  authenticateRequest,
  canUseProvider,
  recordAuditEvent,
  type AuthenticatedContext,
} from './auth.js';
import { AuthFlowManager } from './authFlowManager.js';
import { loadConfig, type GatewayConfig } from './config.js';
import { AiStore } from './db.js';
import { BurstRateLimiter, ConcurrencySemaphore, InflightCreditTracker } from './limiter.js';
import type { AIProvider, AIProviderId, ConversationTurn } from './providers/types.js';
import { ProviderRegistry } from './registry.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res: ServerResponse, status: number, message: string, code?: string): void {
  sendJson(res, status, { error: code ?? 'error', message });
}

function writeSseEvent(res: ServerResponse, event: string, data: unknown): void {
  if (res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function readJsonBody<T>(req: IncomingMessage, maxBytes = 128 * 1024): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve((raw ? JSON.parse(raw) : {}) as T);
      } catch {
        reject(new Error('invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

interface ExecutePayload {
  provider?: string;
  model?: string;
  prompt?: string;
  system?: string;
  session_id?: string;
  save_session?: boolean;
  module?: string;
  context_type?: string;
  context_id?: string;
  context_snapshot?: Record<string, unknown>;
  title?: string;
}

export class AiGatewayApp {
  readonly cfg: GatewayConfig;
  readonly store: AiStore;
  readonly registry: ProviderRegistry;
  readonly authFlows: AuthFlowManager;
  readonly semaphore: ConcurrencySemaphore;
  readonly burstLimiter: BurstRateLimiter;
  readonly inflightCredits: InflightCreditTracker;

  constructor(cfg = loadConfig()) {
    this.cfg = cfg;
    this.store = new AiStore(cfg);
    this.registry = new ProviderRegistry(cfg);
    this.authFlows = new AuthFlowManager(cfg, this.registry);
    this.semaphore = new ConcurrencySemaphore(cfg.maxConcurrency);
    this.burstLimiter = new BurstRateLimiter(cfg.burstPerMin, 60_000);
    this.inflightCredits = new InflightCreditTracker();
  }

  private async getQuotaSnapshot(authCtx: AuthenticatedContext, providerId: 'gemini' | 'codex') {
    const limits = await this.store.getUserQuota(authCtx.user.id, {
      gemini: this.cfg.defaultGeminiDailyLimit,
      codex: this.cfg.defaultCodexDailyLimit,
    });
    const dailyLimit =
      providerId === 'gemini' ? limits.gemini_daily_limit : limits.codex_daily_limit;
    const usedDb = await this.store.getDailyCreditsUsed(authCtx.user.id, providerId);
    const reserved = this.inflightCredits.reserved(authCtx.user.id, providerId);
    const effectiveUsed = usedDb + reserved;
    const unlimited = authCtx.isAdmin;
    return {
      daily_limit: dailyLimit,
      daily_used: usedDb,
      daily_remaining: unlimited ? null : Math.max(0, dailyLimit - effectiveUsed),
      unlimited,
      effectiveUsed,
    };
  }

  async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    // 1. Health endpoint (public minimal liveness; detailed provider readiness for authenticated callers)
    if (method === 'GET' && pathname === '/api/ai/health') {
      const dbOk = await this.store.ping();
      const providers = await Promise.all(this.registry.list().map((p) => p.health()));
      const readyCount = providers.filter((p) => p.status === 'ready').length;
      sendJson(res, dbOk ? 200 : 503, {
        status: dbOk ? 'ok' : 'degraded',
        db: dbOk ? 'ok' : 'error',
        ready_providers: readyCount,
        total_providers: providers.length,
        active_jobs: this.semaphore.activeCount,
        queued_jobs: this.semaphore.queuedCount,
        server_ts_ms: Date.now(),
      });
      return;
    }

    // All remaining endpoints require a valid momology_session cookie
    const authCtx = await authenticateRequest(req, this.cfg.authMeUrl);
    if (!authCtx) {
      sendError(res, 401, 'authentication required', 'auth_required');
      return;
    }

    // 2. GET /api/ai/providers
    if (method === 'GET' && pathname === '/api/ai/providers') {
      const items = await Promise.all(
        this.registry.list().map(async (p) => {
          const health = await p.health();
          const allowed = canUseProvider(authCtx, p.id);
          const quota = await this.getQuotaSnapshot(authCtx, p.id);
          return {
            ...health,
            allowed,
            daily_limit: quota.daily_limit,
            daily_used: quota.daily_used,
            daily_remaining: quota.daily_remaining,
            unlimited: quota.unlimited,
          };
        })
      );
      sendJson(res, 200, {
        providers: items,
        is_ai_admin: authCtx.isAdmin,
        server_ts_ms: Date.now(),
      });
      return;
    }

    // 3. GET /api/ai/sessions
    if (method === 'GET' && pathname === '/api/ai/sessions') {
      const moduleFilter = url.searchParams.get('module')?.trim() || undefined;
      const contextId = url.searchParams.get('context_id')?.trim() || undefined;
      const limit = Number.parseInt(url.searchParams.get('limit') ?? '40', 10) || 40;
      const sessions = await this.store.listSessions(authCtx.user.id, {
        module: moduleFilter,
        contextId,
        limit,
      });
      sendJson(res, 200, { sessions });
      return;
    }

    // 4. POST /api/ai/sessions
    if (method === 'POST' && pathname === '/api/ai/sessions') {
      const body = await readJsonBody<{
        module?: string;
        context_type?: string;
        context_id?: string;
        title?: string;
        provider?: string;
        model?: string;
      }>(req);
      const providerId = (body.provider ?? 'gemini').trim().toLowerCase();
      const prov = this.registry.get(providerId);
      if (!prov) {
        sendError(res, 400, `unknown provider: ${providerId}`, 'invalid_provider');
        return;
      }
      const session = await this.store.createSession({
        userId: authCtx.user.id,
        username: authCtx.user.username,
        module: (body.module ?? 'lab').trim().slice(0, 32) || 'lab',
        contextType: body.context_type?.trim().slice(0, 48) || null,
        contextId: body.context_id?.trim().slice(0, 96) || null,
        title: (body.title ?? 'New AI Session').trim(),
        provider: prov.id,
        model: (body.model ?? 'default').trim() || 'default',
      });
      sendJson(res, 201, { session });
      return;
    }

    // 5. GET / DELETE /api/ai/sessions/:id
    const sessionMatch = pathname.match(/^\/api\/ai\/sessions\/([^/]+)$/);
    if (sessionMatch) {
      const sessionId = sessionMatch[1];
      if (!UUID_RE.test(sessionId)) {
        sendError(res, 400, 'invalid session id', 'bad_request');
        return;
      }
      if (method === 'GET') {
        const found = await this.store.getSession(sessionId, authCtx.user.id);
        if (!found) {
          sendError(res, 404, 'session not found', 'not_found');
          return;
        }
        sendJson(res, 200, found);
        return;
      }
      if (method === 'DELETE') {
        const deleted = await this.store.deleteSession(sessionId, authCtx.user.id);
        if (!deleted) {
          sendError(res, 404, 'session not found', 'not_found');
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }
    }

    // 6. POST /api/ai/complete & POST /api/ai/stream
    if (method === 'POST' && (pathname === '/api/ai/complete' || pathname === '/api/ai/stream')) {
      const streaming = pathname === '/api/ai/stream';
      await this.handleExecute(req, res, authCtx, streaming);
      return;
    }

    // 7. Admin: GET /api/ai/admin/usage
    if (method === 'GET' && pathname === '/api/ai/admin/usage') {
      if (!authCtx.isAdmin) {
        sendError(res, 403, 'ai:admin permission required', 'forbidden');
        return;
      }
      const summary = await this.store.getAdminUsageSummary();
      sendJson(res, 200, {
        ...summary,
        defaults: {
          gemini_daily_limit: this.cfg.defaultGeminiDailyLimit,
          codex_daily_limit: this.cfg.defaultCodexDailyLimit,
        },
        active_jobs: this.semaphore.activeCount,
        queued_jobs: this.semaphore.queuedCount,
      });
      return;
    }

    // 8. Admin: PUT /api/ai/admin/quotas/:userId
    const quotaMatch = pathname.match(/^\/api\/ai\/admin\/quotas\/([^/]+)$/);
    if (method === 'PUT' && quotaMatch) {
      if (!authCtx.isAdmin) {
        sendError(res, 403, 'ai:admin permission required', 'forbidden');
        return;
      }
      const targetUserId = quotaMatch[1];
      if (!UUID_RE.test(targetUserId)) {
        sendError(res, 400, 'invalid user id', 'bad_request');
        return;
      }
      const body = await readJsonBody<{
        gemini_daily_limit?: number;
        codex_daily_limit?: number;
      }>(req);
      const geminiLimit = Math.max(
        0,
        Math.min(500, Math.round(Number(body.gemini_daily_limit ?? this.cfg.defaultGeminiDailyLimit)))
      );
      const codexLimit = Math.max(
        0,
        Math.min(500, Math.round(Number(body.codex_daily_limit ?? this.cfg.defaultCodexDailyLimit)))
      );
      const updated = await this.store.setUserQuota(targetUserId, geminiLimit, codexLimit);
      sendJson(res, 200, { quota: updated });
      return;
    }

    // 9. Superadmin Web CLI Auth Wizard: /api/ai/admin/auth/*
    if (pathname === '/api/ai/admin/auth/status' && method === 'GET') {
      if (!this.requireSuperadminMfa(res, authCtx)) return;
      const providers = await this.authFlows.getStatus();
      sendJson(res, 200, { providers, server_ts_ms: Date.now() });
      return;
    }

    const authActionMatch = pathname.match(
      /^\/api\/ai\/admin\/auth\/(gemini|codex)\/(start|submit|cancel|disconnect)$/
    );
    if (authActionMatch && method === 'POST') {
      if (!this.requireSuperadminMfa(res, authCtx)) return;
      const providerId = authActionMatch[1] as AIProviderId;
      const action = authActionMatch[2];
      const clientIp =
        (typeof req.headers['cf-connecting-ip'] === 'string' && req.headers['cf-connecting-ip']) ||
        (typeof req.headers['x-forwarded-for'] === 'string' &&
          req.headers['x-forwarded-for'].split(',')[0]?.trim()) ||
        req.socket.remoteAddress ||
        '';

      try {
        if (action === 'start') {
          const body = await readJsonBody<{ force?: boolean }>(req, 4 * 1024).catch(
            () => ({ force: false })
          );
          const flow = await this.authFlows.start(providerId, { force: Boolean(body.force) });
          void recordAuditEvent(this.cfg.authServiceUrl, {
            event_type: 'ai_provider_auth_start',
            user_id: authCtx.user.id,
            username: authCtx.user.username,
            ip_address: clientIp,
            details: { provider: providerId, status: flow.status, force: Boolean(body.force) },
          });
          sendJson(res, 200, { flow });
          return;
        }
        if (action === 'submit') {
          const body = await readJsonBody<{ code?: string }>(req, 8 * 1024);
          const flow = await this.authFlows.submitCode(providerId, body.code ?? '');
          void recordAuditEvent(this.cfg.authServiceUrl, {
            event_type:
              flow.status === 'connected'
                ? 'ai_provider_auth_success'
                : 'ai_provider_auth_submit',
            user_id: authCtx.user.id,
            username: authCtx.user.username,
            ip_address: clientIp,
            details: { provider: providerId, status: flow.status },
          });
          sendJson(res, 200, { flow });
          return;
        }
        if (action === 'cancel') {
          const flow = this.authFlows.cancel(providerId);
          sendJson(res, 200, { flow });
          return;
        }
        if (action === 'disconnect') {
          const view = await this.authFlows.disconnect(providerId);
          void recordAuditEvent(this.cfg.authServiceUrl, {
            event_type: 'ai_provider_auth_disconnect',
            user_id: authCtx.user.id,
            username: authCtx.user.username,
            ip_address: clientIp,
            details: { provider: providerId },
          });
          sendJson(res, 200, view);
          return;
        }
      } catch (err) {
        sendError(
          res,
          400,
          err instanceof Error ? err.message : 'AI provider authentication action failed',
          'auth_flow_error'
        );
        return;
      }
    }

    sendError(res, 404, 'endpoint not found', 'not_found');
  }

  private requireSuperadminMfa(res: ServerResponse, authCtx: AuthenticatedContext): boolean {
    if (!authCtx.user.is_superadmin) {
      sendError(res, 403, 'superadmin permission required', 'forbidden');
      return false;
    }
    if (authCtx.user.totp_enabled && !authCtx.user.mfa_verified) {
      sendError(res, 403, '2FA verification required', 'mfa_required');
      return false;
    }
    return true;
  }

  private async handleExecute(
    req: IncomingMessage,
    res: ServerResponse,
    authCtx: AuthenticatedContext,
    streaming: boolean
  ): Promise<void> {
    let body: ExecutePayload;
    try {
      body = await readJsonBody<ExecutePayload>(req, this.cfg.maxPromptChars * 2 + 32 * 1024);
    } catch (err) {
      sendError(res, 400, err instanceof Error ? err.message : 'invalid body', 'bad_request');
      return;
    }

    const providerId = (body.provider ?? 'gemini').trim().toLowerCase();
    const provider: AIProvider | undefined = this.registry.get(providerId);
    if (!provider) {
      sendError(res, 400, `unknown provider: ${providerId}`, 'invalid_provider');
      return;
    }

    if (!canUseProvider(authCtx, provider.id)) {
      sendError(
        res,
        403,
        `missing required permission: ai:${provider.requiredPermission}`,
        'permission_denied'
      );
      return;
    }

    const prompt = (body.prompt ?? '').trim();
    if (!prompt) {
      sendError(res, 400, 'prompt is required', 'bad_request');
      return;
    }
    if (prompt.length > this.cfg.maxPromptChars) {
      sendError(
        res,
        400,
        `prompt exceeds max length of ${this.cfg.maxPromptChars} characters`,
        'prompt_too_large'
      );
      return;
    }

    const model = (body.model ?? 'default').trim() || 'default';
    const moduleName = (body.module ?? 'lab').trim().slice(0, 32) || 'lab';
    const costWeight = provider.getModelWeight(model);

    // Per-user burst rate limit (admins still protected against runaway loops at 3x burst)
    const burst = this.burstLimiter.allow(authCtx.user.id);
    if (!burst.allowed && !authCtx.isAdmin) {
      res.setHeader('retry-after', String(burst.retryAfterSec));
      sendError(
        res,
        429,
        `rate limit exceeded; retry in ${burst.retryAfterSec}s`,
        'rate_limited'
      );
      return;
    }

    // Per-user daily credit cap check
    const quota = await this.getQuotaSnapshot(authCtx, provider.id);
    if (!quota.unlimited && quota.effectiveUsed + costWeight > quota.daily_limit) {
      sendError(
        res,
        429,
        `daily ${provider.id} credit limit reached (${quota.daily_used}/${quota.daily_limit} credits used today UTC)`,
        'daily_quota_exceeded'
      );
      return;
    }

    // Resolve or create persistent session history
    const saveSession = body.save_session !== false;
    let sessionId: string | null = null;
    let history: ConversationTurn[] = [];

    if (body.session_id) {
      if (!UUID_RE.test(body.session_id)) {
        sendError(res, 400, 'invalid session_id', 'bad_request');
        return;
      }
      const existing = await this.store.getSession(body.session_id, authCtx.user.id);
      if (!existing) {
        sendError(res, 404, 'session not found', 'not_found');
        return;
      }
      sessionId = existing.session.id;
      history = existing.messages
        .filter((m): m is typeof m & { role: 'user' | 'assistant' } =>
          m.role === 'user' || m.role === 'assistant'
        )
        .map((m) => ({ role: m.role, content: m.content }));
    } else if (saveSession) {
      const autoTitle =
        (body.title ?? '').trim() ||
        prompt.replace(/\s+/g, ' ').slice(0, 68) + (prompt.length > 68 ? '…' : '');
      const created = await this.store.createSession({
        userId: authCtx.user.id,
        username: authCtx.user.username,
        module: moduleName,
        contextType: body.context_type?.trim().slice(0, 48) || null,
        contextId: body.context_id?.trim().slice(0, 96) || null,
        title: autoTitle,
        provider: provider.id,
        model,
      });
      sessionId = created.id;
    }

    if (sessionId && saveSession) {
      await this.store.appendMessage({
        sessionId,
        role: 'user',
        content: prompt,
        provider: provider.id,
        model,
        contextSnapshot: body.context_snapshot ?? null,
      });
    }

    const abortController = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    const releaseCredit = this.inflightCredits.reserve(authCtx.user.id, provider.id, costWeight);

    if (streaming) {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      writeSseEvent(res, 'meta', {
        session_id: sessionId,
        provider: provider.id,
        model,
        credit_weight: costWeight,
      });
    }

    const startedAt = Date.now();
    let releaseSem: (() => void) | null = null;
    try {
      releaseSem = await this.semaphore.acquire(abortController.signal);
      const genReq = {
        prompt,
        system: body.system?.trim() || undefined,
        model,
        history,
      };

      const result = streaming
        ? await provider.stream(
            genReq,
            (chunk) => writeSseEvent(res, 'delta', { text: chunk }),
            abortController.signal
          )
        : await provider.complete(genReq, abortController.signal);

      let assistantMsg = null;
      if (sessionId && saveSession) {
        assistantMsg = await this.store.appendMessage({
          sessionId,
          role: 'assistant',
          content: result.text,
          provider: provider.id,
          model: result.model,
          latencyMs: result.latencyMs,
        });
      }

      await this.store.recordUsage({
        userId: authCtx.user.id,
        username: authCtx.user.username,
        provider: provider.id,
        model: result.model,
        module: moduleName,
        costWeight,
        status: 'ok',
        latencyMs: result.latencyMs,
      });

      const nextQuota = await this.getQuotaSnapshot(authCtx, provider.id);
      const payload = {
        session_id: sessionId,
        provider: provider.id,
        model: result.model,
        text: result.text,
        message: assistantMsg,
        latency_ms: result.latencyMs,
        credit_weight: costWeight,
        quota: {
          daily_limit: nextQuota.daily_limit,
          daily_used: nextQuota.daily_used,
          daily_remaining: nextQuota.daily_remaining,
          unlimited: nextQuota.unlimited,
        },
      };

      if (streaming) {
        writeSseEvent(res, 'done', payload);
        res.end();
      } else {
        sendJson(res, 200, payload);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI execution failed';
      const isTimeout = /timed out/i.test(msg);
      const isAbort = abortController.signal.aborted || /cancelled|aborted/i.test(msg);
      await this.store
        .recordUsage({
          userId: authCtx.user.id,
          username: authCtx.user.username,
          provider: provider.id,
          model,
          module: moduleName,
          costWeight: 0, // Do not charge user credits on upstream failure/timeout
          status: isAbort ? 'aborted' : isTimeout ? 'timeout' : 'error',
          latencyMs: Date.now() - startedAt,
          errorCode: isTimeout ? 'timeout' : isAbort ? 'aborted' : 'provider_error',
        })
        .catch(() => {
          // ignore logging error
        });

      if (streaming) {
        writeSseEvent(res, 'error', { message: msg });
        res.end();
      } else {
        sendError(res, isTimeout ? 504 : 502, msg, isTimeout ? 'timeout' : 'provider_error');
      }
    } finally {
      if (releaseSem) releaseSem();
      releaseCredit();
    }
  }
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const app = new AiGatewayApp(cfg);

  // Retry DB init briefly in case Postgres is still finishing bootstrap
  let initialized = false;
  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      await app.store.initSchema();
      initialized = true;
      break;
    } catch (err) {
      console.warn(`[ai-gateway] Postgres init attempt ${attempt}/10 failed:`, err);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  if (!initialized) {
    console.error('[ai-gateway] Failed to initialize momology_ai schema; exiting.');
    process.exit(1);
  }

  const server = http.createServer((req, res) => {
    app.handleRequest(req, res).catch((err) => {
      console.error('[ai-gateway] Unhandled request error:', err);
      sendError(res, 500, 'internal server error', 'internal_error');
    });
  });

  server.listen(cfg.port, '0.0.0.0', () => {
    console.log(
      `[ai-gateway] listening on :${cfg.port} (auth=${cfg.authMeUrl}, db=${cfg.dbName}, max_concurrency=${cfg.maxConcurrency})`
    );
  });

  const shutdown = async () => {
    console.log('[ai-gateway] shutting down...');
    app.authFlows.disposeAll();
    server.close();
    await app.store.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.js'));

if (isDirectRun) {
  void main();
}
