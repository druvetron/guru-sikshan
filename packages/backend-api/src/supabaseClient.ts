import { createClient } from '@supabase/supabase-js';
import ws from 'ws';
import { config } from './config.js';

const RETRY_STATUSES = new Set([502, 503, 504]);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * fetch with retries for flaky connections ("TypeError: terminated",
 * ECONNRESET, a gateway timeout). Reads are retried on network errors and
 * 502/503/504. Writes are retried only when the request never reached the
 * server (connection refused / reset before a response), so nothing is
 * written twice.
 */
export async function fetchWithRetry(input: string | URL | Request, init: RequestInit = {}, attempts = 3): Promise<Response> {
  const method = (init.method || 'GET').toUpperCase();
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(input, init);
      if (SAFE_METHODS.has(method) && RETRY_STATUSES.has(res.status) && attempt < attempts) {
        await sleep(250 * 2 ** (attempt - 1));
        continue;
      }
      return res;
    } catch (err: any) {
      lastError = err;
      const code = err?.cause?.code || err?.code || '';
      const neverSent = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'].includes(code);
      const retryable = SAFE_METHODS.has(method) || neverSent;
      if (!retryable || attempt === attempts || init.signal?.aborted) throw err;
      await sleep(250 * 2 ** (attempt - 1));
    }
  }
  throw lastError;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const supabase = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
  },
  global: { fetch: fetchWithRetry as typeof fetch },
  realtime: {
    transport: ws as any,
  },
});

export default supabase;
