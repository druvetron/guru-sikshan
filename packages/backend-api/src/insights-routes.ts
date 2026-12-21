/**
 * Admin review, insights and evaluation  (/api/dashboard/*, admin only)
 *
 *   GET   /sessions                   session log (filters, paging)
 *   GET   /sessions/export.csv        same, as CSV
 *   GET   /sessions/:id               question, pinned chunks, transcript with prompts,
 *                                     verdicts, agent runs, helpful / resolved
 *   GET   /insights/unanswered        questions the library could not answer, by topic
 *   GET   /insights/usage             usage by cluster / week / subject, books cited,
 *                                     helpfulness and resolution rates
 *   POST  /retrieve                   retrieval test box (top chunks, optional answer)
 *   GET|POST|PUT|DELETE /eval/questions   golden questions
 *   POST  /eval/run    GET /eval/runs    GET /eval/runs/:id
 *   GET   /mentor-tickets   PATCH /mentor-tickets/:id
 *   GET   /reports/clusters  (?format=csv)
 *   GET   /certificates      PATCH /certificates/:id  (revoke)
 */
import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { supabase } from './supabaseClient.js';
import { config } from './config.js';
import { requireAdminOrHigher, getUser } from './auth.js';
import { validateBody } from './security.js';

const router = Router();
router.use(requireAdminOrHigher());

const STOP = new Set(('a about after all also am an and any are as at be been but by can could did do does doing for from ' +
  'get got has have how i if in into is it its just me more most my no not of on or our should so some students student ' +
  'class teacher teachers that the their them then there they this to was we what when where which who why will with ' +
  'would you your very many much what\'s dont don\'t cant can\'t help please tell need want give make').split(' '));

function words(text: string): string[] {
  return [...new Set((text.toLowerCase().match(/[a-z]{4,}/g) || []).filter((w) => !STOP.has(w)))];
}

/** Group questions by their most shared meaningful word (simple, transparent topic grouping). */
function groupByTopic<T extends { question: string }>(items: T[]) {
  const freq = new Map<string, number>();
  for (const it of items) for (const w of words(it.question)) freq.set(w, (freq.get(w) || 0) + 1);
  const groups = new Map<string, T[]>();
  for (const it of items) {
    const ws = words(it.question);
    const best = ws.sort((a, b) => (freq.get(b)! - freq.get(a)!) || a.localeCompare(b))[0] || 'other';
    const key = (freq.get(best) || 0) > 1 ? best : 'other';
    groups.set(key, [...(groups.get(key) || []), it]);
  }
  return [...groups.entries()]
    .map(([topic, list]) => ({ topic, count: list.length, items: list }))
    .sort((a, b) => (a.topic === 'other' ? 1 : 0) - (b.topic === 'other' ? 1 : 0) || b.count - a.count);
}

function since(days: unknown): string {
  const d = Math.min(Math.max(Number(days) || 30, 1), 3650);
  return new Date(Date.now() - d * 24 * 3600 * 1000).toISOString();
}

export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  // Text that starts like a formula (=, +, -, @) would run in Excel; a leading ' keeps it text.
  // Numbers such as -3 are left alone.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows: Record<string, unknown>[], columns: string[]): string {
  return [columns.join(','), ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(','))].join('\n');
}

async function aiPost(req: Request, path: string, body: unknown) {
  const r = await fetch(`${config.aiServiceUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: req.headers.authorization || '' },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

// ── Sessions ─────────────────────────────────────────────────────────────────

function sessionQuery(req: Request, columns: string) {
  let q = supabase.from('assistant_sessions').select(columns, { count: 'exact' }).order('started_at', { ascending: false });
  const { status, verdict, helpful, resolved, teacherId, from, to, q: text } = req.query as Record<string, string>;
  if (status) q = q.eq('status', status);
  if (verdict) q = q.eq('verdict', verdict);
  if (helpful === 'true' || helpful === 'false') q = q.eq('helpful', helpful === 'true');
  if (helpful === 'unknown') q = q.is('helpful', null);
  if (resolved === 'true' || resolved === 'false') q = q.eq('resolved', resolved === 'true');
  if (teacherId) q = q.eq('teacher_id', teacherId);
  if (from) q = q.gte('started_at', from);
  if (to) q = q.lte('started_at', to);
  if (text) q = q.ilike('question', `%${text.replace(/[%_]/g, ' ')}%`);
  return q;
}

const SESSION_COLUMNS = 'id, question, status, verdict, confidence, source, helpful, resolved, note, active_seconds, ' +
  'started_at, ended_at, issue_id, teacher_id, teachers(name, email, cluster), assistant_messages(count)';

function toAdminSession(s: any) {
  return {
    id: s.id, question: s.question, status: s.status, verdict: s.verdict, confidence: s.confidence,
    source: s.source || {}, helpful: s.helpful, resolved: s.resolved, note: s.note, activeSeconds: s.active_seconds,
    startedAt: s.started_at, endedAt: s.ended_at, issueId: s.issue_id, teacherId: s.teacher_id,
    teacherName: s.teachers?.name, teacherEmail: s.teachers?.email, cluster: s.teachers?.cluster,
    messageCount: s.assistant_messages?.[0]?.count ?? undefined,
  };
}

router.get('/sessions', async (req: Request, res: Response) => {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const { data, error, count } = await sessionQuery(req, SESSION_COLUMNS).range(offset, offset + limit - 1);
  if (error) return res.status(500).json({ success: false, error: error.message });
  res.json({ success: true, data: { sessions: (data || []).map(toAdminSession), total: count ?? 0, limit, offset } });
});

router.get('/sessions/export.csv', async (req: Request, res: Response) => {
  const { data, error } = await sessionQuery(req, SESSION_COLUMNS).limit(5000);
  if (error) return res.status(500).json({ success: false, error: error.message });
  const rows = (data || []).map((s: any) => {
    const a = toAdminSession(s);
    return { ...a, document: a.source?.document, pages: a.source?.pages, heading: a.source?.heading,
      activeMinutes: Math.round((a.activeSeconds || 0) / 60) };
  });
  const csv = toCsv(rows, ['id', 'startedAt', 'endedAt', 'teacherName', 'cluster', 'question', 'verdict', 'confidence',
    'document', 'pages', 'heading', 'messageCount', 'helpful', 'resolved', 'note', 'activeMinutes', 'status']);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="assistant-sessions-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send('\uFEFF' + csv);
});

router.get('/sessions/:id', async (req: Request, res: Response) => {
  const { data: s, error } = await supabase.from('assistant_sessions')
    .select('*, teachers(name, email, cluster, school)').eq('id', req.params.id).maybeSingle();
  if (error) return res.status(500).json({ success: false, error: error.message });
  if (!s) return res.status(404).json({ success: false, error: 'Session not found' });
  const [{ data: messages }, { data: runs }, { data: tickets }] = await Promise.all([
    supabase.from('assistant_messages').select('*').eq('session_id', s.id).order('created_at'),
    supabase.from('agent_runs').select('*').eq('session_id', s.id).order('created_at'),
    supabase.from('mentor_tickets').select('id, status, created_at').eq('session_id', s.id),
  ]);
  res.json({
    success: true,
    data: {
      session: { ...toAdminSession(s), school: s.teachers?.school, pinnedChunks: s.pinned_chunks || [],
        signals: s.signals || {}, reflection: s.reflection, parentSessionId: s.parent_session_id },
      messages: (messages || []).map((m: any) => ({
        id: m.id, role: m.role, content: m.content, verdict: m.verdict, cited: m.cited, agent: m.agent, card: m.card,
        prompt: m.prompt, model: m.model, latencyMs: m.latency_ms, createdAt: m.created_at,
      })),
      agentRuns: runs || [],
      tickets: tickets || [],
    },
  });
});

// ── Insights ─────────────────────────────────────────────────────────────────

router.get('/insights/unanswered', async (req: Request, res: Response) => {
  const from = since(req.query.days);
  const [{ data: firsts }, { data: followups }] = await Promise.all([
    supabase.from('assistant_sessions').select('id, question, started_at, teachers(name, cluster)')
      .eq('verdict', 'insufficient_context').gte('started_at', from).limit(1000),
    supabase.from('assistant_messages').select('id, content, created_at, session_id, verdict, role')
      .eq('verdict', 'out_of_context').gte('created_at', from).limit(1000),
  ]);
  // the out-of-context reply belongs to the teacher message just before it
  const followupQs: any[] = [];
  for (const m of followups || []) {
    const { data: prev } = await supabase.from('assistant_messages').select('content, created_at')
      .eq('session_id', m.session_id).eq('role', 'user').lt('created_at', m.created_at)
      .order('created_at', { ascending: false }).limit(1);
    if (prev?.[0]) followupQs.push({ question: prev[0].content, at: prev[0].created_at, kind: 'follow-up', sessionId: m.session_id });
  }
  const items = [
    ...(firsts || []).map((s: any) => ({ question: s.question, at: s.started_at, kind: 'new question', sessionId: s.id,
      teacher: s.teachers?.name, cluster: s.teachers?.cluster })),
    ...followupQs,
  ];
  res.json({ success: true, data: { total: items.length, groups: groupByTopic(items), since: from } });
});

function weekStart(iso: string): string {
  const d = new Date(iso);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}

router.get('/insights/usage', async (req: Request, res: Response) => {
  const from = since(req.query.days ?? 90);
  const { data: sessions, error } = await supabase.from('assistant_sessions')
    .select('id, verdict, helpful, resolved, started_at, source, active_seconds, teacher_id, teachers(cluster)')
    .gte('started_at', from).limit(10000);
  if (error) return res.status(500).json({ success: false, error: error.message });
  const { data: runs } = await supabase.from('agent_runs').select('agent, status').gte('created_at', from).limit(10000);
  const { data: llm } = await supabase.from('llm_usage').select('day, calls, embed_calls')
    .gte('day', from.slice(0, 10)).order('day', { ascending: true });
  const moduleIds = [...new Set((sessions || []).map((s: any) => s.source?.module_id).filter(Boolean))];
  const { data: modules } = moduleIds.length
    ? await supabase.from('training_modules').select('id, title, subject_areas').in('id', moduleIds)
    : { data: [] as any[] };
  const moduleMap = new Map((modules || []).map((m: any) => [m.id, m]));

  const byCluster: Record<string, any> = {};
  const byWeek: Record<string, number> = {};
  const bySubject: Record<string, number> = {};
  const books: Record<string, { title: string; sessions: number }> = {};
  let rated = 0, helpful = 0, resolved = 0, answered = 0;
  for (const s of sessions || []) {
    const cluster = (s as any).teachers?.cluster || 'Unknown';
    byCluster[cluster] ??= { cluster, sessions: 0, teachers: new Set<string>(), resolved: 0 };
    byCluster[cluster].sessions += 1;
    byCluster[cluster].teachers.add(s.teacher_id);
    if (s.resolved) byCluster[cluster].resolved += 1;
    byWeek[weekStart(s.started_at)] = (byWeek[weekStart(s.started_at)] || 0) + 1;
    const m = moduleMap.get(s.source?.module_id);
    if (m) {
      books[m.id] ??= { title: m.title, sessions: 0 };
      books[m.id].sessions += 1;
      for (const subj of m.subject_areas?.length ? m.subject_areas : ['Unspecified']) bySubject[subj] = (bySubject[subj] || 0) + 1;
    }
    if (s.verdict === 'answered') answered += 1;
    if (s.helpful !== null && s.helpful !== undefined) { rated += 1; if (s.helpful) helpful += 1; }
    if (s.resolved) resolved += 1;
  }
  const closed = (sessions || []).length;
  const agents: Record<string, { runs: number; declined: number }> = {};
  for (const r of runs || []) {
    agents[r.agent] ??= { runs: 0, declined: 0 };
    agents[r.agent].runs += 1;
    if (r.status === 'declined') agents[r.agent].declined += 1;
  }
  const rate = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 1000 : null);
  res.json({
    success: true,
    data: {
      since: from,
      totals: {
        sessions: closed, answeredRate: rate(answered, closed), helpfulRate: rate(helpful, rated),
        ratedSessions: rated, resolutionRate: rate(resolved, closed),
        activeTeachers: new Set((sessions || []).map((s: any) => s.teacher_id)).size,
        activeHours: Math.round(((sessions || []).reduce((t: number, s: any) => t + (s.active_seconds || 0), 0) / 3600) * 10) / 10,
      },
      byCluster: Object.values(byCluster).map((c: any) => ({ cluster: c.cluster, sessions: c.sessions,
        teachers: c.teachers.size, resolutionRate: rate(c.resolved, c.sessions) })).sort((a, b) => b.sessions - a.sessions),
      byWeek: Object.entries(byWeek).sort().map(([week, sessions]) => ({ week, sessions })),
      bySubject: Object.entries(bySubject).map(([subject, sessions]) => ({ subject, sessions })).sort((a, b) => b.sessions - a.sessions),
      booksCited: Object.entries(books).map(([id, b]) => ({ moduleId: id, ...b })).sort((a, b) => b.sessions - a.sessions),
      agents: Object.entries(agents).map(([agent, v]) => ({ agent, ...v })),
      gemini: {
        days: llm || [],
        today: (llm || []).find((d: any) => d.day === new Date().toISOString().slice(0, 10)) || { calls: 0, embed_calls: 0 },
        dailyLimit: Number(process.env.GEMINI_DAILY_LIMIT) || null,
        dailyEmbedLimit: Number(process.env.GEMINI_DAILY_EMBED_LIMIT) || null,
      },
    },
  });
});

// ── Retrieval test ───────────────────────────────────────────────────────────

router.post('/retrieve', async (req: Request, res: Response) => {
  const question = String(req.body?.question || '').trim();
  if (!question) return res.status(400).json({ success: false, error: 'question is required' });
  try {
    const r = await aiPost(req, '/api/retrieve', { question, k: req.body?.k || 3, answer: !!req.body?.answer });
    res.status(r.status).json(r.body);
  } catch {
    res.status(502).json({ success: false, error: 'AI service unreachable' });
  }
});

// ── Evaluation ───────────────────────────────────────────────────────────────

const goldenSchema = z.object({
  question: z.string().trim().min(3).max(1000),
  kind: z.enum(['in_scope', 'out_of_scope']).default('in_scope'),
  expectedModuleId: z.string().uuid().nullable().optional(),
  expectedPageStart: z.number().int().positive().nullable().optional(),
  expectedPageEnd: z.number().int().positive().nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  active: z.boolean().optional(),
});

function toGolden(g: any) {
  return { id: g.id, question: g.question, kind: g.kind, expectedModuleId: g.expected_module_id,
    expectedPageStart: g.expected_page_start, expectedPageEnd: g.expected_page_end, notes: g.notes,
    active: g.active, createdAt: g.created_at, moduleTitle: g.training_modules?.title };
}

function goldenRow(b: any) {
  const row: Record<string, unknown> = {};
  if (b.question !== undefined) row.question = b.question;
  if (b.kind !== undefined) row.kind = b.kind;
  if (b.expectedModuleId !== undefined) row.expected_module_id = b.expectedModuleId;
  if (b.expectedPageStart !== undefined) row.expected_page_start = b.expectedPageStart;
  if (b.expectedPageEnd !== undefined) row.expected_page_end = b.expectedPageEnd;
  if (b.notes !== undefined) row.notes = b.notes;
  if (b.active !== undefined) row.active = b.active;
  return row;
}

router.get('/eval/questions', async (_req: Request, res: Response) => {
  const { data, error } = await supabase.from('golden_questions').select('*, training_modules(title)').order('created_at');
  if (error) return res.status(500).json({ success: false, error: error.message });
  res.json({ success: true, data: { questions: (data || []).map(toGolden) } });
});

router.post('/eval/questions', validateBody(goldenSchema), async (req: Request, res: Response) => {
  const { data, error } = await supabase.from('golden_questions').insert(goldenRow(req.body)).select('*').single();
  if (error) return res.status(500).json({ success: false, error: error.message });
  res.status(201).json({ success: true, data: { question: toGolden(data) } });
});

router.put('/eval/questions/:id', validateBody(goldenSchema.partial()), async (req: Request, res: Response) => {
  const { data, error } = await supabase.from('golden_questions').update(goldenRow(req.body)).eq('id', req.params.id).select('*').maybeSingle();
  if (error) return res.status(500).json({ success: false, error: error.message });
  if (!data) return res.status(404).json({ success: false, error: 'Question not found' });
  res.json({ success: true, data: { question: toGolden(data) } });
});

router.delete('/eval/questions/:id', async (req: Request, res: Response) => {
  await supabase.from('golden_questions').delete().eq('id', req.params.id);
  res.json({ success: true });
});

router.post('/eval/run', async (req: Request, res: Response) => {
  try {
    const r = await aiPost(req, '/api/eval/run', { with_answers: !!req.body?.withAnswers });
    res.status(r.status).json(r.body);
  } catch {
    res.status(502).json({ success: false, error: 'AI service unreachable' });
  }
});

router.get('/eval/runs', async (_req: Request, res: Response) => {
  const { data, error } = await supabase.from('eval_runs')
    .select('id, status, with_answers, metrics, error, created_at, finished_at').order('created_at', { ascending: false }).limit(50);
  if (error) return res.status(500).json({ success: false, error: error.message });
  res.json({ success: true, data: { runs: data || [] } });
});

router.get('/eval/runs/:id', async (req: Request, res: Response) => {
  const { data, error } = await supabase.from('eval_runs').select('*').eq('id', req.params.id).maybeSingle();
  if (error) return res.status(500).json({ success: false, error: error.message });
  if (!data) return res.status(404).json({ success: false, error: 'Run not found' });
  res.json({ success: true, data: { run: data } });
});

// ── Mentor queue ─────────────────────────────────────────────────────────────

router.get('/mentor-tickets', async (req: Request, res: Response) => {
  let q = supabase.from('mentor_tickets').select('*, teachers(name, email, cluster), admins(name)')
    .order('created_at', { ascending: false }).limit(200);
  const status = String(req.query.status || '');
  if (status === 'active') q = q.neq('status', 'resolved');
  else if (status) q = q.eq('status', status);
  const { data, error } = await q;
  if (error) return res.status(500).json({ success: false, error: error.message });
  res.json({
    success: true,
    data: {
      tickets: (data || []).map((t: any) => ({
        id: t.id, sessionId: t.session_id, teacherId: t.teacher_id, teacherName: t.teachers?.name,
        teacherEmail: t.teachers?.email, cluster: t.teachers?.cluster, reason: t.reason, transcript: t.transcript,
        status: t.status, assigneeAdminId: t.assignee_admin_id, assigneeName: t.admins?.name, adminNote: t.admin_note,
        dueAt: t.due_at, createdAt: t.created_at, resolvedAt: t.resolved_at,
        overdue: t.status !== 'resolved' && t.due_at && new Date(t.due_at) < new Date(),
      })),
    },
  });
});

router.patch('/mentor-tickets/:id', validateBody(z.object({
  status: z.enum(['open', 'in_progress', 'resolved']).optional(),
  assigneeAdminId: z.string().uuid().nullable().optional(),
  adminNote: z.string().max(4000).nullable().optional(),
  assignToMe: z.boolean().optional(),
})), async (req: Request, res: Response) => {
  const b = req.body;
  const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (b.status) {
    update.status = b.status;
    update.resolved_at = b.status === 'resolved' ? new Date().toISOString() : null;
  }
  if (b.assignToMe) update.assignee_admin_id = getUser(req)!.user_id;
  else if (b.assigneeAdminId !== undefined) update.assignee_admin_id = b.assigneeAdminId;
  if (b.adminNote !== undefined) update.admin_note = b.adminNote;
  const { data, error } = await supabase.from('mentor_tickets').update(update).eq('id', req.params.id).select('*').maybeSingle();
  if (error) return res.status(500).json({ success: false, error: error.message });
  if (!data) return res.status(404).json({ success: false, error: 'Ticket not found' });
  res.json({ success: true, data: { ticket: data } });
});

// ── Cluster / DIET report ────────────────────────────────────────────────────

router.get('/reports/clusters', async (req: Request, res: Response) => {
  const from = String(req.query.from || since(365).slice(0, 10));
  const to = String(req.query.to || new Date().toISOString().slice(0, 10));
  const [{ data: teachers }, { data: sessions }, { data: cpd }, { data: tickets }] = await Promise.all([
    supabase.from('teachers').select('id, cluster'),
    supabase.from('assistant_sessions').select('teacher_id, resolved, helpful, verdict')
      .gte('started_at', from).lte('started_at', `${to}T23:59:59Z`).limit(20000),
    supabase.from('cpd_log').select('teacher_id, minutes').gte('activity_date', from).lte('activity_date', to).limit(50000),
    supabase.from('mentor_tickets').select('teacher_id').gte('created_at', from).lte('created_at', `${to}T23:59:59Z`),
  ]);
  const clusterOf = new Map((teachers || []).map((t: any) => [t.id, t.cluster || 'Unknown']));
  const rows: Record<string, any> = {};
  const row = (c: string) => (rows[c] ??= { cluster: c, teachers: 0, activeTeachers: new Set<string>(), sessions: 0,
    answered: 0, resolved: 0, rated: 0, helpful: 0, cpdMinutes: 0, escalations: 0 });
  for (const t of teachers || []) row(t.cluster || 'Unknown').teachers += 1;
  for (const s of sessions || []) {
    const r = row(clusterOf.get(s.teacher_id) || 'Unknown');
    r.sessions += 1; r.activeTeachers.add(s.teacher_id);
    if (s.verdict === 'answered') r.answered += 1;
    if (s.resolved) r.resolved += 1;
    if (s.helpful !== null) { r.rated += 1; if (s.helpful) r.helpful += 1; }
  }
  for (const c of cpd || []) row(clusterOf.get(c.teacher_id) || 'Unknown').cpdMinutes += c.minutes;
  for (const t of tickets || []) row(clusterOf.get(t.teacher_id) || 'Unknown').escalations += 1;
  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : null);
  const out = Object.values(rows).map((r: any) => ({
    cluster: r.cluster, teachers: r.teachers, activeTeachers: r.activeTeachers.size, sessions: r.sessions,
    answeredPct: pct(r.answered, r.sessions), resolvedPct: pct(r.resolved, r.sessions), helpfulPct: pct(r.helpful, r.rated),
    cpdHours: Math.round((r.cpdMinutes / 60) * 10) / 10,
    avgCpdHoursPerTeacher: r.teachers ? Math.round((r.cpdMinutes / 60 / r.teachers) * 10) / 10 : 0,
    escalations: r.escalations,
  })).sort((a, b) => a.cluster.localeCompare(b.cluster));

  if (req.query.format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="cluster-report-${from}-to-${to}.csv"`);
    return res.send('\uFEFF' + toCsv(out, ['cluster', 'teachers', 'activeTeachers', 'sessions', 'answeredPct', 'resolvedPct',
      'helpfulPct', 'cpdHours', 'avgCpdHoursPerTeacher', 'escalations']));
  }
  res.json({ success: true, data: { from, to, clusters: out, cpdTargetHours: config.cpdYearlyTargetHours } });
});

// ── Certificates ─────────────────────────────────────────────────────────────

router.get('/certificates', async (_req: Request, res: Response) => {
  const { data, error } = await supabase.from('certificates').select('*, teachers(name, cluster)')
    .order('issued_at', { ascending: false }).limit(500);
  if (error) return res.status(500).json({ success: false, error: error.message });
  res.json({ success: true, data: { certificates: (data || []).map((c: any) => ({
    id: c.id, code: c.code, title: c.title, hours: Number(c.hours), periodStart: c.period_start, periodEnd: c.period_end,
    issuedAt: c.issued_at, revoked: c.revoked, teacherName: c.teachers?.name, cluster: c.teachers?.cluster,
  })) } });
});

router.patch('/certificates/:id', validateBody(z.object({ revoked: z.boolean() })), async (req: Request, res: Response) => {
  const { data, error } = await supabase.from('certificates').update({ revoked: req.body.revoked })
    .eq('id', req.params.id).select('id, revoked').maybeSingle();
  if (error) return res.status(500).json({ success: false, error: error.message });
  if (!data) return res.status(404).json({ success: false, error: 'Certificate not found' });
  res.json({ success: true, data });
});

export default router;
