import type { GatewayConfig } from './config.js';
import { AntigravityCliProvider } from './providers/antigravityCli.js';
import { CodexCliProvider } from './providers/codexCli.js';
import type { AIProvider, AIProviderId } from './providers/types.js';

export class ProviderRegistry {
  private readonly providers = new Map<AIProviderId, AIProvider>();

  constructor(cfg: GatewayConfig) {
    this.register(new AntigravityCliProvider(cfg));
    this.register(new CodexCliProvider(cfg));
  }

  register(provider: AIProvider): void {
    this.providers.set(provider.id, provider);
  }

  get(id: string): AIProvider | undefined {
    return this.providers.get(id.trim().toLowerCase() as AIProviderId);
  }

  list(): AIProvider[] {
    return Array.from(this.providers.values());
  }
}
