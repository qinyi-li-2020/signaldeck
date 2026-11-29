import fs from 'node:fs/promises';
import path from 'node:path';
import type { GatewayConfig } from '../config.js';
import { runSandboxedCli } from '../sandbox.js';
import {
  composePrompt,
  type AIProvider,
  type ParsedStreamEvent,
  type ProviderGenerateRequest,
  type ProviderGenerateResult,
  type ProviderHealth,
  type ProviderModelInfo,
} from './types.js';

export function formatModelLabel(slug: string): string {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => {
      if (/^gpt$/i.test(part)) return 'GPT';
      if (/^o\d/i.test(part)) return part.toLowerCase();
      if (/^\d/.test(part)) return part;
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

export function inferCodexWeight(slug: string): number {
  const s = slug.toLowerCase();
  if (s.includes('mini') || s.includes('nano') || s.includes('spark')) return 1;
  return 2;
}

/**
 * Parse OpenAI Codex CLI's `$CODEX_HOME/models_cache.json` (synced from the user's
 * live ChatGPT Plus/Pro OAuth session) into sorted ProviderModelInfo entries.
 */
export function parseCodexModelsCache(raw: unknown): ProviderModelInfo[] {
  const defaultEntry: ProviderModelInfo = {
    id: 'default',
    label: 'Codex Default (Auto)',
    credit_weight: 2,
  };

  if (!raw || typeof raw !== 'object') {
    return [defaultEntry];
  }

  const list = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as { models?: unknown }).models)
      ? ((raw as { models: unknown[] }).models)
      : [];

  type RawItem = {
    slug?: unknown;
    id?: unknown;
    display_name?: unknown;
    visibility?: unknown;
    priority?: unknown;
    supported_in_api?: unknown;
  };

  const discovered: Array<{ info: ProviderModelInfo; priority: number; idx: number }> = [];
  const seen = new Set<string>(['default']);

  list.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object') return;
    const item = entry as RawItem;
    const slug =
      typeof item.slug === 'string'
        ? item.slug.trim()
        : typeof item.id === 'string'
          ? item.id.trim()
          : '';
    if (!slug || seen.has(slug)) return;

    const vis = typeof item.visibility === 'string' ? item.visibility.toLowerCase() : 'list';
    if (vis === 'hide' || vis === 'hidden') return;

    seen.add(slug);
    const label =
      typeof item.display_name === 'string' && item.display_name.trim()
        ? item.display_name.trim()
        : formatModelLabel(slug);
    const priority = typeof item.priority === 'number' && Number.isFinite(item.priority) ? item.priority : idx;

    discovered.push({
      info: {
        id: slug,
        label,
        credit_weight: inferCodexWeight(slug),
      },
      priority,
      idx,
    });
  });

  discovered.sort((a, b) => (a.priority !== b.priority ? a.priority - b.priority : a.idx - b.idx));
  return [defaultEntry, ...discovered.map((d) => d.info)];
}

/**
 * Parse one JSONL event from `codex exec --json`.
 * Handles item.completed (agent_message), text delta events, error events, and plain-text fallback.
 */
export function parseCodexStreamLine(line: string): ParsedStreamEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  if (!trimmed.startsWith('{')) {
    return { delta: `${line}\n` };
  }

  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    const type = typeof obj.type === 'string' ? obj.type : '';

    // Incremental agent message delta (newer Codex JSONL schema)
    if (type === 'item.delta' || type === 'response.output_text.delta') {
      const delta =
        typeof obj.delta === 'string'
          ? obj.delta
          : typeof obj.text === 'string'
            ? obj.text
            : '';
      if (delta) return { delta };
      return null;
    }

    // Completed item: { type: "item.completed", item: { type: "agent_message", text: "..." } }
    if (type === 'item.completed' && typeof obj.item === 'object' && obj.item !== null) {
      const item = obj.item as Record<string, unknown>;
      if (item.type === 'agent_message' || item.type === 'message') {
        if (typeof item.text === 'string' && item.text.trim()) {
          return { finalText: item.text };
        }
        if (Array.isArray(item.content)) {
          const joined = item.content
            .map((part) =>
              typeof part === 'object' && part !== null && typeof (part as { text?: unknown }).text === 'string'
                ? (part as { text: string }).text
                : ''
            )
            .join('');
          if (joined.trim()) return { finalText: joined };
        }
      }
      return null;
    }

    if (type === 'error' || type === 'turn.failed') {
      const errObj = obj.error as { message?: string } | string | undefined;
      const msg =
        typeof errObj === 'string'
          ? errObj
          : errObj?.message ?? (typeof obj.message === 'string' ? obj.message : 'Codex CLI error');
      return { error: msg };
    }

    // Ignore lifecycle/metadata events (thread.started, turn.started, turn.completed, usage)
    return null;
  } catch {
    return { delta: `${line}\n` };
  }
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function binaryExists(bin: string): Promise<boolean> {
  if (path.isAbsolute(bin)) {
    return fileExists(bin);
  }
  const pathEnv = process.env.PATH ?? '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['', '.cmd', '.exe', '.bat'] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      if (await fileExists(path.join(dir, `${bin}${ext}`))) {
        return true;
      }
    }
  }
  return false;
}

export class CodexCliProvider implements AIProvider {
  readonly id = 'codex' as const;
  readonly name = 'OpenAI Codex CLI (ChatGPT Plus)';
  readonly requiredPermission = 'codex';
  models: ProviderModelInfo[] = [
    { id: 'default', label: 'Codex Default (Auto)', credit_weight: 2 },
  ];

  private readonly codexHome: string;
  private modelsLoadedAt = 0;

  constructor(private readonly cfg: GatewayConfig) {
    this.codexHome = path.join(cfg.authDir, 'codex');
  }

  getModelWeight(model?: string): number {
    const normalized = (model ?? 'default').trim().toLowerCase();
    const match = this.models.find((m) => m.id.toLowerCase() === normalized);
    if (match) return match.credit_weight;
    return inferCodexWeight(normalized);
  }

  invalidateCache(): void {
    this.modelsLoadedAt = 0;
    this.models = [{ id: 'default', label: 'Codex Default (Auto)', credit_weight: 2 }];
  }

  private async readModelsCacheFile(): Promise<ProviderModelInfo[] | null> {
    for (const candidate of [
      path.join(this.codexHome, 'models_cache.json'),
      path.join(this.codexHome, '.codex', 'models_cache.json'),
    ]) {
      try {
        const raw = await fs.readFile(candidate, 'utf8');
        const parsed = parseCodexModelsCache(JSON.parse(raw));
        if (parsed.length > 1) return parsed;
      } catch {
        // try next candidate
      }
    }
    return null;
  }

  async discoverModels(force = false): Promise<ProviderModelInfo[]> {
    if (this.cfg.codexModelsOverride.length > 0) {
      this.models = [
        { id: 'default', label: 'Codex Default (Auto)', credit_weight: 2 },
        ...this.cfg.codexModelsOverride.map((slug) => ({
          id: slug,
          label: formatModelLabel(slug),
          credit_weight: inferCodexWeight(slug),
        })),
      ];
      return this.models;
    }

    if (!force && this.modelsLoadedAt > 0 && Date.now() - this.modelsLoadedAt < 60_000) {
      return this.models;
    }

    let discovered = await this.readModelsCacheFile();
    if (!discovered && (await binaryExists(this.cfg.codexCliBin))) {
      // Trigger a lightweight cache refresh if Codex is logged in but hasn't written models_cache.json yet
      try {
        const probe = await runSandboxedCli({
          bin: this.cfg.codexCliBin,
          args: ['debug', 'models'],
          homeDir: this.codexHome,
          extraEnv: { CODEX_HOME: this.codexHome },
          workRoot: this.cfg.workRoot,
          timeoutMs: 8_000,
          maxOutputBytes: 256 * 1024,
        });
        discovered = await this.readModelsCacheFile();
        if (!discovered && probe.exitCode === 0 && probe.stdout.trim().startsWith('{')) {
          const fromStdout = parseCodexModelsCache(JSON.parse(probe.stdout));
          if (fromStdout.length > 1) discovered = fromStdout;
        }
      } catch {
        // non-fatal; keep default model entry
      }
    }

    if (discovered && discovered.length > 0) {
      this.models = discovered;
    }
    this.modelsLoadedAt = Date.now();
    return this.models;
  }

  async health(): Promise<ProviderHealth> {
    const binOk = await binaryExists(this.cfg.codexCliBin);
    const hasAuth =
      (await fileExists(path.join(this.codexHome, 'auth.json'))) ||
      (await fileExists(path.join(this.codexHome, '.codex', 'auth.json')));

    const models = hasAuth ? await this.discoverModels() : this.models;
    const status = !binOk ? 'unavailable' : hasAuth ? 'ready' : 'auth_required';
    return {
      id: this.id,
      name: this.name,
      status,
      binary_found: binOk,
      authenticated: hasAuth,
      auth_hint:
        'Connect via Homepage -> Identity Portal -> Integrations (or run `./ai-gateway/scripts/auth-cli.sh codex` on the server).',
      models,
    };
  }

  async complete(req: ProviderGenerateRequest, signal?: AbortSignal): Promise<ProviderGenerateResult> {
    return this.stream(req, () => {}, signal);
  }

  async stream(
    req: ProviderGenerateRequest,
    onDelta: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<ProviderGenerateResult> {
    await fs.mkdir(this.codexHome, { recursive: true, mode: 0o700 });

    const start = Date.now();
    const model = (req.model ?? 'default').trim() || 'default';
    const promptText = composePrompt(req);

    // Strictly read-only, ephemeral, no MCP servers, prompt passed via stdin ('-')
    const args = [
      'exec',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      '--ephemeral',
      '--json',
      '-c',
      'mcp_servers={}',
    ];
    if (model !== 'default') {
      args.push('-m', model);
    }
    args.push('-');

    let streamed = '';
    let finalOverride = '';
    let streamErr = '';

    const res = await runSandboxedCli({
      bin: this.cfg.codexCliBin,
      args,
      stdin: promptText,
      homeDir: this.codexHome,
      extraEnv: { CODEX_HOME: this.codexHome },
      workRoot: this.cfg.workRoot,
      timeoutMs: this.cfg.requestTimeoutMs,
      maxOutputBytes: this.cfg.maxOutputBytes,
      signal,
      onStdoutLine: (line) => {
        const parsed = parseCodexStreamLine(line);
        if (!parsed) return;
        if (parsed.error) {
          streamErr = parsed.error;
          return;
        }
        if (parsed.delta) {
          streamed += parsed.delta;
          onDelta(parsed.delta);
        } else if (parsed.finalText) {
          if (!streamed) {
            onDelta(parsed.finalText);
          }
          finalOverride = parsed.finalText;
        }
      },
    });

    if (res.aborted) {
      throw new Error('Request cancelled');
    }
    if (res.timedOut) {
      throw new Error(`Codex CLI timed out after ${Math.round(this.cfg.requestTimeoutMs / 1000)}s`);
    }
    if (res.exitCode !== 0) {
      const detail = (streamErr || res.stderr || res.stdout).trim().slice(0, 400);
      if (/login|auth|unauthorized|token|credential/i.test(detail)) {
        throw new Error(
          `Codex CLI is not authenticated. Run 'sudo ./ai-gateway/scripts/auth-cli.sh codex' on the VPS.`
        );
      }
      throw new Error(detail || `Codex CLI exited with code ${res.exitCode}`);
    }

    const text = (finalOverride || streamed || res.stdout).trim();
    if (!text) {
      throw new Error('Codex CLI returned an empty response');
    }

    // Invalidate models cache timestamp so any freshly synced models_cache.json is picked up
    this.modelsLoadedAt = 0;

    return {
      text,
      model,
      latencyMs: Date.now() - start,
    };
  }
}
