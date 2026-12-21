/** Teacher pages' backend helpers (same session as the admin pages). */
import { API_URL as BASE, authHeaders as headers, signOutAndGoToLogin } from '@/lib/session';

export const API_URL = BASE;
export const authHeaders = headers;

/** After the automatic refresh has failed, a 401 means the session is over. */
export function handleUnauthorized(res: Response): boolean {
  if (res.status !== 401) return false;
  signOutAndGoToLogin();
  return true;
}
