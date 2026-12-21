/** Admin-side API for the review, insight and evaluation pages. */
import { API_URL, authHeaders } from '@/lib/session';

async function call<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, { ...init, headers: { ...authHeaders(), ...(init.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) throw new Error(body.error || `Request failed (${res.status})`);
  return body as T;
}

export async function downloadFile(path: string, filename: string) {
  const res = await fetch(`${API_URL}${path}`, { headers: authHeaders() });
  if (!res.ok) throw new Error('Download failed');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

export function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export const adminApi = {
  sessions: (params: Record<string, any>) => call(`/api/dashboard/sessions${qs(params)}`).then((r) => r.data),
  session: (id: string) => call(`/api/dashboard/sessions/${id}`).then((r) => r.data),
  exportSessions: (params: Record<string, any>) =>
    downloadFile(`/api/dashboard/sessions/export.csv${qs(params)}`, `assistant-sessions-${new Date().toISOString().slice(0, 10)}.csv`),

  unanswered: (days = 30) => call(`/api/dashboard/insights/unanswered?days=${days}`).then((r) => r.data),
  usage: (days = 90) => call(`/api/dashboard/insights/usage?days=${days}`).then((r) => r.data),

  retrieve: (question: string, answer = false) =>
    call('/api/dashboard/retrieve', { method: 'POST', body: JSON.stringify({ question, answer, k: 3 }) }),

  goldenQuestions: () => call('/api/dashboard/eval/questions').then((r) => r.data.questions),
  addGolden: (q: any) => call('/api/dashboard/eval/questions', { method: 'POST', body: JSON.stringify(q) }),
  updateGolden: (id: string, q: any) => call(`/api/dashboard/eval/questions/${id}`, { method: 'PUT', body: JSON.stringify(q) }),
  deleteGolden: (id: string) => call(`/api/dashboard/eval/questions/${id}`, { method: 'DELETE' }),
  runEval: (withAnswers: boolean) => call('/api/dashboard/eval/run', { method: 'POST', body: JSON.stringify({ withAnswers }) }),
  evalRuns: () => call('/api/dashboard/eval/runs').then((r) => r.data.runs),
  evalRun: (id: string) => call(`/api/dashboard/eval/runs/${id}`).then((r) => r.data.run),

  tickets: (status?: string) => call(`/api/dashboard/mentor-tickets${qs({ status })}`).then((r) => r.data.tickets),
  updateTicket: (id: string, body: any) =>
    call(`/api/dashboard/mentor-tickets/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),

  clusterReport: (from?: string, to?: string) => call(`/api/dashboard/reports/clusters${qs({ from, to })}`).then((r) => r.data),
  exportClusterReport: (from?: string, to?: string) =>
    downloadFile(`/api/dashboard/reports/clusters${qs({ from, to, format: 'csv' })}`, `cluster-report.csv`),
  certificates: () => call('/api/dashboard/certificates').then((r) => r.data.certificates),
  revokeCertificate: (id: string, revoked: boolean) =>
    call(`/api/dashboard/certificates/${id}`, { method: 'PATCH', body: JSON.stringify({ revoked }) }),

  moduleIngestion: (id: string) => call(`/api/dashboard/modules/${id}/ingestion`),
};

export const pct = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v * 100)}%`);
