import { constants as fsConstants } from 'node:fs';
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

const DEFAULT_MODEL_ENTRY: ProviderModelInfo = {
  id: 'default',
  label: 'Antigravity Default (Auto)',
  credit_weight: 1,
};

const FALLBACK_AGY_MODELS: ProviderModelInfo[] = [
  DEFAULT_MODEL_ENTRY,
  { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)', credit_weight: 2 },
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', credit_weight: 2 },
  { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)', credit_weight: 2 },
  { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)', credit_weight: 2 },
  { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)', credit_weight: 2 },
  { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)', credit_weight: 1 },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)', credit_weight: 1 },
  { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', credit_weight: 2 },
  { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', credit_weight: 2 },
];

/**
 * Strict deny-all tool rules for Antigravity CLI (~/.gemini/antigravity-cli/settings.json).
 * Antigravity evaluates Deny > Ask > Allow in every mode, and `toolPermission: "strict"`
 * combined with headless soft-deny ensures prompts can NEVER execute shell commands,
 * read/write files, browse URLs, or invoke MCP servers.
 */
const LOCKED_DENY_RULES = [
  'command(*)',
  'read_file(*)',
  'write_file(*)',
  'read_url(*)',
  'execute_url(*)',
  'mcp(*)',
] as const;

const MODEL_CACHE_TTL_MS = 60_000;
const AUTH_PROBE_TTL_MS = 20_000;

export function creditWeightForAgyModel(modelId: string): number {
  const lower = modelId.toLowerCase();
  if (!lower || lower === 'default') return 1;
  if (
    lower.includes('hydrogen') ||
    lower.includes('flash') ||
    lower.endsWith('-low') ||
    lower.includes('-mini') ||
    lower.includes('gpt-oss')
  ) {
    return 1;
  }
  if (
    lower.includes('neon') ||
    lower.includes('carbon') ||
    lower.includes('argon') ||
    lower.includes('orchestrator') ||
    lower.includes('opus') ||
    lower.includes('sonnet') ||
    lower.includes('pro') ||
    lower.includes('xhigh')
  ) {
    return 2;
  }
  return 1;
}

export function formatAgyModelLabel(modelId: string): string {
  return modelId
    .split('-')
    .map((part) => {
      const lower = part.toLowerCase();
      if (lower === 'xhigh') return '(XHigh)';
      if (lower === 'gpt') return 'GPT';
      if (lower === 'oss') return 'OSS';
      if (/^[0-9]/.test(part)) return part;
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

/**
 * Parse `agy models` stdout lines of the form:
 *   gemini-4-neon-xhigh            Gemini 4 Neon (XHigh)
 *   gemini-4-hydrogen-medium       Gemini 4 Hydrogen (Medium)
 */
export function parseAgyModelsOutput(stdout: string): ProviderModelInfo[] {
  const seen = new Set<string>();
  const models: ProviderModelInfo[] = [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    // Skip table headers or decorative dividers
    if (/^(model|slug|id|name)\b/i.test(line) || /^[-=]+$/.test(line)) continue;
    // Expect a valid slug token (letters/digits/dots/hyphens/underscores)
    const match = line.match(/^([a-z0-9][a-z0-9._-]{2,})(?:\s{2,}|\t+|\s+)(.+)$/);
    const slug = match ? match[1].trim() : /^[a-z0-9][a-z0-9._-]{2,}$/.test(line) ? line : '';
    if (!slug || seen.has(slug)) continue;
    if (/^(error|warning|usage|available|auth)/i.test(slug)) continue;
    seen.add(slug);

    const label = match ? match[2].trim() : formatAgyModelLabel(slug);
    models.push({
      id: slug,
      label: label || formatAgyModelLabel(slug),
      credit_weight: creditWeightForAgyModel(slug),
    });
  }

  return models.length > 0 ? [DEFAULT_MODEL_ENTRY, ...models] : [];
}

/**
 * Parse one NDJSON line emitted by `agy --output-format stream-json`.
 * Official schema:
 *   {"event":"init", ...}
 *   {"event":"step_update","step_update":{"step_type":"agent_response","state":"ACTIVE"|"DONE","text_delta":"..."}}
 *   {"event":"result","result":{"status":"SUCCESS"|"ERROR","response":"...","error":"..."}}
 */
export function parseAgyStreamLine(line: string): ParsedStreamEvent | null {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith('{')) return null;

  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }

  const event = typeof obj.event === 'string' ? obj.event : '';

  if (event === 'step_update' && obj.step_update && typeof obj.step_update === 'object') {
    const step = obj.step_update as Record<string, unknown>;
    if (
      step.step_type === 'agent_response' &&
      typeof step.text_delta === 'string' &&
      step.text_delta.length > 0
    ) {
      return { delta: step.text_delta };
    }
    return null;
  }

  if (event === 'result' && obj.result && typeof obj.result === 'object') {
    const res = obj.result as Record<string, unknown>;
    const status = typeof res.status === 'string' ? res.status.toUpperCase() : 'SUCCESS';
    if (status !== 'SUCCESS') {
      const errMsg =
        typeof res.error === 'string' && res.error.trim()
          ? res.error.trim()
          : `Antigravity CLI returned status ${status}`;
      return { error: errMsg };
    }
    if (typeof res.response === 'string') {
      return { finalText: res.response };
    }
    return null;
  }

  if (event === 'error') {
    const errObj = obj.error;
    if (typeof errObj === 'string' && errObj.trim()) return { error: errObj.trim() };
    if (errObj && typeof errObj === 'object') {
      const msg = (errObj as Record<string, unknown>).message;
      if (typeof msg === 'string' && msg.trim()) return { error: msg.trim() };
    }
    return { error: 'Antigravity CLI stream error' };
  }

  // Fallback for single-object `--output-format json` envelopes
  if (typeof obj.status === 'string') {
    const status = obj.status.toUpperCase();
    if (status !== 'SUCCESS') {
      const errMsg =
        typeof obj.error === 'string' && obj.error.trim()
          ? obj.error.trim()
          : `Antigravity CLI returned status ${status}`;
      return { error: errMsg };
    }
    if (typeof obj.response === 'string') {
      return { finalText: obj.response };
    }
  }

  return null;
}

export class AntigravityCliProvider implements AIProvider {
  // Keep external provider ID `'gemini'` & RBAC permission `'ai:gemini'` stable for DB/UI compatibility
  readonly id = 'gemini' as const;
  readonly name = 'Google Gemini (Antigravity CLI)';
  readonly requiredPermission = 'gemini';

  private readonly cfg: GatewayConfig;
  private readonly homeDir: string;
  private cachedModels: ProviderModelInfo[] = FALLBACK_AGY_MODELS;
  private cachedModelsAt = 0;
  private inflightModels: Promise<ProviderModelInfo[]> | null = null;
  private cachedAuthState: { authenticated: boolean; checkedAt: number } | null = null;

  constructor(cfg: GatewayConfig) {
    this.cfg = cfg;
    this.homeDir = path.join(cfg.authDir, 'antigravity');
  }

  get models(): ProviderModelInfo[] {
    return this.cachedModels;
  }

  invalidateCache(): void {
    this.cachedAuthState = null;
    this.cachedModelsAt = 0;
  }

  getModelWeight(model?: string): number {
    const normalized = (model ?? 'default').trim();
    const found = this.cachedModels.find((m) => m.id === normalized);
    return found ? found.credit_weight : creditWeightForAgyModel(normalized);
  }

  private buildAgyEnv(): Record<string, string> {
    const dbusAddr = process.env.DBUS_SESSION_BUS_ADDRESS || 'unix:path=/tmp/agy-dbus.sock';
    return {
      DBUS_SESSION_BUS_ADDRESS: dbusAddr,
      XDG_DATA_HOME: path.join(this.homeDir, '.local', 'share'),
      XDG_CACHE_HOME: path.join(this.homeDir, '.cache'),
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
      NO_BROWSER: '1',
      BROWSER: 'false',
    };
  }

  /**
   * Enforce strict non-agentic, deny-all tool permissions in
   * `~/.gemini/antigravity-cli/settings.json` while preserving any unrelated CLI keys.
   */
  private async ensureLockedSettings(): Promise<void> {
    const cliDir = path.join(this.homeDir, '.gemini', 'antigravity-cli');
    await fs.mkdir(cliDir, { recursive: true, mode: 0o700 });

    const settingsPath = path.join(cliDir, 'settings.json');
    let existing: Record<string, unknown> = {};
    try {
      const raw = await fs.readFile(settingsPath, 'utf8');
      existing = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      existing = {};
    }

    const locked: Record<string, unknown> = {
      ...existing,
      agentMode: '',
      toolPermission: 'strict',
      allowNonWorkspaceAccess: false,
      enableTerminalSandbox: false,
      disableSlashCommands: true,
      notifications: false,
      showTips: false,
      showFeedbackSurvey: false,
      permissions: {
        allow: [],
        ask: [],
        deny: [...LOCKED_DENY_RULES],
      },
    };
    await fs.writeFile(settingsPath, JSON.stringify(locked, null, 2) + '\n', { mode: 0o600 });
  }

  private async hasBinary(): Promise<boolean> {
    const bin = this.cfg.agyCliBin;
    const isExecutable = async (p: string): Promise<boolean> => {
      try {
        await fs.access(p, fsConstants.X_OK);
        return true;
      } catch {
        return false;
      }
    };

    if (path.isAbsolute(bin)) {
      return isExecutable(bin);
    }

    const pathEnv = process.env.PATH ?? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
    const dirs = pathEnv.split(path.delimiter).filter(Boolean);
    const exts = process.platform === 'win32' ? ['', '.cmd', '.exe', '.bat'] : [''];
    for (const dir of dirs) {
      for (const ext of exts) {
        if (await isExecutable(path.join(dir, `${bin}${ext}`))) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Check whether persisted Antigravity credentials exist in the container's
   * GNOME Keyring storage (`~/.local/share/keyrings/*.keyring`) or `~/.gemini/`.
   */
  private async hasPersistedCredentials(): Promise<boolean> {
    // 1. Check GNOME Keyring files (an initialized empty keyring is <= ~160 bytes;
    //    storing an OAuth session grows it past 250 bytes).
    const keyringsDir = path.join(this.homeDir, '.local', 'share', 'keyrings');
    try {
      const entries = await fs.readdir(keyringsDir);
      for (const name of entries) {
        if (!name.endsWith('.keyring')) continue;
        const stat = await fs.stat(path.join(keyringsDir, name));
        if (stat.size > 240) return true;
      }
    } catch {
      // directory may not exist yet
    }

    // 2. Check known file-backed credential artifacts under ~/.gemini
    const candidateFiles = [
      path.join(this.homeDir, '.gemini', 'antigravity-cli', 'auth.json'),
      path.join(this.homeDir, '.gemini', 'antigravity-cli', 'credentials.json'),
      path.join(this.homeDir, '.gemini', 'antigravity', 'auth.json'),
      path.join(this.homeDir, '.gemini', 'antigravity', 'credentials.json'),
      path.join(this.homeDir, '.gemini', 'oauth_creds.json'),
    ];
    for (const file of candidateFiles) {
      try {
        const stat = await fs.stat(file);
        if (stat.size > 20) return true;
      } catch {
        // continue
      }
    }

    return false;
  }

  private async discoverModels(force = false): Promise<ProviderModelInfo[]> {
    const now = Date.now();
    if (!force && this.cachedModelsAt > 0 && now - this.cachedModelsAt < MODEL_CACHE_TTL_MS) {
      return this.cachedModels;
    }

    // 1. Explicit env override (`AI_GEMINI_MODELS="gemini-4-neon-medium,gemini-4-hydrogen-medium"`)
    if (this.cfg.geminiModelsOverride.length > 0) {
      const custom: ProviderModelInfo[] = [
        DEFAULT_MODEL_ENTRY,
        ...this.cfg.geminiModelsOverride.map((id) => ({
          id,
          label: formatAgyModelLabel(id),
          credit_weight: creditWeightForAgyModel(id),
        })),
      ];
      this.cachedModels = custom;
      this.cachedModelsAt = now;
      return custom;
    }

    if (this.inflightModels) {
      return this.inflightModels;
    }

    // 2. Live discovery via `agy models` (single-flight to avoid stacking subprocesses)
    this.inflightModels = (async () => {
      try {
        const res = await runSandboxedCli({
          bin: this.cfg.agyCliBin,
          args: ['models'],
          homeDir: this.homeDir,
          extraEnv: this.buildAgyEnv(),
          workRoot: this.cfg.workRoot,
          timeoutMs: 15_000,
          maxOutputBytes: 128 * 1024,
        });
        if (res.exitCode === 0 && res.stdout.trim()) {
          const parsed = parseAgyModelsOutput(res.stdout);
          if (parsed.length > 1) {
            this.cachedModels = parsed;
            this.cachedModelsAt = Date.now();
            return parsed;
          }
        }
      } catch {
        // fall through to defaults
      }

      this.cachedModelsAt = Date.now();
      return this.cachedModels;
    })().finally(() => {
      this.inflightModels = null;
    });

    return this.inflightModels;
  }

  private async isAuthenticated(): Promise<boolean> {
    const now = Date.now();
    if (this.cachedAuthState && now - this.cachedAuthState.checkedAt < AUTH_PROBE_TTL_MS) {
      return this.cachedAuthState.authenticated;
    }

    let authed = await this.hasPersistedCredentials();

    // Fallback check: verify `agy models` succeeds without auth errors if keyring format differs
    if (!authed) {
      try {
        const res = await runSandboxedCli({
          bin: this.cfg.agyCliBin,
          args: ['models'],
          homeDir: this.homeDir,
          extraEnv: this.buildAgyEnv(),
          workRoot: this.cfg.workRoot,
          timeoutMs: 6_000,
          maxOutputBytes: 128 * 1024,
        });
        const combined = `${res.stdout}\n${res.stderr}`.toLowerCase();
        const hasAuthErr =
          combined.includes('authentication required') ||
          combined.includes('not logged in') ||
          combined.includes('sign in') ||
          combined.includes('keyring');
        if (res.exitCode === 0 && !hasAuthErr && parseAgyModelsOutput(res.stdout).length > 1) {
          // Verify keyring or ~/.gemini state actually exists so static model lists don't false-positive
          const cliDirEntries = await fs
            .readdir(path.join(this.homeDir, '.gemini'))
            .catch(() => [] as string[]);
          if (cliDirEntries.some((entry) => entry !== 'antigravity-cli')) {
            authed = true;
          }
        }
      } catch {
        // ignore
      }
    }

    this.cachedAuthState = { authenticated: authed, checkedAt: now };
    return authed;
  }

  async health(): Promise<ProviderHealth> {
    const binaryFound = await this.hasBinary();
    const authenticated = binaryFound ? await this.isAuthenticated() : false;
    const models = binaryFound && authenticated ? await this.discoverModels() : this.cachedModels;
    const status = !binaryFound ? 'unavailable' : authenticated ? 'ready' : 'auth_required';
    return {
      id: this.id,
      name: this.name,
      status,
      binary_found: binaryFound,
      authenticated,
      auth_hint:
        'Connect via Homepage -> Identity Portal -> Integrations (or run `./ai-gateway/scripts/auth-cli.sh agy` on the server).',
      models,
    };
  }

  async complete(
    req: ProviderGenerateRequest,
    signal?: AbortSignal
  ): Promise<ProviderGenerateResult> {
    return this.stream(req, () => {}, signal);
  }

  async stream(
    req: ProviderGenerateRequest,
    onDelta: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<ProviderGenerateResult> {
    const started = Date.now();
    await this.ensureLockedSettings();

    const fullPrompt = composePrompt(req);
    const chosenModel = (req.model ?? 'default').trim();
    const args = [
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--disable-slash-commands',
    ];
    if (chosenModel && chosenModel !== 'default') {
      args.push('--model', chosenModel);
    }

    const stdinPayload =
      JSON.stringify({
        event: 'user',
        message: { content: fullPrompt },
      }) + '\n';

    let streamedText = '';
    let finalText = '';
    let streamError = '';

    const res = await runSandboxedCli({
      bin: this.cfg.agyCliBin,
      args,
      stdin: stdinPayload,
      homeDir: this.homeDir,
      extraEnv: this.buildAgyEnv(),
      workRoot: this.cfg.workRoot,
      timeoutMs: this.cfg.requestTimeoutMs,
      maxOutputBytes: this.cfg.maxOutputBytes,
      signal,
      onStdoutLine: (line) => {
        const parsed = parseAgyStreamLine(line);
        if (!parsed) return;
        if (parsed.error) {
          streamError = parsed.error;
        }
        if (parsed.delta) {
          streamedText += parsed.delta;
          onDelta(parsed.delta);
        }
        if (parsed.finalText) {
          finalText = parsed.finalText;
        }
      },
    });

    if (res.aborted) {
      throw new Error('Request cancelled by client');
    }
    if (res.timedOut) {
      throw new Error(`Antigravity CLI timed out after ${Math.round(this.cfg.requestTimeoutMs / 1000)}s`);
    }
    if (streamError) {
      throw new Error(`Antigravity CLI error: ${streamError}`);
    }

    const output = (finalText || streamedText || res.stdout.trim()).trim();
    if (res.exitCode !== 0 && !output) {
      const errDetail = res.stderr.trim() || `exit code ${res.exitCode}`;
      if (/auth|login|sign in|keyring|unauthorized/i.test(errDetail)) {
        this.cachedAuthState = { authenticated: false, checkedAt: Date.now() };
        throw new Error(
          `Antigravity CLI is not authenticated on the server. Run ./ai-gateway/scripts/auth-cli.sh agy. (${errDetail.slice(0, 240)})`
        );
      }
      throw new Error(`Antigravity CLI failed: ${errDetail.slice(0, 400)}`);
    }

    if (!streamedText && output) {
      onDelta(output);
    }

    // Successful execution proves credentials are valid
    this.cachedAuthState = { authenticated: true, checkedAt: Date.now() };

    return {
      text: output,
      model: chosenModel || 'default',
      latencyMs: Date.now() - started,
    };
  }
}
