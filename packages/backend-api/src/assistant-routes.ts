/**
 * Guru Sikshan Assistant  (/api/assistant/*, teacher only)
 *
 *   POST /sessions                    start from a question: issue + session,
 *                                     first answer, pinned chunks, source bar
 *   GET  /sessions                    the teacher's own sessions
 *   GET  /sessions/:id                one session with its messages
 *   POST /sessions/:id/messages       follow-up, streamed (Server-Sent Events);
 *                                     answered only from the pinned chunks
 *   POST /sessions/:id/agents/:name   lesson_plan | worksheet | translator | escalation
 *   POST /sessions/:id/end            close (read-only), helpful, resolved, note
 *
 * The AI service is stateless; everything the teacher sees is stored here.
 */
import { Router, Request, Response } from 'express';
import { supabase } from './supabaseClient.js';
import { config } from './config.js';
import { requireAuth, requireTeacher, getUser } from './auth.js';
import { assistantLimiter, validateBody, schemas } from './security.js';
import { notifyEscalation } from './notify.js';
import { recordSessionCpd } from './cpd.js';

const router = Router();
router.use(requireAuth(), requireTeacher());

const AGENTS = ['lesson_plan', 'worksheet', 'translator', 'escalation'] as const;
type AgentName = (typeof AGENTS)[number];

// ── helpers ──────────────────────────────────────────────────────────────────

async function aiFetch(req: Request, path: string, body: unknown): Promise<globalThis.Response> {
  return fetch(`${config.aiServiceUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: req.headers.authorization || '' },
    body: JSON.stringify(body),
  });
}

/** The session if it belongs to the signed-in teacher, else null. */
async function ownSession(req: Request, id: string) {
  const teacherId = getUser(req)!.user_id;
  const { data } = await supabase.from('assistant_sessions').select('*')
    .eq('id', id).eq('teacher_id', teacherId).maybeSingle();
  return data;
}

async function sessionMessages(sessionId: string) {
  const { data } = await supabase.from('assistant_messages')
    .select('id, role, content, verdict, cited, agent, card, latency_ms, created_at')
    .eq('session_id', sessionId).order('created_at', { ascending: true });
  return data || [];
}

/** Add the time since the last activity, capped, to the session's active time. */
function activeDelta(session: any): number {
  const gap = (Date.now() - new Date(session.last_activity_at).getTime()) / 1000;
  return Math.max(0, Math.min(gap, config.cpdSessionGapCapMinutes * 60));
}

async function touch(session: any) {
  const seconds = Math.round((session.active_seconds || 0) + activeDelta(session));
  await supabase.from('assistant_sessions')
    .update({ active_seconds: seconds, last_activity_at: new Date().toISOString() }).eq('id', session.id);
  session.active_seconds = seconds;
  session.last_activity_at = new Date().toISOString();
}

function toSession(s: any, messages?: any[]) {
  return {
    id: s.id,
    question: s.question,
    status: s.status,
    verdict: s.verdict,
    issueId: s.issue_id,
    parentSessionId: s.parent_session_id,
    source: s.source || {},
    confidence: s.confidence,
    pinnedChunks: (s.pinned_chunks || []).map((c: any) => ({
      n: c.n, document: c.document, moduleId: c.module_id, heading: c.heading,
      pageStart: c.page_start, pageEnd: c.page_end, bookPageStart: c.book_page_start, bookPageEnd: c.book_page_end,
      content: c.content, relevance: c.relevance,
    })),
    helpful: s.helpful,
    resolved: s.resolved,
    note: s.note,
    reflection: s.reflection,
    activeSeconds: s.active_seconds,
    startedAt: s.started_at,
    endedAt: s.ended_at,
    ...(messages ? { messages } : {}),
  };
}

function history(messages: any[]) {
  return messages.map((m) => ({ role: m.role, content: m.content, agent: m.agent || null, card: m.card || null }));
}

// ── start ────────────────────────────────────────────────────────────────────

router.post('/sessions', assistantLimiter, validateBody(schemas.startSession), async (req: Request, res: Response) => {
  const teacherId = getUser(req)!.user_id;
  const { question, category, parentSessionId } = req.body;
  try {
    const { data: teacher } = await supabase.from('teachers').select('id, cluster').eq('id', teacherId).maybeSingle();
    if (!teacher) return res.status(404).json({ success: false, error: 'Teacher not found' });

    // Every question is also an issue, so the admin Issues page keeps working
    const { data: issue, error: issueError } = await supabase.from('issues').insert({
      teacher_id: teacherId, cluster: teacher.cluster, category: category || 'academic',
      description: question, status: 'pending',
    }).select('id').single();
    if (issueError) throw issueError;

    let parent: string | null = null;
    if (parentSessionId) {
      const p = await ownSession(req, parentSessionId);
      parent = p ? p.id : null;
    }

    const { data: session, error: sessionError } = await supabase.from('assistant_sessions').insert({
      teacher_id: teacherId, issue_id: issue.id, question, parent_session_id: parent,
    }).select('*').single();
    if (sessionError) throw sessionError;

    await supabase.from('assistant_messages').insert({ session_id: session.id, role: 'user', content: question });

    // First answer from the whole library
    let ai: any = null;
    try {
      const aiRes = await aiFetch(req, '/api/assistant/answer', {
        question, session_id: session.id, issue_id: issue.id, teacher_id: teacherId,
      });
      ai = await aiRes.json();
      if (!aiRes.ok) throw new Error(ai?.error || `AI service returned ${aiRes.status}`);
    } catch (err: any) {
      ai = { status: 'error', answer: 'The assistant is not reachable right now. Please try again in a minute.',
        pinned_chunks: [], source: {}, cited: [], signals: { error: String(err?.message || err) } };
    }

    const verdict = ai.status === 'answered' ? 'answered' : ai.status === 'error' ? 'error' : 'insufficient_context';
    const pinned = ai.pinned_chunks || [];
    const { data: updated } = await supabase.from('assistant_sessions').update({
      verdict, pinned_chunks: pinned, source: ai.source || {}, confidence: ai.confidence ?? null,
      signals: ai.signals || {}, last_activity_at: new Date().toISOString(),
    }).eq('id', session.id).select('*').single();

    await supabase.from('assistant_messages').insert({
      session_id: session.id, role: 'assistant', content: ai.answer, verdict, cited: ai.cited || [],
      agent: 'coach', prompt: ai.prompt || null, model: ai.model || null, latency_ms: ai.latency_ms ?? null,
    });

    // Same answer on the issue, for the admin Issues page
    if (verdict !== 'error') {
      await supabase.from('issue_ai_answers').upsert({
        issue_id: issue.id, question, answer: ai.answer, status: verdict, confidence: ai.confidence ?? 0,
        sources: pinned, signals: { ...(ai.signals || {}), cited_sources: ai.cited || [], session_id: session.id },
        model: ai.model || null,
      }, { onConflict: 'issue_id' });
      await supabase.from('issues').update({ status: 'reviewed' }).eq('id', issue.id);
    }

    res.status(201).json({ success: true, data: { session: toSession(updated || session, await sessionMessages(session.id)) } });
  } catch (error: any) {
    console.error('[Assistant] Start session error:', error);
    res.status(500).json({ success: false, error: error.message || 'Could not start the session' });
  }
});

// ── read ─────────────────────────────────────────────────────────────────────

router.get('/sessions', async (req: Request, res: Response) => {
  const limit = Math.min(Number(req.query.limit) || 30, 100);
  const { data, error } = await supabase.from('assistant_sessions')
    .select('id, question, status, verdict, source, helpful, resolved, started_at, ended_at, issue_id, active_seconds')
    .eq('teacher_id', getUser(req)!.user_id).order('started_at', { ascending: false }).limit(limit);
  if (error) return res.status(500).json({ success: false, error: error.message });
  res.json({ success: true, data: { sessions: (data || []).map((s) => toSession(s)) } });
});

router.get('/sessions/:id', async (req: Request, res: Response) => {
  const session = await ownSession(req, String(req.params.id));
  if (!session) return res.status(404).json({ success: false, error: 'Session not found' });
  res.json({ success: true, data: { session: toSession(session, await sessionMessages(session.id)) } });
});

// ── follow-ups (streamed) ────────────────────────────────────────────────────

function sse(res: Response, event: Record<string, unknown>) {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

async function runAgent(req: Request, session: any, agent: AgentName, instruction: string, routedBy: 'button' | 'router') {
  const messages = await sessionMessages(session.id);
  const aiRes = await aiFetch(req, '/api/assistant/agent', {
    agent, instruction, pinned_chunks: session.pinned_chunks || [], history: history(messages),
  });
  const out: any = await aiRes.json().catch(() => ({}));
  if (!aiRes.ok) throw new Error(out?.error || `AI service returned ${aiRes.status}`);

  const verdict = out.status === 'ok' ? 'answered' : out.status === 'declined' ? 'out_of_context' : 'error';
  let ticketId: string | null = null;
  if (agent === 'escalation' && out.status === 'ok') {
    const due = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString();
    const { data: ticket } = await supabase.from('mentor_tickets').insert({
      session_id: session.id, teacher_id: session.teacher_id, reason: out.card?.summary || instruction || session.question,
      transcript: messages.map((m: any) => ({ role: m.role, content: m.content, at: m.created_at })), due_at: due,
    }).select('id').single();
    ticketId = ticket?.id || null;
    notifyEscalation(session, out.card?.summary || session.question).catch(() => {});
  }
  const card = out.card ? { ...out.card, ...(ticketId ? { ticketId } : {}) } : null;

  await supabase.from('agent_runs').insert({
    session_id: session.id, agent, routed_by: routedBy, input: instruction || null,
    output: { text: out.text, card }, chunks_used: out.cited || [],
    status: out.status === 'ok' ? 'ok' : out.status === 'declined' ? 'declined' : 'error', latency_ms: out.latency_ms ?? null,
  });
  const { data: msg } = await supabase.from('assistant_messages').insert({
    session_id: session.id, role: 'assistant', content: out.text, verdict, cited: out.cited || [], agent, card,
    prompt: out.prompt || null, model: out.model || null, latency_ms: out.latency_ms ?? null,
  }).select('id, role, content, verdict, cited, agent, card, latency_ms, created_at').single();
  return { message: msg, status: out.status };
}

router.post('/sessions/:id/messages', assistantLimiter, validateBody(schemas.message), async (req: Request, res: Response) => {
  const session = await ownSession(req, String(req.params.id));
  if (!session) return res.status(404).json({ success: false, error: 'Session not found' });
  if (session.status === 'closed') return res.status(409).json({ success: false, error: 'This chat has ended and is read-only.' });

  const message: string = req.body.message;
  const earlier = await sessionMessages(session.id);
  if (earlier.length >= 60) {
    return res.status(409).json({ success: false, error: 'This chat is very long. Please end it and start a new question.' });
  }
  await touch(session);
  const { data: userMsg } = await supabase.from('assistant_messages')
    .insert({ session_id: session.id, role: 'user', content: message })
    .select('id, role, content, verdict, cited, agent, card, latency_ms, created_at').single();

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  sse(res, { type: 'user', message: userMsg });

  try {
    // A request like "make a worksheet" goes to that specialist
    const routeRes = await aiFetch(req, '/api/assistant/route', { message });
    const routed = ((await routeRes.json().catch(() => ({}))) as any).agent || 'coach';
    if (routed !== 'coach' && (AGENTS as readonly string[]).includes(routed)) {
      sse(res, { type: 'agent', agent: routed });
      const { message: msg } = await runAgent(req, session, routed as AgentName, message, 'router');
      sse(res, { type: 'done', message: msg });
      return res.end();
    }

    const aiRes = await aiFetch(req, '/api/assistant/chat', {
      pinned_chunks: session.pinned_chunks || [], history: history(earlier), message, session_id: session.id, stream: true,
    });
    if (!aiRes.ok || !aiRes.body) throw new Error(`AI service returned ${aiRes.status}`);

    const reader = aiRes.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let done: any = null;
    for (;;) {
      const { value, done: finished } = await reader.read();
      if (finished) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        const raw = buffer.slice(0, idx).replace(/^data: /, '');
        buffer = buffer.slice(idx + 2);
        let ev: any;
        try { ev = JSON.parse(raw); } catch { continue; }
        if (ev.type === 'done') done = ev;
        else sse(res, ev);   // verdict + text deltas go straight to the browser
      }
    }
    if (!done) throw new Error('The answer stream ended early');

    const { data: msg } = await supabase.from('assistant_messages').insert({
      session_id: session.id, role: 'assistant', content: done.answer, verdict: done.verdict, cited: done.cited || [],
      agent: 'coach', prompt: done.prompt || null, model: done.model || null, latency_ms: done.latency_ms ?? null,
    }).select('id, role, content, verdict, cited, agent, card, latency_ms, created_at').single();

    await supabase.from('rag_interactions').insert({
      source: 'followup', session_id: session.id, issue_id: session.issue_id, teacher_id: session.teacher_id,
      question: message, chunks: session.pinned_chunks || [], answer: done.answer, verdict: done.verdict,
      prompt: done.prompt || null, model: done.model || null, latency_ms: done.latency_ms ?? null,
    });
    sse(res, { type: 'done', message: msg });
    res.end();
  } catch (error: any) {
    console.error('[Assistant] Follow-up error:', error);
    sse(res, { type: 'error', error: 'The assistant could not answer right now. Please try again.' });
    res.end();
  }
});

// ── specialists ──────────────────────────────────────────────────────────────

router.post('/sessions/:id/agents/:name', assistantLimiter, validateBody(schemas.agent), async (req: Request, res: Response) => {
  const name = String(req.params.name) as AgentName;
  if (!(AGENTS as readonly string[]).includes(name)) {
    return res.status(400).json({ success: false, error: `Unknown specialist. Use one of: ${AGENTS.join(', ')}` });
  }
  const session = await ownSession(req, String(req.params.id));
  if (!session) return res.status(404).json({ success: false, error: 'Session not found' });
  if (session.status === 'closed' && name !== 'escalation') {
    return res.status(409).json({ success: false, error: 'This chat has ended and is read-only.' });
  }
  try {
    await touch(session);
    const labels: Record<AgentName, string> = {
      lesson_plan: 'Make a lesson plan', worksheet: 'Make a worksheet', translator: 'Translate into Hindi', escalation: 'Ask a mentor',
    };
    const instruction = req.body.instruction || '';
    const { data: userMsg } = await supabase.from('assistant_messages').insert({
      session_id: session.id, role: 'user', content: instruction ? `${labels[name]}: ${instruction}` : labels[name], agent: name,
    }).select('id, role, content, verdict, cited, agent, card, latency_ms, created_at').single();
    const { message, status } = await runAgent(req, session, name, instruction, 'button');
    res.json({ success: true, data: { userMessage: userMsg, message, status } });
  } catch (error: any) {
    console.error('[Assistant] Agent error:', error);
    res.status(502).json({ success: false, error: 'The specialist could not run right now. Please try again.' });
  }
});

// ── end ──────────────────────────────────────────────────────────────────────

router.post('/sessions/:id/end', validateBody(schemas.endSession), async (req: Request, res: Response) => {
  const session = await ownSession(req, String(req.params.id));
  if (!session) return res.status(404).json({ success: false, error: 'Session not found' });
  const { helpful, resolved, note, reflection } = req.body;
  try {
    const update: Record<string, unknown> = {};
    if (session.status === 'open') {
      update.status = 'closed';
      update.ended_at = new Date().toISOString();
      update.active_seconds = Math.round((session.active_seconds || 0) + activeDelta(session));
    }
    if (typeof helpful === 'boolean') update.helpful = helpful;
    if (typeof resolved === 'boolean') update.resolved = resolved;
    if (note !== undefined) update.note = note || null;
    if (reflection !== undefined) update.reflection = reflection || null;

    const { data: updated, error } = await supabase.from('assistant_sessions').update(update)
      .eq('id', session.id).select('*').single();
    if (error) throw error;

    if (resolved === true && session.issue_id) {
      await supabase.from('issues').update({
        status: 'resolved', ...(note ? { admin_remarks: `Teacher's note: ${note}` } : {}),
        updated_at: new Date().toISOString(),
      }).eq('id', session.issue_id);
    }
    await recordSessionCpd(updated);

    res.json({ success: true, data: { session: toSession(updated, await sessionMessages(session.id)) } });
  } catch (error: any) {
    console.error('[Assistant] End session error:', error);
    res.status(500).json({ success: false, error: error.message || 'Could not end the session' });
  }
});

export default router;
