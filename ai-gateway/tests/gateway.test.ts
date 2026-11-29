import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { canUseProvider, hasAiPermission, type AuthenticatedContext } from '../src/auth.js';
import {
  extractAllowedAuthUrl,
  extractDeviceCode,
  stripAnsi,
  validateSubmittedAuthCode,
} from '../src/authFlowManager.js';
import { loadConfig } from '../src/config.js';
import { BurstRateLimiter, ConcurrencySemaphore, InflightCreditTracker } from '../src/limiter.js';
import {
  AntigravityCliProvider,
  parseAgyModelsOutput,
  parseAgyStreamLine,
} from '../src/providers/antigravityCli.js';
import { parseCodexModelsCache, parseCodexStreamLine } from '../src/providers/codexCli.js';
import { composePrompt } from '../src/providers/types.js';
import { buildScrubbedEnv, withEphemeralWorkDir } from '../src/sandbox.js';

test('buildScrubbedEnv strips DB passwords and app secrets from child env', () => {
  process.env.AI_DB_PASSWORD = 'super-secret-db-password';
  process.env.AUTH_ENCRYPTION_KEY = 'super-secret-enc-key';
  const env = buildScrubbedEnv({
    homeDir: '/var/lib/ai-auth/antigravity',
    extraEnv: { CODEX_HOME: '/var/lib/ai-auth/codex' },
  });

  assert.equal(env.HOME, '/var/lib/ai-auth/antigravity');
  assert.equal(env.CODEX_HOME, '/var/lib/ai-auth/codex');
  assert.equal(env.AI_DB_PASSWORD, undefined);
  assert.equal(env.AUTH_ENCRYPTION_KEY, undefined);
  assert.equal(env.POSTGRES_PASSWORD, undefined);
});

test('withEphemeralWorkDir creates empty isolated dir and deletes it on exit', async () => {
  const workRoot = path.join(os.tmpdir(), `ai-gateway-test-${Date.now()}`);
  let createdDir = '';
  const result = await withEphemeralWorkDir(workRoot, async (dir) => {
    createdDir = dir;
    const entries = await fs.readdir(dir);
    assert.deepEqual(entries, []);
    await fs.writeFile(path.join(dir, 'scratch.txt'), 'hello');
    return 'ok';
  });

  assert.equal(result, 'ok');
  await assert.rejects(() => fs.access(createdDir));
  await fs.rm(workRoot, { recursive: true, force: true });
});

test('ConcurrencySemaphore enforces max parallel executions and wakes waiters', async () => {
  const sem = new ConcurrencySemaphore(2);
  const r1 = await sem.acquire();
  const r2 = await sem.acquire();
  assert.equal(sem.activeCount, 2);

  let acquiredThird = false;
  const p3 = sem.acquire().then((rel) => {
    acquiredThird = true;
    return rel;
  });

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(acquiredThird, false);
  assert.equal(sem.queuedCount, 1);

  r1();
  const r3 = await p3;
  assert.equal(acquiredThird, true);
  assert.equal(sem.activeCount, 2);
  r2();
  r3();
  assert.equal(sem.activeCount, 0);
});

test('BurstRateLimiter and InflightCreditTracker enforce per-user caps', () => {
  const limiter = new BurstRateLimiter(2, 60_000);
  const t0 = 1_000_000;
  assert.equal(limiter.allow('u1', t0).allowed, true);
  assert.equal(limiter.allow('u1', t0 + 1000).allowed, true);
  const blocked = limiter.allow('u1', t0 + 2000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 55);
  assert.equal(limiter.allow('u1', t0 + 61_000).allowed, true);

  const credits = new InflightCreditTracker();
  const rel1 = credits.reserve('u1', 'gemini', 2);
  assert.equal(credits.reserved('u1', 'gemini'), 2);
  const rel2 = credits.reserve('u1', 'gemini', 1);
  assert.equal(credits.reserved('u1', 'gemini'), 3);
  rel1();
  assert.equal(credits.reserved('u1', 'gemini'), 1);
  rel2();
  assert.equal(credits.reserved('u1', 'gemini'), 0);
});

test('RBAC permission helpers isolate providers per user and grant admins full access', () => {
  const geminiOnly: AuthenticatedContext = {
    user: {
      id: 'u-1',
      username: 'alice',
      display_name: 'Alice',
      is_superadmin: false,
      totp_enabled: true,
      mfa_verified: true,
      disabled: false,
      permissions: { ai: ['gemini'] },
    },
    canGemini: true,
    canCodex: false,
    isAdmin: false,
  };
  assert.equal(canUseProvider(geminiOnly, 'gemini'), true);
  assert.equal(canUseProvider(geminiOnly, 'codex'), false);
  assert.equal(hasAiPermission(geminiOnly.user, 'admin'), false);

  const disabledUser = { ...geminiOnly.user, disabled: true };
  assert.equal(hasAiPermission(disabledUser, 'gemini'), false);

  const adminCtx: AuthenticatedContext = {
    user: { ...geminiOnly.user, is_superadmin: true, permissions: {} },
    canGemini: true,
    canCodex: true,
    isAdmin: true,
  };
  assert.equal(canUseProvider(adminCtx, 'gemini'), true);
  assert.equal(canUseProvider(adminCtx, 'codex'), true);
});

test('parseAgyStreamLine handles Antigravity CLI stream-json deltas, results, and errors', () => {
  assert.deepEqual(
    parseAgyStreamLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_type: 'agent_response',
          state: 'ACTIVE',
          text_delta: 'Hello ',
        },
      })
    ),
    { delta: 'Hello ' }
  );
  assert.deepEqual(
    parseAgyStreamLine(
      JSON.stringify({
        event: 'result',
        result: { status: 'SUCCESS', response: 'Full answer' },
      })
    ),
    { finalText: 'Full answer' }
  );
  assert.deepEqual(
    parseAgyStreamLine(
      JSON.stringify({
        event: 'result',
        result: { status: 'ERROR', error: 'authentication required' },
      })
    ),
    { error: 'authentication required' }
  );
  assert.equal(
    parseAgyStreamLine(JSON.stringify({ event: 'init', conversation_id: 'abc' })),
    null
  );
});

test('parseCodexStreamLine handles item.completed agent_message, deltas, and errors', () => {
  assert.deepEqual(
    parseCodexStreamLine(JSON.stringify({ type: 'item.delta', delta: 'Chunk ' })),
    { delta: 'Chunk ' }
  );
  assert.deepEqual(
    parseCodexStreamLine(
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'agent_message', text: 'Analysis complete.' },
      })
    ),
    { finalText: 'Analysis complete.' }
  );
  assert.deepEqual(
    parseCodexStreamLine(JSON.stringify({ type: 'turn.failed', error: { message: 'Rate limited' } })),
    { error: 'Rate limited' }
  );
  assert.equal(
    parseCodexStreamLine(JSON.stringify({ type: 'thread.started', thread_id: 't1' })),
    null
  );
});

test('composePrompt combines system prompt, bounded history, and user turn cleanly', () => {
  const prompt = composePrompt({
    system: 'Be concise.',
    history: [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello!' },
    ],
    prompt: 'Analyze BTC trend.',
  });
  assert.match(prompt, /<system>\nBe concise\.\n<\/system>/);
  assert.match(prompt, /User: Hi\n\nAssistant: Hello!/);
  assert.ok(prompt.endsWith('Analyze BTC trend.'));
});

test('AntigravityCliProvider enforces strict deny-all permissions in settings.json', async () => {
  const tmpAuth = path.join(os.tmpdir(), `ai-gateway-agy-policy-${Date.now()}`);
  const cliDir = path.join(tmpAuth, 'antigravity', '.gemini', 'antigravity-cli');
  await fs.mkdir(cliDir, { recursive: true });
  await fs.writeFile(
    path.join(cliDir, 'settings.json'),
    JSON.stringify({ colorScheme: 'dark', agentMode: 'auto', permissions: { allow: ['command(*)'] } })
  );

  const cfg = { ...loadConfig(), authDir: tmpAuth, agyCliBin: 'nonexistent-agy-bin' };
  const prov = new AntigravityCliProvider(cfg);
  await assert.rejects(() => prov.complete({ prompt: 'hi' }));

  const settings = JSON.parse(
    await fs.readFile(path.join(cliDir, 'settings.json'), 'utf8')
  ) as {
    colorScheme: string;
    agentMode: string;
    toolPermission: string;
    disableSlashCommands: boolean;
    allowNonWorkspaceAccess: boolean;
    permissions: { allow: string[]; ask: string[]; deny: string[] };
  };
  assert.equal(settings.colorScheme, 'dark');
  assert.equal(settings.agentMode, '');
  assert.equal(settings.toolPermission, 'strict');
  assert.equal(settings.disableSlashCommands, true);
  assert.equal(settings.allowNonWorkspaceAccess, false);
  assert.deepEqual(settings.permissions.allow, []);
  assert.ok(settings.permissions.deny.includes('command(*)'));
  assert.ok(settings.permissions.deny.includes('read_file(*)'));
  assert.ok(settings.permissions.deny.includes('write_file(*)'));

  await fs.rm(tmpAuth, { recursive: true, force: true });
});

test('parseCodexModelsCache filters hidden models, preserves priority, and assigns weights', () => {
  const models = parseCodexModelsCache({
    models: [
      { slug: 'gpt-5.3-codex-spark', display_name: 'GPT-5.3 Codex Spark', priority: 2, visibility: 'list' },
      { slug: 'gpt-5.4', display_name: 'GPT-5.4', priority: 0, visibility: 'list' },
      { slug: 'internal-hidden-model', display_name: 'Hidden', priority: 1, visibility: 'hide' },
      { slug: 'gpt-5.2-codex', priority: 1, visibility: 'list' },
    ],
  });

  assert.deepEqual(
    models.map((m) => [m.id, m.credit_weight]),
    [
      ['default', 2],
      ['gpt-5.4', 2],
      ['gpt-5.2-codex', 2],
      ['gpt-5.3-codex-spark', 1],
    ]
  );
  assert.equal(models[2].label, 'GPT 5.2 Codex');
});

test('parseAgyModelsOutput parses agy models table and assigns credit weights', () => {
  const output = [
    'gemini-4-neon-xhigh            Gemini 4 Neon (XHigh)',
    'gemini-4-carbon-medium         Gemini 4 Carbon (Medium)',
    'gemini-4-hydrogen-medium       Gemini 4 Hydrogen (Medium)',
    'gemini-pro-orchestrator-neon   Orchestrator (Neon)',
  ].join('\n');

  const models = parseAgyModelsOutput(output);
  assert.deepEqual(
    models.map((m) => [m.id, m.label, m.credit_weight]),
    [
      ['default', 'Antigravity Default (Auto)', 1],
      ['gemini-4-neon-xhigh', 'Gemini 4 Neon (XHigh)', 2],
      ['gemini-4-carbon-medium', 'Gemini 4 Carbon (Medium)', 2],
      ['gemini-4-hydrogen-medium', 'Gemini 4 Hydrogen (Medium)', 1],
      ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)', 2],
    ]
  );
});

test('authFlowManager extracts allowlisted OAuth URLs and rejects untrusted hosts', () => {
  const agyOutput =
    '\x1b[36mVisit this URL:\x1b[0m https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&state=123\r\n' +
    'Also ignore https://evil.example.com/phish?x=1';
  assert.equal(
    extractAllowedAuthUrl('gemini', agyOutput),
    'https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&state=123'
  );
  assert.equal(extractAllowedAuthUrl('gemini', 'https://evil.example.com/oauth'), null);

  const codexOutput =
    '\x1b[1mOpen this link in your browser:\x1b[0m\n  https://auth.openai.com/codex/device\nEnter this one-time code:\n  ABCD-5678\n';
  assert.equal(extractAllowedAuthUrl('codex', codexOutput), 'https://auth.openai.com/codex/device');
  assert.equal(extractDeviceCode(codexOutput), 'ABCD-5678');
  assert.equal(stripAnsi('\x1b[32mOK\x1b[0m'), 'OK');
});

test('validateSubmittedAuthCode blocks control characters and accepts valid OAuth codes', () => {
  assert.equal(validateSubmittedAuthCode('4/0AQSTgQ-valid_code_12345').ok, true);
  assert.equal(validateSubmittedAuthCode('bad\ncode').ok, false);
  assert.equal(validateSubmittedAuthCode('bad\x1b[31mcode').ok, false);
  assert.equal(validateSubmittedAuthCode('   ').ok, false);
});

test('loadConfig refuses placeholder AI_DB_PASSWORD in production mode', () => {
  const prevEnv = process.env.APP_ENV;
  const prevPass = process.env.AI_DB_PASSWORD;
  try {
    process.env.APP_ENV = 'production';
    process.env.AI_DB_PASSWORD = 'ai_dev_password_change_me';
    assert.throws(() => loadConfig(), /placeholder AI_DB_PASSWORD/i);
  } finally {
    if (prevEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = prevEnv;
    if (prevPass === undefined) delete process.env.AI_DB_PASSWORD;
    else process.env.AI_DB_PASSWORD = prevPass;
  }
});
