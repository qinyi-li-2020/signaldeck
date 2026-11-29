import pg from 'pg';
import type { GatewayConfig } from './config.js';

const { Pool } = pg;

export interface AiSessionRow {
  id: string;
  user_id: string;
  username: string;
  module: string;
  context_type: string | null;
  context_id: string | null;
  title: string;
  provider: string;
  model: string;
  created_at: string;
  updated_at: string;
  message_count?: number;
}

export interface AiMessageRow {
  id: string;
  session_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  provider: string | null;
  model: string | null;
  context_snapshot: Record<string, unknown> | null;
  structured_output: Record<string, unknown> | null;
  latency_ms: number | null;
  created_at: string;
}

export interface UserQuotaRow {
  user_id: string;
  gemini_daily_limit: number;
  codex_daily_limit: number;
  updated_at: string;
}

export interface AdminUsageRow {
  user_id: string;
  username: string;
  provider: string;
  requests_today: number;
  credits_today: number;
  requests_7d: number;
  credits_7d: number;
  last_used_at: string;
}

export class AiStore {
  readonly pool: pg.Pool;

  constructor(cfg: GatewayConfig) {
    this.pool = new Pool({
      host: cfg.dbHost,
      port: cfg.dbPort,
      database: cfg.dbName,
      user: cfg.dbUser,
      password: cfg.dbPassword,
      max: 8,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
  }

  async initSchema(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS ai_sessions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL,
        username TEXT NOT NULL DEFAULT '',
        module TEXT NOT NULL DEFAULT 'lab',
        context_type TEXT,
        context_id TEXT,
        title TEXT NOT NULL DEFAULT 'Untitled Session',
        provider TEXT NOT NULL DEFAULT 'gemini',
        model TEXT NOT NULL DEFAULT 'default',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_ai_sessions_user_updated
        ON ai_sessions (user_id, updated_at DESC);

      CREATE INDEX IF NOT EXISTS idx_ai_sessions_user_context
        ON ai_sessions (user_id, module, context_id);

      CREATE TABLE IF NOT EXISTS ai_messages (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        session_id UUID NOT NULL REFERENCES ai_sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
        content TEXT NOT NULL,
        provider TEXT,
        model TEXT,
        context_snapshot JSONB,
        structured_output JSONB,
        latency_ms INTEGER,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_ai_messages_session_created
        ON ai_messages (session_id, created_at ASC);

      CREATE TABLE IF NOT EXISTS ai_usage_log (
        id BIGSERIAL PRIMARY KEY,
        user_id UUID NOT NULL,
        username TEXT NOT NULL DEFAULT '',
        provider TEXT NOT NULL,
        model TEXT NOT NULL DEFAULT 'default',
        module TEXT NOT NULL DEFAULT 'lab',
        cost_weight INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'ok',
        latency_ms INTEGER NOT NULL DEFAULT 0,
        error_code TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_ai_usage_user_provider_day
        ON ai_usage_log (user_id, provider, created_at DESC);

      CREATE TABLE IF NOT EXISTS ai_user_quotas (
        user_id UUID PRIMARY KEY,
        gemini_daily_limit INTEGER NOT NULL,
        codex_daily_limit INTEGER NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  }

  async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async getUserQuota(
    userId: string,
    defaults: { gemini: number; codex: number }
  ): Promise<{ gemini_daily_limit: number; codex_daily_limit: number }> {
    const res = await this.pool.query<UserQuotaRow>(
      `SELECT gemini_daily_limit, codex_daily_limit FROM ai_user_quotas WHERE user_id = $1`,
      [userId]
    );
    if (res.rows[0]) {
      return {
        gemini_daily_limit: res.rows[0].gemini_daily_limit,
        codex_daily_limit: res.rows[0].codex_daily_limit,
      };
    }
    return {
      gemini_daily_limit: defaults.gemini,
      codex_daily_limit: defaults.codex,
    };
  }

  async setUserQuota(
    userId: string,
    geminiLimit: number,
    codexLimit: number
  ): Promise<UserQuotaRow> {
    const res = await this.pool.query<UserQuotaRow>(
      `INSERT INTO ai_user_quotas (user_id, gemini_daily_limit, codex_daily_limit, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (user_id) DO UPDATE
       SET gemini_daily_limit = EXCLUDED.gemini_daily_limit,
           codex_daily_limit = EXCLUDED.codex_daily_limit,
           updated_at = NOW()
       RETURNING user_id, gemini_daily_limit, codex_daily_limit, updated_at`,
      [userId, geminiLimit, codexLimit]
    );
    return res.rows[0];
  }

  async getDailyCreditsUsed(userId: string, provider: string): Promise<number> {
    const res = await this.pool.query<{ total: string | null }>(
      `SELECT COALESCE(SUM(cost_weight), 0) AS total
       FROM ai_usage_log
       WHERE user_id = $1
         AND provider = $2
         AND status = 'ok'
         AND created_at >= DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
      [userId, provider]
    );
    return Number.parseInt(res.rows[0]?.total ?? '0', 10) || 0;
  }

  async recordUsage(entry: {
    userId: string;
    username: string;
    provider: string;
    model: string;
    module: string;
    costWeight: number;
    status: 'ok' | 'error' | 'timeout' | 'aborted';
    latencyMs: number;
    errorCode?: string;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO ai_usage_log (user_id, username, provider, model, module, cost_weight, status, latency_ms, error_code)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        entry.userId,
        entry.username,
        entry.provider,
        entry.model,
        entry.module,
        entry.costWeight,
        entry.status,
        Math.max(0, Math.round(entry.latencyMs)),
        entry.errorCode ?? null,
      ]
    );
  }

  async listSessions(
    userId: string,
    opts?: { module?: string; contextId?: string; limit?: number }
  ): Promise<AiSessionRow[]> {
    const params: unknown[] = [userId];
    const conds: string[] = ['s.user_id = $1'];
    if (opts?.module) {
      params.push(opts.module);
      conds.push(`s.module = $${params.length}`);
    }
    if (opts?.contextId) {
      params.push(opts.contextId);
      conds.push(`s.context_id = $${params.length}`);
    }
    const limit = Math.max(1, Math.min(100, opts?.limit ?? 40));
    params.push(limit);

    const res = await this.pool.query<AiSessionRow>(
      `SELECT s.*, COALESCE(m.cnt, 0)::int AS message_count
       FROM ai_sessions s
       LEFT JOIN (
         SELECT session_id, COUNT(*) AS cnt FROM ai_messages GROUP BY session_id
       ) m ON m.session_id = s.id
       WHERE ${conds.join(' AND ')}
       ORDER BY s.updated_at DESC
       LIMIT $${params.length}`,
      params
    );
    return res.rows;
  }

  async createSession(input: {
    userId: string;
    username: string;
    module: string;
    contextType?: string | null;
    contextId?: string | null;
    title: string;
    provider: string;
    model: string;
  }): Promise<AiSessionRow> {
    const res = await this.pool.query<AiSessionRow>(
      `INSERT INTO ai_sessions (user_id, username, module, context_type, context_id, title, provider, model)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        input.userId,
        input.username,
        input.module,
        input.contextType ?? null,
        input.contextId ?? null,
        input.title.slice(0, 120) || 'Untitled Session',
        input.provider,
        input.model,
      ]
    );
    return res.rows[0];
  }

  async getSession(
    sessionId: string,
    userId: string
  ): Promise<{ session: AiSessionRow; messages: AiMessageRow[] } | null> {
    const sRes = await this.pool.query<AiSessionRow>(
      `SELECT * FROM ai_sessions WHERE id = $1 AND user_id = $2`,
      [sessionId, userId]
    );
    const session = sRes.rows[0];
    if (!session) return null;

    const mRes = await this.pool.query<AiMessageRow>(
      `SELECT * FROM ai_messages WHERE session_id = $1 ORDER BY created_at ASC`,
      [sessionId]
    );
    return { session, messages: mRes.rows };
  }

  async appendMessage(input: {
    sessionId: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    provider?: string | null;
    model?: string | null;
    contextSnapshot?: Record<string, unknown> | null;
    structuredOutput?: Record<string, unknown> | null;
    latencyMs?: number | null;
  }): Promise<AiMessageRow> {
    const res = await this.pool.query<AiMessageRow>(
      `INSERT INTO ai_messages (session_id, role, content, provider, model, context_snapshot, structured_output, latency_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        input.sessionId,
        input.role,
        input.content,
        input.provider ?? null,
        input.model ?? null,
        input.contextSnapshot ? JSON.stringify(input.contextSnapshot) : null,
        input.structuredOutput ? JSON.stringify(input.structuredOutput) : null,
        input.latencyMs ?? null,
      ]
    );
    await this.pool.query(
      `UPDATE ai_sessions
       SET updated_at = NOW(),
           provider = COALESCE($2, provider),
           model = COALESCE($3, model)
       WHERE id = $1`,
      [input.sessionId, input.provider ?? null, input.model ?? null]
    );
    return res.rows[0];
  }

  async deleteSession(sessionId: string, userId: string): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM ai_sessions WHERE id = $1 AND user_id = $2`,
      [sessionId, userId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async getAdminUsageSummary(): Promise<{
    usage: AdminUsageRow[];
    quotas: UserQuotaRow[];
  }> {
    const usageRes = await this.pool.query<AdminUsageRow>(
      `SELECT
         user_id,
         MAX(username) AS username,
         provider,
         COUNT(*) FILTER (
           WHERE status = 'ok'
             AND created_at >= DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
         )::int AS requests_today,
         COALESCE(SUM(cost_weight) FILTER (
           WHERE status = 'ok'
             AND created_at >= DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
         ), 0)::int AS credits_today,
         COUNT(*) FILTER (
           WHERE status = 'ok' AND created_at >= NOW() - INTERVAL '7 days'
         )::int AS requests_7d,
         COALESCE(SUM(cost_weight) FILTER (
           WHERE status = 'ok' AND created_at >= NOW() - INTERVAL '7 days'
         ), 0)::int AS credits_7d,
         MAX(created_at) AS last_used_at
       FROM ai_usage_log
       GROUP BY user_id, provider
       ORDER BY credits_today DESC, credits_7d DESC`
    );
    const quotasRes = await this.pool.query<UserQuotaRow>(
      `SELECT user_id, gemini_daily_limit, codex_daily_limit, updated_at
       FROM ai_user_quotas
       ORDER BY updated_at DESC`
    );
    return { usage: usageRes.rows, quotas: quotasRes.rows };
  }
}
