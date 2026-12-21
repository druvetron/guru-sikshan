/**
 * One session for both roles. The access token is short-lived (15 min); a
 * refresh token renews it. installAuthRefresh() wraps fetch so any API call
 * that gets 401 refreshes once and retries, without every page knowing.
 */
// '' = same origin (production behind the proxy). Dev builds talk to :3000.
export const API_URL: string = import.meta.env.VITE_API_URL || '';

export type Role = 'teacher' | 'admin' | 'super_admin';

const ACCESS = 'gs_access_token';
const REFRESH = 'gs_refresh_token';
const ROLE = 'gs_role';
const USER = 'gs_user';

export function getAccessToken(): string | null {
  return localStorage.getItem(ACCESS);
}

export function getRole(): Role | null {
  return localStorage.getItem(ROLE) as Role | null;
}

export function getStoredUser<T = any>(): T | null {
  try {
    const raw = localStorage.getItem(USER);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function setSession(s: { accessToken: string; refreshToken?: string; role?: Role; user?: unknown }) {
  localStorage.setItem(ACCESS, s.accessToken);
  if (s.refreshToken) localStorage.setItem(REFRESH, s.refreshToken);
  if (s.role) localStorage.setItem(ROLE, s.role);
  if (s.user !== undefined) localStorage.setItem(USER, JSON.stringify(s.user));
}

export function updateStoredUser(patch: Record<string, unknown>) {
  const user = getStoredUser() || {};
  localStorage.setItem(USER, JSON.stringify({ ...user, ...patch }));
}

export function clearSession() {
  [ACCESS, REFRESH, ROLE, USER, 'diet_admin_token', 'diet_admin_user', 'teacher_token', 'teacher_session']
    .forEach((k) => localStorage.removeItem(k));
}

export function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = getAccessToken();
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

let refreshing: Promise<boolean> | null = null;
const nativeFetch = window.fetch.bind(window);

/** Renew the access token once, shared by every request that hit a 401 at the same time. */
export function refreshAccessToken(): Promise<boolean> {
  const refreshToken = localStorage.getItem(REFRESH);
  if (!refreshToken) return Promise.resolve(false);
  refreshing ??= nativeFetch(`${API_URL}/api/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken }),
  })
    .then(async (res) => {
      if (!res.ok) return false;
      const body = await res.json();
      setSession({ accessToken: body.accessToken, refreshToken: body.refreshToken, role: body.role });
      return true;
    })
    .catch(() => false)
    .finally(() => { setTimeout(() => { refreshing = null; }, 0); });
  return refreshing;
}

function isApiCall(url: string): boolean {
  const base = API_URL || window.location.origin;
  return url.startsWith(`${base}/api/`) || url.startsWith('/api/');
}

export function signOutAndGoToLogin() {
  clearSession();
  if (!window.location.pathname.startsWith('/login')) window.location.assign('/login');
}

export function installAuthRefresh() {
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const res = await nativeFetch(input, init);
    if (res.status !== 401 || !isApiCall(url) || url.includes('/api/auth/')) return res;
    const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
    if (!headers.has('Authorization')) return res;

    if (await refreshAccessToken()) {
      headers.set('Authorization', `Bearer ${getAccessToken()}`);
      return nativeFetch(input instanceof Request ? input.url : input, { ...init, headers });
    }
    signOutAndGoToLogin();
    return res;
  };
}

export async function logoutEverywhere() {
  const refreshToken = localStorage.getItem(REFRESH);
  if (refreshToken) {
    await nativeFetch(`${API_URL}/api/auth/logout`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken }),
    }).catch(() => {});
  }
  clearSession();
}
