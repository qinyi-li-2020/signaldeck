import type { IncomingMessage } from 'node:http';
import type { AIProviderId } from './providers/types.js';

export interface AuthUser {
  id: string;
  username: string;
  display_name: string;
  is_superadmin: boolean;
  totp_enabled: boolean;
  mfa_verified: boolean;
  disabled: boolean;
  permissions: Record<string, string[]>;
}

export interface AuthMeResponse {
  user: AuthUser | null;
  can_ai_gemini?: boolean;
  can_ai_codex?: boolean;
  is_ai_admin?: boolean;
  is_superadmin?: boolean;
}

export interface AuthenticatedContext {
  user: AuthUser;
  canGemini: boolean;
  canCodex: boolean;
  isAdmin: boolean;
}

export function hasAiPermission(user: AuthUser | null, perm: string): boolean {
  if (!user || user.disabled) return false;
  if (user.is_superadmin) return true;
  const aiPerms = user.permissions?.ai ?? [];
  return aiPerms.includes(perm) || aiPerms.includes('admin');
}

export function canUseProvider(ctx: AuthenticatedContext, providerId: AIProviderId): boolean {
  if (ctx.isAdmin) return true;
  if (providerId === 'gemini') return ctx.canGemini;
  if (providerId === 'codex') return ctx.canCodex;
  return hasAiPermission(ctx.user, providerId);
}

export async function authenticateRequest(
  req: IncomingMessage,
  authMeUrl: string
): Promise<AuthenticatedContext | null> {
  const cookie = req.headers.cookie;
  if (!cookie || !cookie.includes('momology_session=')) {
    return null;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const res = await fetch(authMeUrl, {
      method: 'GET',
      headers: {
        cookie,
        accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;

    const payload = (await res.json()) as AuthMeResponse;
    if (!payload.user || payload.user.disabled) {
      return null;
    }

    const user = payload.user;
    const isAdmin = Boolean(
      payload.is_superadmin ||
        payload.is_ai_admin ||
        user.is_superadmin ||
        hasAiPermission(user, 'admin')
    );
    const canGemini = Boolean(isAdmin || payload.can_ai_gemini || hasAiPermission(user, 'gemini'));
    const canCodex = Boolean(isAdmin || payload.can_ai_codex || hasAiPermission(user, 'codex'));

    return {
      user,
      canGemini,
      canCodex,
      isAdmin,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function recordAuditEvent(
  authServiceUrl: string,
  payload: {
    event_type: string;
    user_id?: string;
    username: string;
    ip_address?: string;
    details?: Record<string, unknown>;
  }
): Promise<void> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3_000);
  try {
    await fetch(`${authServiceUrl.replace(/\/+$/, '')}/internal/audit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch {
    // non-fatal best-effort audit delivery
  } finally {
    clearTimeout(timeout);
  }
}
