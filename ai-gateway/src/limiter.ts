export class ConcurrencySemaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  get activeCount(): number {
    return this.active;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw new Error('request aborted');
    }

    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return this.createReleaser();
    }

    return new Promise<() => void>((resolve, reject) => {
      const onReady = () => {
        if (signal) signal.removeEventListener('abort', onAbort);
        this.active += 1;
        resolve(this.createReleaser());
      };

      const onAbort = () => {
        const idx = this.queue.indexOf(onReady);
        if (idx >= 0) this.queue.splice(idx, 1);
        reject(new Error('request aborted while queued'));
      };

      this.queue.push(onReady);
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  private createReleaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
      const next = this.queue.shift();
      if (next) next();
    };
  }
}

export class BurstRateLimiter {
  private readonly windows = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs = 60_000
  ) {}

  allow(userId: string, nowMs = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const cutoff = nowMs - this.windowMs;
    const prev = this.windows.get(userId) ?? [];
    const recent = prev.filter((ts) => ts > cutoff);

    if (recent.length >= this.maxRequests) {
      this.windows.set(userId, recent);
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      return { allowed: false, retryAfterSec };
    }

    recent.push(nowMs);
    this.windows.set(userId, recent);
    return { allowed: true, retryAfterSec: 0 };
  }
}

export class InflightCreditTracker {
  private readonly inflight = new Map<string, number>();

  private key(userId: string, provider: string): string {
    return `${userId}:${provider}`;
  }

  reserved(userId: string, provider: string): number {
    return this.inflight.get(this.key(userId, provider)) ?? 0;
  }

  reserve(userId: string, provider: string, weight: number): () => void {
    const k = this.key(userId, provider);
    this.inflight.set(k, (this.inflight.get(k) ?? 0) + weight);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = (this.inflight.get(k) ?? 0) - weight;
      if (next <= 0) this.inflight.delete(k);
      else this.inflight.set(k, next);
    };
  }
}
