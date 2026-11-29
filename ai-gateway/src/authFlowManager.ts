import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { GatewayConfig } from './config.js';
import type { AIProviderId, ProviderHealth } from './providers/types.js';
import type { ProviderRegistry } from './registry.js';
import { buildScrubbedEnv } from './sandbox.js';

export type AuthFlowStatus =
  | 'idle'
  | 'starting'
  | 'awaiting_user'
  | 'verifying'
  | 'connected'
  | 'failed';

export type AuthFlowType = 'oauth_code' | 'device_code';

export interface AuthFlowSnapshot {
  provider: AIProviderId;
  flow_type: AuthFlowType;
  status: AuthFlowStatus;
  auth_url: string | null;
  device_code: string | null;
  message: string;
  started_at: string | null;
  expires_at: string | null;
  error: string | null;
}

export interface ProviderAuthAdminView {
  health: ProviderHealth;
  flow: AuthFlowSnapshot;
}

const FLOW_TTL_MS: Record<AIProviderId, number> = {
  gemini: 5 * 60_000,
  codex: 10 * 60_000,
};

/**
 * Strip ANSI escape sequences (CSI, OSC, control chars except newline) from PTY/CLI output.
 */
export function stripAnsi(input: string): string {
  return input
    // OSC sequences (e.g. hyperlinks or window title)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    // CSI sequences
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    // Remaining 2-byte ESC sequences
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/\r/g, '\n');
}

/**
 * Extract and strictly allowlist an OAuth / device verification URL for a provider.
 * Never returns arbitrary or untrusted URLs from CLI output.
 */
export function extractAllowedAuthUrl(provider: AIProviderId, rawOutput: string): string | null {
  const clean = stripAnsi(rawOutput);
  const candidates = clean.match(/https:\/\/[^\s"'<>|`\u2500-\u257f]+/g) ?? [];

  let best: string | null = null;
  for (const raw of candidates) {
    const trimmed = raw.replace(/[.,;:)\]}']+$/g, '');
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:') continue;
    const host = parsed.hostname.toLowerCase();
    const allowed =
      provider === 'gemini'
        ? host === 'accounts.google.com' || host.endsWith('.google.com')
        : host === 'auth.openai.com' || host.endsWith('.openai.com');
    if (!allowed) continue;

    // Prefer full OAuth/device URLs over generic root links
    if (!best || trimmed.length > best.length) {
      best = trimmed;
    }
  }
  return best;
}

/**
 * Extract an OpenAI device authorization user code (e.g. "ABCD-1234" or "WXYZ-12345").
 */
export function extractDeviceCode(rawOutput: string): string | null {
  const clean = stripAnsi(rawOutput);
  // Prefer codes explicitly mentioned near "code" or "enter"
  const contextual = clean.match(
    /(?:code|enter|one-time)[^\n]{0,60}?\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/i
  );
  if (contextual && contextual[1]) {
    const code = contextual[1].toUpperCase();
    if (!/^(HTTP|UTF8|SHA2|TLS1)-/.test(code)) {
      return code;
    }
  }
  // Fallback: standalone uppercase code on its own line
  for (const line of clean.split('\n')) {
    const m = line.trim().match(/^([A-Z0-9]{4,5}-[A-Z0-9]{4,5})$/);
    if (m && m[1] && !/^(HTTP|UTF8|SHA2|TLS1)-/.test(m[1])) {
      return m[1];
    }
  }
  return null;
}

/**
 * Validate an OAuth authorization code (or callback URL) pasted by the admin for Antigravity CLI.
 * Rejects control characters and oversize payloads to prevent PTY/escape injection.
 */
export function validateSubmittedAuthCode(
  raw: string
): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Authorization code is required.' };
  }
  if (trimmed.length < 6 || trimmed.length > 2048) {
    return { ok: false, error: 'Authorization code length is out of valid range (6–2048 chars).' };
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    return { ok: false, error: 'Authorization code must be a single line with no control characters.' };
  }
  return { ok: true, value: trimmed };
}

interface ActiveFlow {
  provider: AIProviderId;
  flowType: AuthFlowType;
  status: AuthFlowStatus;
  authUrl: string | null;
  deviceCode: string | null;
  message: string;
  startedAt: number | null;
  expiresAt: number | null;
  error: string | null;
  child: ChildProcess | null;
  timer: NodeJS.Timeout | null;
  pollTimer: NodeJS.Timeout | null;
  outputBuf: string;
  onReadyResolvers: Array<() => void>;
}

async function resolvePtyRunner(): Promise<string | null> {
  const candidates = [
    '/usr/local/bin/pty-runner.py',
    path.resolve(process.cwd(), 'scripts', 'pty-runner.py'),
    path.resolve(process.cwd(), 'ai-gateway', 'scripts', 'pty-runner.py'),
  ];
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

export class AuthFlowManager {
  private readonly flows = new Map<AIProviderId, ActiveFlow>();

  constructor(
    private readonly cfg: GatewayConfig,
    private readonly registry: ProviderRegistry
  ) {
    this.flows.set('gemini', this.createIdleFlow('gemini'));
    this.flows.set('codex', this.createIdleFlow('codex'));
  }

  private createIdleFlow(provider: AIProviderId): ActiveFlow {
    return {
      provider,
      flowType: provider === 'gemini' ? 'oauth_code' : 'device_code',
      status: 'idle',
      authUrl: null,
      deviceCode: null,
      message: '',
      startedAt: null,
      expiresAt: null,
      error: null,
      child: null,
      timer: null,
      pollTimer: null,
      outputBuf: '',
      onReadyResolvers: [],
    };
  }

  private snapshot(flow: ActiveFlow): AuthFlowSnapshot {
    return {
      provider: flow.provider,
      flow_type: flow.flowType,
      status: flow.status,
      auth_url: flow.authUrl,
      device_code: flow.deviceCode,
      message: flow.message,
      started_at: flow.startedAt ? new Date(flow.startedAt).toISOString() : null,
      expires_at: flow.expiresAt ? new Date(flow.expiresAt).toISOString() : null,
      error: flow.error,
    };
  }

  private notifyReady(flow: ActiveFlow): void {
    const resolvers = flow.onReadyResolvers.splice(0, flow.onReadyResolvers.length);
    for (const resolve of resolvers) resolve();
  }

  private cleanupProcess(flow: ActiveFlow): void {
    if (flow.timer) {
      clearTimeout(flow.timer);
      flow.timer = null;
    }
    if (flow.pollTimer) {
      clearInterval(flow.pollTimer);
      flow.pollTimer = null;
    }
    const child = flow.child;
    flow.child = null;
    if (child && !child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (!child.killed) {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }, 1_500).unref();
    }
  }

  async getStatus(): Promise<Record<AIProviderId, ProviderAuthAdminView>> {
    const geminiProv = this.registry.get('gemini');
    const codexProv = this.registry.get('codex');
    const [geminiHealth, codexHealth] = await Promise.all([
      geminiProv ? geminiProv.health() : Promise.reject(new Error('gemini provider missing')),
      codexProv ? codexProv.health() : Promise.reject(new Error('codex provider missing')),
    ]);

    return {
      gemini: {
        health: geminiHealth,
        flow: this.snapshot(this.flows.get('gemini')!),
      },
      codex: {
        health: codexHealth,
        flow: this.snapshot(this.flows.get('codex')!),
      },
    };
  }

  async start(provider: AIProviderId, opts?: { force?: boolean }): Promise<AuthFlowSnapshot> {
    if (opts?.force) {
      await this.clearStoredCredentials(provider);
    }

    const prev = this.flows.get(provider);
    if (prev) {
      this.cleanupProcess(prev);
      this.notifyReady(prev);
    }

    const flow = this.createIdleFlow(provider);
    flow.status = 'starting';
    flow.startedAt = Date.now();
    flow.expiresAt = flow.startedAt + FLOW_TTL_MS[provider];
    flow.message =
      provider === 'gemini'
        ? 'Starting Antigravity CLI remote OAuth session...'
        : 'Requesting OpenAI Codex device authorization code...';
    this.flows.set(provider, flow);

    const ptyRunner = await resolvePtyRunner();
    const homeDir =
      provider === 'gemini'
        ? path.join(this.cfg.authDir, 'antigravity')
        : path.join(this.cfg.authDir, 'codex');

    await fs.mkdir(homeDir, { recursive: true, mode: 0o700 });
    if (provider === 'gemini') {
      await fs.mkdir(path.join(homeDir, '.local', 'share', 'keyrings'), { recursive: true, mode: 0o700 });
      await fs.mkdir(path.join(homeDir, '.cache'), { recursive: true, mode: 0o700 });
      await fs.mkdir(path.join(homeDir, '.gemini', 'antigravity-cli'), { recursive: true, mode: 0o700 });
    }

    const extraEnv: Record<string, string> =
      provider === 'gemini'
        ? {
            DBUS_SESSION_BUS_ADDRESS:
              process.env.DBUS_SESSION_BUS_ADDRESS || 'unix:path=/tmp/agy-dbus.sock',
            XDG_DATA_HOME: path.join(homeDir, '.local', 'share'),
            XDG_CACHE_HOME: path.join(homeDir, '.cache'),
            AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
            SSH_CONNECTION: '1',
            BROWSER: 'false',
            NO_BROWSER: '1',
            TERM: 'xterm-256color',
            COLUMNS: '512',
            LINES: '40',
          }
        : {
            CODEX_HOME: homeDir,
            BROWSER: 'false',
            NO_BROWSER: '1',
            TERM: 'xterm-256color',
            COLUMNS: '240',
            LINES: '40',
          };

    const env = buildScrubbedEnv({ homeDir, extraEnv });
    const targetCmd =
      provider === 'gemini'
        ? [this.cfg.agyCliBin]
        : [this.cfg.codexCliBin, 'login', '--device-auth'];

    const spawnBin = ptyRunner ? 'python3' : targetCmd[0];
    const spawnArgs = ptyRunner ? [ptyRunner, ...targetCmd] : targetCmd.slice(1);

    const child = spawn(spawnBin, spawnArgs, {
      cwd: homeDir,
      env,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    flow.child = child;

    const handleChunk = (chunk: Buffer) => {
      if (this.flows.get(provider) !== flow) return;
      const text = chunk.toString('utf8');
      flow.outputBuf = (flow.outputBuf + text).slice(-32 * 1024);

      const url = extractAllowedAuthUrl(provider, flow.outputBuf);
      if (url && url !== flow.authUrl) {
        flow.authUrl = url;
      }

      if (provider === 'codex') {
        const code = extractDeviceCode(flow.outputBuf);
        if (code && code !== flow.deviceCode) {
          flow.deviceCode = code;
        }
        if (flow.authUrl && flow.deviceCode && flow.status === 'starting') {
          flow.status = 'awaiting_user';
          flow.message =
            'Open the OpenAI link, enter the one-time code below, and approve with your ChatGPT account.';
          this.notifyReady(flow);
        }
      } else {
        if (flow.authUrl && flow.status === 'starting') {
          flow.status = 'awaiting_user';
          flow.message =
            'Open the Google OAuth link, sign in with your Google AI Pro account, and paste the authorization code below.';
          this.notifyReady(flow);
        }
      }
    };

    child.stdout?.on('data', handleChunk);
    child.stderr?.on('data', handleChunk);

    child.on('error', (err) => {
      if (this.flows.get(provider) !== flow) return;
      flow.status = 'failed';
      flow.error = `Failed to launch ${provider} login process: ${err.message}`;
      flow.message = flow.error;
      this.cleanupProcess(flow);
      this.notifyReady(flow);
    });

    child.on('close', async (code) => {
      if (this.flows.get(provider) !== flow) return;
      this.cleanupProcess(flow);
      const prov = this.registry.get(provider);
      prov?.invalidateCache?.();

      if (provider === 'codex') {
        const health = prov ? await prov.health().catch(() => null) : null;
        if (code === 0 || health?.authenticated) {
          flow.status = 'connected';
          flow.error = null;
          flow.message = 'Codex CLI authenticated and ready.';
          this.notifyReady(flow);
          return;
        }
      } else if (flow.status === 'verifying' || flow.status === 'connected') {
        const health = prov ? await prov.health().catch(() => null) : null;
        if (health?.authenticated) {
          flow.status = 'connected';
          flow.error = null;
          flow.message = 'Antigravity CLI authenticated and ready.';
          this.notifyReady(flow);
          return;
        }
      }

      if (flow.status !== 'connected' && flow.status !== 'idle') {
        const snippet = stripAnsi(flow.outputBuf).trim().slice(-240);
        flow.status = 'failed';
        flow.error =
          code === 0
            ? 'Login process exited before credentials were detected.'
            : `Login process exited with code ${code}${snippet ? `: ${snippet}` : ''}`;
        flow.message = flow.error;
      }
      this.notifyReady(flow);
    });

    // Hard TTL watchdog so abandoned auth sessions never linger
    flow.timer = setTimeout(() => {
      if (this.flows.get(provider) !== flow) return;
      if (flow.status === 'connected' || flow.status === 'idle') return;
      flow.status = 'failed';
      flow.error = 'Authentication session timed out. Click Connect to try again.';
      flow.message = flow.error;
      this.cleanupProcess(flow);
      this.notifyReady(flow);
    }, FLOW_TTL_MS[provider]);
    flow.timer.unref();

    // Wait briefly (up to 8s) so the HTTP response immediately carries the extracted URL/code
    await new Promise<void>((resolve) => {
      if (flow.status !== 'starting') {
        resolve();
        return;
      }
      const waitTimer = setTimeout(resolve, 8_000);
      flow.onReadyResolvers.push(() => {
        clearTimeout(waitTimer);
        resolve();
      });
    });

    // If agy was ALREADY authenticated, it may jump straight to the prompt without printing an OAuth URL
    if (provider === 'gemini' && flow.status === 'starting') {
      const prov = this.registry.get('gemini');
      prov?.invalidateCache?.();
      const health = prov ? await prov.health().catch(() => null) : null;
      if (health?.authenticated) {
        flow.status = 'connected';
        flow.message = 'Antigravity CLI is already authenticated.';
        this.cleanupProcess(flow);
      }
    }

    return this.snapshot(flow);
  }

  async submitCode(provider: AIProviderId, rawCode: string): Promise<AuthFlowSnapshot> {
    if (provider !== 'gemini') {
      throw new Error('Codex uses automatic device-code approval — no code paste is required.');
    }

    const validated = validateSubmittedAuthCode(rawCode);
    if (!validated.ok) {
      throw new Error(validated.error);
    }

    const flow = this.flows.get(provider);
    if (!flow || !flow.child || !flow.child.stdin || flow.child.killed) {
      throw new Error('No active Antigravity login session. Click Connect first.');
    }
    if (flow.status !== 'awaiting_user' && flow.status !== 'starting') {
      throw new Error(`Cannot submit authorization code while flow is in state "${flow.status}".`);
    }

    flow.status = 'verifying';
    flow.error = null;
    flow.message = 'Exchanging authorization code with Antigravity CLI...';

    // Write sanitized code + CR to PTY stdin (never log the code!)
    flow.child.stdin.write(`${validated.value}\r`);

    const prov = this.registry.get('gemini');
    const deadline = Date.now() + 25_000;

    while (Date.now() < deadline) {
      if (this.flows.get(provider) !== flow) break;
      await new Promise((r) => setTimeout(r, 1_200));

      prov?.invalidateCache?.();
      const health = prov ? await prov.health().catch(() => null) : null;
      if (health?.authenticated) {
        try {
          flow.child?.stdin?.write('/exit\r');
        } catch {
          // ignore
        }
        flow.status = 'connected';
        flow.error = null;
        flow.message = 'Antigravity CLI authenticated and ready.';
        this.cleanupProcess(flow);
        return this.snapshot(flow);
      }

      const latestStatus = this.flows.get(provider)?.status;
      if (latestStatus === 'failed') {
        return this.snapshot(flow);
      }
    }

    if (flow.status === 'verifying') {
      flow.status = 'awaiting_user';
      flow.error =
        'Credentials were not detected yet. Double-check the authorization code or click Connect to start a fresh link.';
      flow.message = flow.error;
    }
    return this.snapshot(flow);
  }

  cancel(provider: AIProviderId): AuthFlowSnapshot {
    const flow = this.flows.get(provider);
    if (flow) {
      this.cleanupProcess(flow);
      this.notifyReady(flow);
    }
    const fresh = this.createIdleFlow(provider);
    this.flows.set(provider, fresh);
    return this.snapshot(fresh);
  }

  private async clearStoredCredentials(provider: AIProviderId): Promise<void> {
    if (provider === 'codex') {
      const codexHome = path.join(this.cfg.authDir, 'codex');
      const removeTargets = [
        path.join(codexHome, 'auth.json'),
        path.join(codexHome, '.codex', 'auth.json'),
        path.join(codexHome, 'models_cache.json'),
        path.join(codexHome, '.codex', 'models_cache.json'),
      ];
      await Promise.all(removeTargets.map((p) => fs.rm(p, { force: true }).catch(() => {})));
    } else {
      const agyHome = path.join(this.cfg.authDir, 'antigravity');
      const keyringsDir = path.join(agyHome, '.local', 'share', 'keyrings');
      try {
        const entries = await fs.readdir(keyringsDir);
        await Promise.all(
          entries.map((e) => fs.rm(path.join(keyringsDir, e), { force: true, recursive: true }).catch(() => {}))
        );
      } catch {
        // ignore
      }
      const credFiles = [
        path.join(agyHome, '.gemini', 'antigravity-cli', 'auth.json'),
        path.join(agyHome, '.gemini', 'antigravity-cli', 'credentials.json'),
        path.join(agyHome, '.gemini', 'antigravity', 'auth.json'),
        path.join(agyHome, '.gemini', 'antigravity', 'credentials.json'),
        path.join(agyHome, '.gemini', 'oauth_creds.json'),
      ];
      await Promise.all(credFiles.map((p) => fs.rm(p, { force: true }).catch(() => {})));

      // Re-initialize an unlocked blank GNOME Keyring so the next web login works seamlessly
      const dbusAddr = process.env.DBUS_SESSION_BUS_ADDRESS || 'unix:path=/tmp/agy-dbus.sock';
      await new Promise<void>((resolve) => {
        const kr = spawn(
          'gnome-keyring-daemon',
          ['--daemonize', '--replace', '--unlock', '--components=secrets'],
          {
            env: buildScrubbedEnv({
              homeDir: agyHome,
              extraEnv: {
                DBUS_SESSION_BUS_ADDRESS: dbusAddr,
                XDG_DATA_HOME: path.join(agyHome, '.local', 'share'),
                XDG_CACHE_HOME: path.join(agyHome, '.cache'),
              },
            }),
            shell: false,
            stdio: ['pipe', 'ignore', 'ignore'],
          }
        );
        kr.on('error', () => resolve());
        kr.on('close', () => resolve());
        kr.stdin?.write('\n');
        kr.stdin?.end();
        setTimeout(resolve, 2_000).unref();
      });
    }

    this.registry.get(provider)?.invalidateCache?.();
  }

  async disconnect(provider: AIProviderId): Promise<ProviderAuthAdminView> {
    this.cancel(provider);
    await this.clearStoredCredentials(provider);

    const prov = this.registry.get(provider);
    const health = prov ? await prov.health() : ({} as ProviderHealth);
    return {
      health,
      flow: this.snapshot(this.flows.get(provider)!),
    };
  }

  disposeAll(): void {
    for (const flow of this.flows.values()) {
      this.cleanupProcess(flow);
      this.notifyReady(flow);
    }
  }
}
