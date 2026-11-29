import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface ScrubbedEnvOptions {
  homeDir: string;
  extraEnv?: Record<string, string>;
}

/**
 * Construct a minimal, strictly scrubbed subprocess environment so spawned CLI processes
 * NEVER inherit database passwords, internal URLs, or unrelated container variables.
 */
export function buildScrubbedEnv(opts: ScrubbedEnvOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: opts.homeDir,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    TERM: 'dumb',
    NO_COLOR: '1',
    CI: '1',
  };
  if (opts.extraEnv) {
    for (const [k, v] of Object.entries(opts.extraEnv)) {
      if (v !== undefined) {
        env[k] = v;
      }
    }
  }
  return env;
}

export async function withEphemeralWorkDir<T>(
  workRoot: string,
  fn: (workDir: string) => Promise<T>
): Promise<T> {
  await fs.mkdir(workRoot, { recursive: true, mode: 0o700 });
  const dir = path.join(workRoot, `req-${crypto.randomUUID()}`);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {
      // best-effort cleanup
    });
  }
}

export interface SandboxedCliOptions {
  bin: string;
  args: string[];
  stdin?: string;
  homeDir: string;
  extraEnv?: Record<string, string>;
  workRoot: string;
  timeoutMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
  onStdoutLine?: (line: string) => void;
}

export interface SandboxedCliResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
}

export async function runSandboxedCli(opts: SandboxedCliOptions): Promise<SandboxedCliResult> {
  return withEphemeralWorkDir(opts.workRoot, async (cwd) => {
    return new Promise<SandboxedCliResult>((resolve, reject) => {
      const env = buildScrubbedEnv({
        homeDir: opts.homeDir,
        extraEnv: opts.extraEnv,
      });

      const child = spawn(opts.bin, opts.args, {
        cwd,
        env,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let lineBuf = '';
      let timedOut = false;
      let aborted = false;
      let settled = false;

      const killChild = () => {
        try {
          child.kill('SIGTERM');
          setTimeout(() => {
            if (!child.killed) {
              try {
                child.kill('SIGKILL');
              } catch {
                // ignore
              }
            }
          }, 2_000).unref();
        } catch {
          // ignore
        }
      };

      const timer = setTimeout(() => {
        timedOut = true;
        killChild();
      }, opts.timeoutMs);

      const onAbort = () => {
        aborted = true;
        killChild();
      };
      if (opts.signal) {
        if (opts.signal.aborted) {
          onAbort();
        } else {
          opts.signal.addEventListener('abort', onAbort, { once: true });
        }
      }

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > opts.maxOutputBytes) {
          killChild();
          return;
        }
        const text = chunk.toString('utf8');
        stdout += text;
        if (opts.onStdoutLine) {
          lineBuf += text;
          let nl = lineBuf.indexOf('\n');
          while (nl !== -1) {
            const line = lineBuf.slice(0, nl).replace(/\r$/, '');
            lineBuf = lineBuf.slice(nl + 1);
            if (line.length > 0) {
              opts.onStdoutLine(line);
            }
            nl = lineBuf.indexOf('\n');
          }
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderrBytes += chunk.length;
        if (stderrBytes <= 64 * 1024) {
          stderr += chunk.toString('utf8');
        }
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
        reject(err);
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
        if (opts.onStdoutLine && lineBuf.trim().length > 0) {
          opts.onStdoutLine(lineBuf.replace(/\r$/, ''));
        }
        resolve({
          exitCode: code,
          stdout,
          stderr,
          timedOut,
          aborted,
        });
      });

      if (opts.stdin !== undefined) {
        child.stdin.write(opts.stdin);
      }
      child.stdin.end();
    });
  });
}
