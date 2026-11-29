export type AIProviderId = 'gemini' | 'codex';

export type ProviderHealthStatus = 'ready' | 'auth_required' | 'unavailable';

export interface ProviderModelInfo {
  id: string;
  label: string;
  credit_weight: number;
}

export interface ProviderHealth {
  id: AIProviderId;
  name: string;
  status: ProviderHealthStatus;
  binary_found: boolean;
  authenticated: boolean;
  auth_hint: string;
  models: ProviderModelInfo[];
}

export interface ConversationTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ProviderGenerateRequest {
  prompt: string;
  system?: string;
  model?: string;
  history?: ConversationTurn[];
}

export interface ProviderGenerateResult {
  text: string;
  model: string;
  latencyMs: number;
}

export interface ParsedStreamEvent {
  delta?: string;
  finalText?: string;
  error?: string;
}

export interface AIProvider {
  readonly id: AIProviderId;
  readonly name: string;
  readonly requiredPermission: string;
  readonly models: ProviderModelInfo[];
  getModelWeight(model?: string): number;
  health(): Promise<ProviderHealth>;
  invalidateCache?(): void;
  complete(req: ProviderGenerateRequest, signal?: AbortSignal): Promise<ProviderGenerateResult>;
  stream(
    req: ProviderGenerateRequest,
    onDelta: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<ProviderGenerateResult>;
}

/**
 * Assemble a deterministic text prompt combining optional system instructions,
 * bounded prior conversation history, and the latest user turn.
 */
export function composePrompt(req: ProviderGenerateRequest): string {
  const parts: string[] = [];

  if (req.system && req.system.trim()) {
    parts.push(`<system>\n${req.system.trim()}\n</system>`);
  }

  const history = req.history ?? [];
  if (history.length > 0) {
    const recent = history.slice(-12);
    const lines = recent.map((turn) =>
      turn.role === 'user' ? `User: ${turn.content}` : `Assistant: ${turn.content}`
    );
    parts.push(`<conversation_history>\n${lines.join('\n\n')}\n</conversation_history>`);
  }

  parts.push(req.prompt.trim());
  return parts.join('\n\n');
}
