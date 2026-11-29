export type UserRole = 'admin' | 'editor' | 'viewer';

export interface AuthUser {
  id: string;
  username: string;
  display_name: string;
  role: UserRole;
  created_at: string;
  updated_at: string;
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: AuthUser | null;
  mfa_required?: boolean;
  message?: string;
}

export interface CreateUserInput {
  username: string;
  display_name?: string;
  password: string;
  role: UserRole;
}

export interface UpdateUserInput {
  display_name?: string;
  role?: UserRole;
  password?: string;
}

const API_BASE = '/api/v1';

async function handleJson<T>(resp: Response): Promise<T> {
  if (!resp.ok) {
    let msg = `HTTP ${resp.status}`;
    try {
      const body = (await resp.json()) as { error?: string };
      if (body.error) msg = body.error;
    } catch {
      // ignore non-json
    }
    throw new Error(msg);
  }
  return (await resp.json()) as T;
}

export async function getAuthMe(): Promise<AuthMeResponse> {
  const resp = await fetch(`${API_BASE}/auth/me`, { credentials: 'same-origin' });
  return handleJson<AuthMeResponse>(resp);
}

export async function loginUser(
  username: string,
  password: string,
  totpCode?: string
): Promise<AuthMeResponse> {
  // Try unified .momology.xyz SSO first (proxied at /api/sso/v1/auth/login on Caddy)
  try {
    const ssoResp = await fetch('/api/sso/v1/auth/login', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, totp_code: totpCode ?? '' }),
    });
    // If /api/sso is wired (not 404/502), handle the unified SSO response directly
    if (ssoResp.status !== 404 && ssoResp.status !== 502 && ssoResp.status !== 503) {
      const body = (await ssoResp.json().catch(() => ({}))) as {
        mfa_required?: boolean;
        message?: string;
        error?: string;
      };
      if (ssoResp.status === 202 && body.mfa_required) {
        return { authenticated: false, user: null, mfa_required: true, message: body.message };
      }
      if (!ssoResp.ok) {
        throw new Error(body.error || body.message || `HTTP ${ssoResp.status}`);
      }
      // Re-fetch /api/v1/auth/me on Coffee so we receive Coffee's exact mapped role
      return getAuthMe();
    }
  } catch (err) {
    if (err instanceof Error && !err.message.includes('Failed to fetch')) {
      throw err;
    }
  }

  // Fallback for standalone local Coffee dev without Caddy SSO proxy
  const resp = await fetch(`${API_BASE}/auth/login`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  return handleJson<AuthMeResponse>(resp);
}

export async function logoutUser(): Promise<void> {
  await Promise.allSettled([
    fetch('/api/sso/v1/auth/logout', { method: 'POST', credentials: 'include' }),
    fetch(`${API_BASE}/auth/logout`, { method: 'POST', credentials: 'same-origin' }),
  ]);
}

export async function changeOwnPassword(
  currentPassword: string,
  newPassword: string
): Promise<void> {
  const resp = await fetch(`${API_BASE}/auth/change-password`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
  });
  await handleJson<{ status: string }>(resp);
}

export async function listUsers(): Promise<AuthUser[]> {
  const resp = await fetch(`${API_BASE}/users`, { credentials: 'same-origin' });
  const data = await handleJson<{ items: AuthUser[] }>(resp);
  return data.items ?? [];
}

export async function createUser(input: CreateUserInput): Promise<AuthUser> {
  const resp = await fetch(`${API_BASE}/users`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return handleJson<AuthUser>(resp);
}

export async function updateUser(id: string, input: UpdateUserInput): Promise<AuthUser> {
  const resp = await fetch(`${API_BASE}/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return handleJson<AuthUser>(resp);
}

export async function deleteUser(id: string): Promise<void> {
  const resp = await fetch(`${API_BASE}/users/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  });
  if (!resp.ok && resp.status !== 204) {
    let msg = `HTTP ${resp.status}`;
    try {
      const body = (await resp.json()) as { error?: string };
      if (body.error) msg = body.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
}
