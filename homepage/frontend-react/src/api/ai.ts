import type {
  AiAdminUsageResponse,
  AiMessage,
  AiProviderId,
  AiProviderInfo,
  AiSession,
} from '../types/telemetry';

const AI_API = '/api/ai';

async function fetchAiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(
      (data as { message?: string; error?: string }).message ||
        (data as { error?: string }).error ||
        `HTTP ${res.status}`
    ) as Error & { status?: number; code?: string };
    err.status = res.status;
    err.code = (data as { error?: string }).error;
    throw err;
  }
  return data as T;
}

export async function fetchAiProviders(): Promise<{
  providers: AiProviderInfo[];
  is_ai_admin: boolean;
  server_ts_ms: number;
}> {
  return fetchAiJson(`${AI_API}/providers`);
}

export async function fetchAiSessions(moduleName = 'lab'): Promise<{ sessions: AiSession[] }> {
  const params = new URLSearchParams({ module: moduleName, limit: '30' });
  return fetchAiJson(`${AI_API}/sessions?${params.toString()}`);
}

export async function fetchAiSessionDetail(
  sessionId: string
): Promise<{ session: AiSession; messages: AiMessage[] }> {
  return fetchAiJson(`${AI_API}/sessions/${encodeURIComponent(sessionId)}`);
}

export async function deleteAiSession(sessionId: string): Promise<void> {
  await fetchAiJson(`${AI_API}/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  });
}

export async function fetchAiAdminUsage(): Promise<AiAdminUsageResponse> {
  return fetchAiJson(`${AI_API}/admin/usage`);
}

export async function updateAiUserQuota(
  userId: string,
  limits: { gemini_daily_limit: number; codex_daily_limit: number }
): Promise<{
  quota: {
    user_id: string;
    gemini_daily_limit: number;
    codex_daily_limit: number;
    updated_at: string;
  };
}> {
  return fetchAiJson(`${AI_API}/admin/quotas/${encodeURIComponent(userId)}`, {
    method: 'PUT',
    body: JSON.stringify(limits),
  });
}

export interface StreamAiDonePayload {
  session_id: string | null;
  provider: AiProviderId;
  model: string;
  text: string;
  message: AiMessage | null;
  latency_ms: number;
  credit_weight: number;
  quota: {
    daily_limit: number;
    daily_used: number;
    daily_remaining: number | null;
    unlimited: boolean;
  };
}

export async function streamAiPrompt(
  input: {
    provider: AiProviderId;
    model?: string;
    prompt: string;
    system?: string;
    session_id?: string | null;
    module?: string;
  },
  handlers: {
    onMeta?: (meta: { session_id: string | null; provider: AiProviderId; model: string }) => void;
    onDelta?: (chunk: string) => void;
    onDone?: (payload: StreamAiDonePayload) => void;
  },
  signal?: AbortSignal
): Promise<StreamAiDonePayload> {
  const res = await fetch(`${AI_API}/stream`, {
    method: 'POST',
    credentials: 'include',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: input.provider,
      model: input.model ?? 'default',
      prompt: input.prompt,
      system: input.system,
      session_id: input.session_id || undefined,
      module: input.module ?? 'lab',
      save_session: true,
    }),
    signal,
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(
      (data as { message?: string; error?: string }).message ||
        (data as { error?: string }).error ||
        `HTTP ${res.status}`
    );
  }

  const reader = res.body?.getReader();
  if (!reader) {
    throw new Error('Streaming response body unavailable');
  }

  const decoder = new TextDecoder();
  let buf = '';
  let currentEvent = 'message';
  let donePayload: StreamAiDonePayload | null = null;
  let streamError: string | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });

    let sep = buf.indexOf('\n\n');
    while (sep !== -1) {
      const rawBlock = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      sep = buf.indexOf('\n\n');

      let evName = 'message';
      const dataLines: string[] = [];
      for (const line of rawBlock.split('\n')) {
        if (line.startsWith('event:')) {
          evName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }
      currentEvent = evName;
      if (dataLines.length === 0) continue;

      const parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
      if (currentEvent === 'meta') {
        handlers.onMeta?.(
          parsed as { session_id: string | null; provider: AiProviderId; model: string }
        );
      } else if (currentEvent === 'delta' && typeof parsed.text === 'string') {
        handlers.onDelta?.(parsed.text);
      } else if (currentEvent === 'done') {
        donePayload = parsed as unknown as StreamAiDonePayload;
        handlers.onDone?.(donePayload);
      } else if (currentEvent === 'error') {
        streamError = typeof parsed.message === 'string' ? parsed.message : 'AI execution error';
      }
    }
  }

  if (streamError) {
    throw new Error(streamError);
  }
  if (!donePayload) {
    throw new Error('AI stream ended before completion');
  }
  return donePayload;
}
