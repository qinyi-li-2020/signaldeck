import type {
  AiMessage,
  AiProviderId,
  AiProviderInfo,
  AiSession,
  SymbolIntelResponse,
  WatchlistRiskResponse,
} from '../types/market';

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

export async function fetchMarketsAiSessions(
  contextId?: string
): Promise<{ sessions: AiSession[] }> {
  const params = new URLSearchParams({ module: 'markets', limit: '30' });
  if (contextId) {
    params.set('context_id', contextId);
  }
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

export async function streamMarketsAiPrompt(
  input: {
    provider: AiProviderId;
    model?: string;
    prompt: string;
    system?: string;
    session_id?: string | null;
    context_type?: string;
    context_id?: string;
    context_snapshot?: Record<string, unknown>;
    title?: string;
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
      module: 'markets',
      context_type: input.context_type,
      context_id: input.context_id,
      context_snapshot: input.context_snapshot,
      title: input.title,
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
      if (dataLines.length === 0) continue;

      const parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
      if (evName === 'meta') {
        handlers.onMeta?.(
          parsed as { session_id: string | null; provider: AiProviderId; model: string }
        );
      } else if (evName === 'delta' && typeof parsed.text === 'string') {
        handlers.onDelta?.(parsed.text);
      } else if (evName === 'done') {
        donePayload = parsed as unknown as StreamAiDonePayload;
        handlers.onDone?.(donePayload);
      } else if (evName === 'error') {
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

// --- Grounded Quantitative Prompt & Snapshot Builders ---

export const MARKETS_INTEL_SYSTEM_PROMPT = `You are a quantitative equity/macro research analyst assisting on Momology Markets.
Rules:
1. Ground every claim strictly in the provided deterministic metrics, historical analogs, peer spreads, and news headlines. Never invent prices, dates, or statistics.
2. Treat historical analogs as probabilistic scenario evidence, NOT deterministic point predictions. Explicitly distinguish structural/economic similarity from pure statistical coincidence.
3. Structure answers clearly with concise bullet points, bold headers, empirical ranges (+5d/+14d/+30d), and explicit invalidation levels/risks.
4. Keep responses crisp, high-signal, and under ~550 words unless the user asks for deep detail.`;

export function buildCompactQuantSnapshot(intel: SymbolIntelResponse): Record<string, unknown> {
  const t = intel.target;
  return {
    symbol: t.symbol,
    as_of: t.as_of_date,
    last_close: t.last_close,
    window_days: t.window_days,
    return_7d_pct: t.return_7d_pct,
    return_window_pct: t.return_window_pct,
    vol_ann_pct: t.volatility_ann_pct,
    max_dd_pct: t.max_drawdown_pct,
    rsi_14: t.rsi_14,
    regime: t.regime,
    outcome_summary: {
      sample_count: intel.outcome_summary.sample_count,
      fwd_5d: intel.outcome_summary.fwd_5d,
      fwd_14d: intel.outcome_summary.fwd_14d,
      fwd_30d: intel.outcome_summary.fwd_30d,
      median_fwd_30d_dd_pct: intel.outcome_summary.median_fwd_30d_dd_pct,
    },
    top_analogs: intel.analogs.slice(0, 6).map((a) => ({
      symbol: a.symbol,
      relationship: a.relationship,
      window: `${a.window_start}..${a.window_end}`,
      similarity_pct: a.similarity_pct,
      shape_corr: a.shape_corr,
      fwd_5d_pct: a.fwd_5d_pct,
      fwd_14d_pct: a.fwd_14d_pct,
      fwd_30d_pct: a.fwd_30d_pct,
    })),
  };
}

function formatQuantContextBlock(intel: SymbolIntelResponse): string {
  const t = intel.target;
  const o = intel.outcome_summary;
  const lines: string[] = [
    `=== TARGET: ${t.symbol} (${t.profile.display_name}) as of ${t.as_of_date} ===`,
    `Sector/Industry: ${t.profile.sector}${t.profile.industry ? ' / ' + t.profile.industry : ''} | Asset: ${t.profile.asset_class}`,
    `Macro sensitivity tags: ${t.profile.macro_tags.join(', ') || 'none'}`,
    t.profile.description ? `Profile: ${t.profile.description}` : '',
    `Last Close: ${t.last_close} | ${t.window_days}D Return: ${t.return_window_pct}% | 7D Return: ${t.return_7d_pct}%`,
    `Regime: ${t.regime} | Ann. Vol: ${t.volatility_ann_pct}% | Max DD (${t.window_days}D): ${t.max_drawdown_pct}%`,
    `RSI-14: ${t.rsi_14} | Slope: ${t.trend_slope_pct_day}%/day (R²=${t.trend_r2}) | Dist SMA20: ${t.dist_sma20_pct}% | Dist SMA50: ${t.dist_sma50_pct}% | Vol 5v30: ${t.volume_ratio_5v30}x`,
    '',
    `=== EMPIRICAL FORWARD OUTCOMES (Top ${o.sample_count} Quantitative Analogs, scope=${intel.scope}) ===`,
    `+5D: median ${o.fwd_5d.median_pct}% (IQR ${o.fwd_5d.p25_pct}%..${o.fwd_5d.p75_pct}%, hit rate ${o.fwd_5d.positive_rate_pct}%)`,
    `+14D: median ${o.fwd_14d.median_pct}% (IQR ${o.fwd_14d.p25_pct}%..${o.fwd_14d.p75_pct}%, hit rate ${o.fwd_14d.positive_rate_pct}%)`,
    `+30D: median ${o.fwd_30d.median_pct}% (IQR ${o.fwd_30d.p25_pct}%..${o.fwd_30d.p75_pct}%, hit rate ${o.fwd_30d.positive_rate_pct}%, median max DD ${o.median_fwd_30d_dd_pct}%)`,
    '',
    `=== TOP HISTORICAL ANALOGS ===`,
    ...intel.analogs.slice(0, 8).map(
      (a) =>
        `#${a.rank} ${a.symbol} [${a.relationship}] ${a.window_start}..${a.window_end} | sim=${a.similarity_pct}% (r=${a.shape_corr}) | winRet=${a.window_return_pct}% | Fwd +5d:${a.fwd_5d_pct}%, +14d:${a.fwd_14d_pct}%, +30d:${a.fwd_30d_pct}%, maxDD:${a.fwd_30d_max_dd_pct}% | tags:${a.shared_tags.join(',') || 'none'}`
    ),
    '',
    `=== PEER & MACRO RELATIVE STRENGTH (30D) ===`,
    ...intel.peers.slice(0, 10).map(
      (p) =>
        `${p.symbol} [${p.relationship}] 7D:${p.return_7d_pct}% | 30D:${p.return_30d_pct}% | Alpha(target-peer):${p.alpha_30d_pct}% | 30D Corr r=${p.corr_30d}`
    ),
    '',
    `=== RECENT NEWS HEADLINES ===`,
    ...(intel.news.length > 0
      ? intel.news.slice(0, 7).map(
          (n) => `- [${n.published_at.slice(0, 10)} | ${n.source}] ${n.headline}${n.summary ? ` — ${n.summary.slice(0, 140)}` : ''}`
        )
      : ['(No recent Alpaca news headlines available for this symbol.)']),
  ];
  return lines.filter((l) => l !== '').join('\n');
}

export type IntelPresetId = 'analogs' | 'catalysts' | 'lead_lag' | 'thesis';

export function buildPresetPrompt(
  preset: IntelPresetId,
  intel: SymbolIntelResponse,
  lang: 'en' | 'zh'
): { title: string; prompt: string } {
  const sym = intel.target.symbol;
  const ctx = formatQuantContextBlock(intel);
  const langInstr =
    lang === 'zh'
      ? 'Respond in concise, professional Chinese (keeping ticker symbols and standard quant terms in English).'
      : 'Respond in concise, professional English.';

  switch (preset) {
    case 'analogs':
      return {
        title: `${sym} — ${intel.target.window_days}D Trend & Historical Analogs`,
        prompt: `${langInstr}

Using the deterministic quantitative packet below for ${sym}, deliver a **Historical Analog & Regime Scenario Analysis**:
1. **Regime & Trend Diagnosis**: Summarize ${sym}'s current ${intel.target.window_days}D structure (trend quality, momentum/RSI, volatility).
2. **Analog Filtering (Signal vs. Coincidence)**: Evaluate which of the top historical analogs share genuine structural/sector/macro linkages with ${sym} right now vs. pure chart coincidence.
3. **30-Day Scenario Ranges (Bull / Base / Bear)**: Grounded in the empirical +5d/+14d/+30d forward distribution and median max drawdown, outline expected paths, key catalysts, and specific **invalidation triggers** that break the base case.

${ctx}`,
      };
    case 'catalysts':
      return {
        title: `${sym} — Why Is It Moving? (Divergence & Catalysts)`,
        prompt: `${langInstr}

Explain why ${sym} is currently outperforming or lagging its peers and macro anchors:
1. **Relative Strength Verdict**: Compare ${sym}'s 7D and 30D performance against its direct peers and macro anchors (alpha spread & correlation).
2. **Catalyst Attribution**: Connect the recent news headlines and macro tags to the observed price/volatility regime.
3. **What to Watch Next**: Name the top 2–3 upcoming drivers or peer divergences that could confirm or reverse this move.

${ctx}`,
      };
    case 'lead_lag':
      return {
        title: `${sym} — Peer & Macro Lead-Lag Divergence`,
        prompt: `${langInstr}

Analyze structural lead-lag relationships around ${sym}:
1. **Supply-Chain / Sector Spreads**: Highlight the most meaningful divergences between ${sym} and its direct peers (${intel.target.profile.peers.slice(0, 5).join(', ') || 'peers'}).
2. **Macro Sensitivity Check**: Interpret ${sym}'s 30D correlation with macro anchors (SPY, QQQ, TLT, GLD/XAUUSD, BTCUSDT).
3. **Catch-Up vs. Breakdown Risk**: Assess whether current divergence looks like healthy leadership or vulnerable crowding, and what peer confirmation to watch.

${ctx}`,
      };
    case 'thesis':
      return {
        title: `${sym} — Thesis Journal & Invalidation Plan (${intel.target.as_of_date})`,
        prompt: `${langInstr}

Draft a concise, auditable **30-Day Research Thesis Snapshot** for ${sym} so I can review and grade this call 14–30 days from now:
1. **Core Hypothesis** (1–2 sentences anchored to today's price ${intel.target.last_close} and regime).
2. **Supporting Quantitative & Analog Evidence** (cite exact metrics & empirical hit rates).
3. **Key Risks & Concrete Invalidation Levels** (price/drawdown thresholds, peer breakdown signals, or news shocks).
4. **30-Day Post-Mortem Checklist** (3 measurable criteria to grade this thesis in 30 days).

${ctx}`,
      };
  }
}

export function buildWatchlistRiskPrompt(
  risk: WatchlistRiskResponse,
  lang: 'en' | 'zh'
): { title: string; prompt: string } {
  const langInstr =
    lang === 'zh'
      ? 'Respond in concise, professional Chinese (keeping ticker symbols and quant terms in English).'
      : 'Respond in concise, professional English.';

  const ctx = [
    `=== WATCHLIST RISK & CONCENTRATION SNAPSHOT ===`,
    `Symbols Analyzed: ${risk.symbols_analyzed} | Avg 30D Pairwise Correlation: ${risk.avg_pairwise_corr_30d} | Crowding Level: ${risk.crowding_level}`,
    '',
    `Top Correlated Pairs (30D):`,
    ...risk.high_corr_pairs.map(
      (p) => `- ${p.symbol_a} <-> ${p.symbol_b}: r=${p.corr_30d} (shared tags: ${p.shared_tags.join(', ') || 'none'})`
    ),
    '',
    `Sector Concentration:`,
    ...risk.sector_breakdown.map((s) => `- ${s.name}: ${s.count} symbols (${s.pct}%) [${s.symbols.join(', ')}]`),
    '',
    `Macro Factor Exposure:`,
    ...risk.macro_factor_exposure.map((m) => `- ${m.name}: ${m.count} symbols (${m.pct}%) [${m.symbols.join(', ')}]`),
    '',
    `Watchlist Movers (7D / 30D / Ann. Vol):`,
    ...risk.movers.map((m) => `- ${m.symbol} (${m.sector}): 7D ${m.return_7d_pct}% | 30D ${m.return_30d_pct}% | Vol ${m.vol_ann_pct}%`),
  ].join('\n');

  return {
    title: `Watchlist Risk & Crowding Audit (${risk.crowding_level})`,
    prompt: `${langInstr}

Perform a **Watchlist Risk & Hidden Concentration Audit** using the exact 30D correlation and factor data below:
1. **Hidden Factor Crowding**: Identify which holdings are effectively trading as one macro/sector bet.
2. **Stress-Test Scenarios**: Explain which 2–3 macro shocks (e.g., rates spike, tariffs/semis shock, risk-off liquidity squeeze) would hit the most symbols simultaneously.
3. **Diversification & Hedge Observations**: Point out existing natural diversifiers in the watchlist (low/negative correlation) and what factor exposure is missing.

${ctx}`,
  };
}
