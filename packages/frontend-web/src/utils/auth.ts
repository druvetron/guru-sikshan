// Admin pages' auth helpers: the shared session (lib/session.ts) underneath.
import { authHeaders, getAccessToken, clearSession } from '@/lib/session';

export function getRequestHeaders(customHeaders: Record<string, string> = {}): Record<string, string> {
  return authHeaders(customHeaders);
}

export function isLoggedIn(): boolean {
  return !!getAccessToken();
}

export function clearAuthTokens(): void {
  clearSession();
}

export default { getRequestHeaders, isLoggedIn, clearAuthTokens };
