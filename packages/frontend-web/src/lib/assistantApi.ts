/** Teacher-side API: assistant sessions, specialists, professional development. */
import { API_URL, authHeaders } from '@/lib/session';

export interface PinnedChunk {
  n: number;
  document: string;
  moduleId: string;
  heading?: string | null;
  pageStart?: number | null;
  pageEnd?: number | null;
  bookPageStart?: number | null;
  bookPageEnd?: number | null;
  content: string;
  relevance?: number | null;
}

export interface SourceLine {
  document?: string;
  module_id?: string;
  pages?: string;
  heading?: string | null;
  other_books?: string[];
}

export type MessageVerdict = 'answered' | 'out_of_context' | 'insufficient_context' | 'error' | null;

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  verdict: MessageVerdict;
  cited: number[] | null;
  agent: string | null;
  card: any;
  latency_ms?: number | null;
  created_at: string;
}

export interface AssistantSession {
  id: string;
  question: string;
  status: 'open' | 'closed';
  verdict: 'answered' | 'insufficient_context' | 'error' | null;
  issueId: string | null;
  parentSessionId?: string | null;
  source: SourceLine;
  confidence: number | null;
  pinnedChunks: PinnedChunk[];
  helpful: boolean | null;
  resolved: boolean | null;
  note: string | null;
  reflection: string | null;
  activeSeconds: number;
  startedAt: string;
  endedAt: string | null;
  messages?: ChatMessage[];
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, { ...init, headers: { ...authHeaders(), ...(init.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) {
    const err = new Error(body.error || `Request failed (${res.status})`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return body as T;
}

export const OUT_OF_CONTEXT = 'Out of context. This is not covered by the sources above.';

export function pagesOf(c: PinnedChunk): string {
  if (c.bookPageStart) {
    return c.bookPageEnd && c.bookPageEnd !== c.bookPageStart ? `pp. ${c.bookPageStart}-${c.bookPageEnd}` : `p. ${c.bookPageStart}`;
  }
  if (c.pageStart) {
    return c.pageEnd && c.pageEnd !== c.pageStart ? `PDF pp. ${c.pageStart}-${c.pageEnd}` : `PDF p. ${c.pageStart}`;
  }
  return '';
}

export const assistantApi = {
  start: (question: string, parentSessionId?: string) =>
    call<{ data: { session: AssistantSession } }>('/api/assistant/sessions', {
      method: 'POST', body: JSON.stringify({ question, ...(parentSessionId ? { parentSessionId } : {}) }),
    }).then((r) => r.data.session),

  list: (limit = 30) =>
    call<{ data: { sessions: AssistantSession[] } }>(`/api/assistant/sessions?limit=${limit}`).then((r) => r.data.sessions),

  get: (id: string) =>
    call<{ data: { session: AssistantSession } }>(`/api/assistant/sessions/${id}`).then((r) => r.data.session),

  end: (id: string, body: { helpful?: boolean; resolved?: boolean; note?: string; reflection?: string }) =>
    call<{ data: { session: AssistantSession } }>(`/api/assistant/sessions/${id}/end`, {
      method: 'POST', body: JSON.stringify(body),
    }).then((r) => r.data.session),

  agent: (id: string, name: string, instruction?: string) =>
    call<{ data: { userMessage: ChatMessage; message: ChatMessage; status: string } }>(
      `/api/assistant/sessions/${id}/agents/${name}`,
      { method: 'POST', body: JSON.stringify(instruction ? { instruction } : {}) },
    ).then((r) => r.data),

  /**
   * Send a follow-up and read the streamed reply. onEvent gets:
   *  {type:'user', message} {type:'verdict', verdict} {type:'delta', text}
   *  {type:'agent', agent} {type:'done', message} {type:'error', error}
   */
  async send(id: string, message: string, onEvent: (ev: any) => void): Promise<void> {
    const res = await fetch(`${API_URL}/api/assistant/sessions/${id}/messages`, {
      method: 'POST', headers: authHeaders(), body: JSON.stringify({ message }),
    });
    if (!res.ok || !res.body) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `Request failed (${res.status})`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        const raw = buffer.slice(0, idx).replace(/^data: /, '');
        buffer = buffer.slice(idx + 2);
        try { onEvent(JSON.parse(raw)); } catch { /* ignore keep-alives */ }
      }
    }
  },
};

export interface Goal { id: string; competencyArea: string; goal: string; targetDate: string | null; status: string; createdAt: string }
export interface Certificate { id: string; code: string; title: string; hours: number; periodStart: string; periodEnd: string; issuedAt: string; revoked: boolean }
export interface PdSummary {
  period: { start: string; end: string; label: string };
  cpd: { hours: number; targetHours: number; bySourceHours: Record<string, number>;
    entries: { id: string; source: string; minutes: number; date: string; description: string }[] };
  goals: Goal[];
  certificates: Certificate[];
  competencyAreas: string[];
}

export const pdApi = {
  summary: () => call<{ data: PdSummary }>('/api/pd/summary').then((r) => r.data),
  plan: () => call<{ data: { steps: { kind: string; title: string; detail: string; moduleId?: string; sessionId?: string }[]; reflectionPrompts: string[] } }>('/api/pd/plan').then((r) => r.data),
  addGoal: (g: { competencyArea: string; goal: string; targetDate?: string | null }) =>
    call<{ data: { goal: Goal } }>('/api/pd/goals', { method: 'POST', body: JSON.stringify(g) }).then((r) => r.data.goal),
  updateGoal: (id: string, g: Partial<Goal>) =>
    call<{ data: { goal: Goal } }>(`/api/pd/goals/${id}`, { method: 'PATCH', body: JSON.stringify(g) }).then((r) => r.data.goal),
  deleteGoal: (id: string) => call(`/api/pd/goals/${id}`, { method: 'DELETE' }),
  issueCertificate: () =>
    call<{ data: { certificate: Certificate } }>('/api/pd/certificates', { method: 'POST' }).then((r) => r.data.certificate),
  async downloadCertificate(id: string, code: string) {
    const res = await fetch(`${API_URL}/api/pd/certificates/${id}/pdf`, { headers: authHeaders() });
    if (!res.ok) throw new Error('Could not download the certificate');
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url; a.download = `certificate-${code}.pdf`; a.click();
    URL.revokeObjectURL(url);
  },
};
