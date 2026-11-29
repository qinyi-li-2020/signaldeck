import fs from 'node:fs';
import path from 'node:path';

export interface GatewayConfig {
  port: number;
  authMeUrl: string;
  authServiceUrl: string;
  dbHost: string;
  dbPort: number;
  dbName: string;
  dbUser: string;
  dbPassword: string;
  authDir: string;
  workRoot: string;
  maxConcurrency: number;
  defaultGeminiDailyLimit: number;
  defaultCodexDailyLimit: number;
  burstPerMin: number;
  requestTimeoutMs: number;
  maxPromptChars: number;
  maxOutputBytes: number;
  agyCliBin: string;
  codexCliBin: string;
  geminiModelsOverride: string[];
  codexModelsOverride: string[];
}

function readSecretEnv(envKey: string, fallback = ''): string {
  const filePath = process.env[`${envKey}_FILE`];
  if (filePath) {
    try {
      const content = fs.readFileSync(filePath, 'utf8').trim();
      if (content) return content;
    } catch {
      // fall through to env var
    }
  }
  return (process.env[envKey] ?? fallback).trim();
}

function parseIntEnv(key: string, fallback: number, min: number, max: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function parseCsvEnv(key: string): string[] {
  const raw = process.env[key];
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadConfig(): GatewayConfig {
  const appEnv = (process.env.APP_ENV ?? 'development').trim().toLowerCase();
  const cookieSecure = ['1', 'true', 'yes', 'on'].includes(
    (process.env.AUTH_COOKIE_SECURE ?? '').trim().toLowerCase()
  );
  const isProd = appEnv === 'production' || appEnv === 'prod' || cookieSecure;
  const dbPassword = readSecretEnv('AI_DB_PASSWORD', 'ai_dev_password_change_me');

  if (
    isProd &&
    (!dbPassword ||
      dbPassword === 'ai_dev_password_change_me' ||
      dbPassword.includes('change_me') ||
      dbPassword.includes('replace_with'))
  ) {
    throw new Error(
      'Refusing to start ai-gateway in production with placeholder AI_DB_PASSWORD. Set a strong secret or run ./scripts/setup.sh.'
    );
  }

  const authMeUrl = (process.env.AUTH_ME_URL ?? 'http://auth-service:8082/api/v1/auth/me').trim();
  const explicitAuthBase = (process.env.AUTH_SERVICE_URL ?? '').trim().replace(/\/+$/, '');
  const inferredAuthBase = authMeUrl.replace(/\/api\/v1\/auth\/me.*$/, '');

  return {
    port: parseIntEnv('PORT', 8085, 1, 65535),
    authMeUrl,
    authServiceUrl: explicitAuthBase || inferredAuthBase || 'http://auth-service:8082',
    dbHost: (process.env.AI_DB_HOST ?? 'postgres').trim(),
    dbPort: parseIntEnv('AI_DB_PORT', 5432, 1, 65535),
    dbName: (process.env.AI_DB_NAME ?? 'momology_ai').trim(),
    dbUser: (process.env.AI_DB_USER ?? 'ai_app').trim(),
    dbPassword,
    authDir: path.resolve(process.env.AI_AUTH_DIR ?? '/var/lib/ai-auth'),
    workRoot: path.resolve(process.env.AI_WORK_ROOT ?? '/tmp/ai-work'),
    maxConcurrency: parseIntEnv('AI_MAX_CONCURRENCY', 2, 1, 8),
    defaultGeminiDailyLimit: parseIntEnv('AI_DEFAULT_GEMINI_DAILY_LIMIT', 20, 1, 500),
    defaultCodexDailyLimit: parseIntEnv('AI_DEFAULT_CODEX_DAILY_LIMIT', 20, 1, 500),
    burstPerMin: parseIntEnv('AI_BURST_PER_MIN', 6, 1, 60),
    requestTimeoutMs: parseIntEnv('AI_REQUEST_TIMEOUT_MS', 120_000, 10_000, 300_000),
    maxPromptChars: parseIntEnv('AI_MAX_PROMPT_CHARS', 32_768, 1024, 131_072),
    maxOutputBytes: parseIntEnv('AI_MAX_OUTPUT_BYTES', 512 * 1024, 16 * 1024, 4 * 1024 * 1024),
    agyCliBin: (process.env.AGY_CLI_BIN ?? 'agy').trim(),
    codexCliBin: (process.env.CODEX_CLI_BIN ?? 'codex').trim(),
    geminiModelsOverride: parseCsvEnv('AI_GEMINI_MODELS'),
    codexModelsOverride: parseCsvEnv('AI_CODEX_MODELS'),
  };
}
