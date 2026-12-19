/** Shared backend client helpers for the teacher app. */
export const API_URL = import.meta.env.VITE_API_URL || 'http://127.0.0.1:3000';

export const TOKEN_KEY = 'teacher_token';
export const SESSION_KEY = 'teacher_session';

export function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = localStorage.getItem(TOKEN_KEY);
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

/** Clears the stored session and sends the user to login if the token is no longer valid. */
export function handleUnauthorized(res: Response): boolean {
  if (res.status !== 401) return false;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(SESSION_KEY);
  if (!window.location.pathname.startsWith('/login')) window.location.assign('/login');
  return true;
}
