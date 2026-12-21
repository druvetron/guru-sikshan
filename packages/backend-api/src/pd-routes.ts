/**
 * Professional development  (/api/pd/*, teacher only) — Phase 6
 *
 *   GET    /summary            CPD hours this academic year, goals, certificates
 *   GET    /plan               suggested next steps from the teacher's sessions and goals
 *   POST   /goals              add a goal       PATCH /goals/:id     DELETE /goals/:id
 *   POST   /certificates       issue a certificate for the hours so far this year
 *   GET    /certificates/:id/pdf
 *
 * Public:  GET /api/verify/:code  (mounted separately) checks a certificate.
 */
import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { supabase } from './supabaseClient.js';
import { requireAuth, requireTeacher, getUser } from './auth.js';
import { validateBody } from './security.js';
import { academicYear, cpdSummary, certificatePdf, newCertificateCode } from './cpd.js';

const router = Router();
router.use(requireAuth(), requireTeacher());

const COMPETENCY_AREAS = [
  'classroom_management', 'pedagogy', 'content_knowledge', 'student_engagement',
  'technology_usage', 'assessment', 'life_skills', 'inclusive_education', 'other',
];

const goalSchema = z.object({
  competencyArea: z.string().trim().min(2).max(60),
  goal: z.string().trim().min(3).max(500),
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
});
const goalPatch = goalSchema.partial().extend({ status: z.enum(['active', 'achieved', 'dropped']).optional() });

function toGoal(g: any) {
  return { id: g.id, competencyArea: g.competency_area, goal: g.goal, targetDate: g.target_date, status: g.status, createdAt: g.created_at };
}

function toCert(c: any) {
  return { id: c.id, code: c.code, title: c.title, hours: Number(c.hours), periodStart: c.period_start,
    periodEnd: c.period_end, issuedAt: c.issued_at, revoked: c.revoked };
}

router.get('/summary', async (req: Request, res: Response) => {
  const teacherId = getUser(req)!.user_id;
  const year = academicYear();
  const start = String(req.query.start || year.start);
  const end = String(req.query.end || year.end);
  const [summary, goals, certs] = await Promise.all([
    cpdSummary(teacherId, start, end),
    supabase.from('pd_goals').select('*').eq('teacher_id', teacherId).order('created_at', { ascending: false }),
    supabase.from('certificates').select('*').eq('teacher_id', teacherId).order('issued_at', { ascending: false }),
  ]);
  res.json({
    success: true,
    data: {
      period: { start, end, label: year.label },
      cpd: summary,
      goals: (goals.data || []).map(toGoal),
      certificates: (certs.data || []).map(toCert),
      competencyAreas: COMPETENCY_AREAS,
    },
  });
});

/**
 * Suggested PD plan, built from what the teacher actually asked about:
 *  - books and sections that answered their resolved problems → go deeper
 *  - problems still unresolved → revisit, or ask a mentor
 *  - goals → modules in that competency area
 */
router.get('/plan', async (req: Request, res: Response) => {
  const teacherId = getUser(req)!.user_id;
  const [{ data: sessions }, { data: goals }, { data: trainings }] = await Promise.all([
    supabase.from('assistant_sessions').select('id, question, verdict, resolved, helpful, source, status, started_at')
      .eq('teacher_id', teacherId).order('started_at', { ascending: false }).limit(50),
    supabase.from('pd_goals').select('*').eq('teacher_id', teacherId).eq('status', 'active'),
    supabase.from('personalized_training').select('module_id, status').eq('teacher_id', teacherId),
  ]);
  const completed = new Set((trainings || []).filter((t) => t.status === 'completed').map((t) => t.module_id));

  const topics = new Map<string, { document: string; moduleId: string; heading: string | null; count: number }>();
  for (const s of sessions || []) {
    const src = s.source || {};
    if (!src.module_id) continue;
    const key = `${src.module_id}|${src.heading || ''}`;
    const t = topics.get(key) || { document: src.document, moduleId: src.module_id, heading: src.heading || null, count: 0 };
    t.count += 1;
    topics.set(key, t);
  }

  const areas = [...new Set((goals || []).map((g) => g.competency_area))];
  let goalModules: any[] = [];
  if (areas.length) {
    const { data } = await supabase.from('training_modules').select('id, title, competency_area')
      .in('competency_area', areas).limit(20);
    goalModules = (data || []).filter((m) => !completed.has(m.id));
  }

  const unresolved = (sessions || []).filter((s) => s.status === 'closed' && !s.resolved).slice(0, 5);
  const unanswered = (sessions || []).filter((s) => s.verdict === 'insufficient_context').slice(0, 5);

  const steps: Array<{ kind: string; title: string; detail: string; moduleId?: string; sessionId?: string }> = [];
  for (const t of [...topics.values()].sort((a, b) => b.count - a.count).slice(0, 3)) {
    steps.push({
      kind: 'read', moduleId: t.moduleId,
      title: `Go deeper: ${t.heading || t.document}`,
      detail: `You asked ${t.count} ${t.count === 1 ? 'question' : 'questions'} answered from ${t.document}. Read the whole section and try one activity in class.`,
    });
  }
  for (const m of goalModules.slice(0, 3)) {
    steps.push({ kind: 'goal', moduleId: m.id, title: `For your goal: ${m.title}`, detail: `A module in ${m.competency_area.replace(/_/g, ' ')}.` });
  }
  for (const s of unresolved) {
    steps.push({ kind: 'revisit', sessionId: s.id, title: 'Not resolved yet', detail: s.question });
  }
  for (const s of unanswered) {
    steps.push({ kind: 'mentor', sessionId: s.id, title: 'No book covered this', detail: `${s.question} — consider asking a mentor.` });
  }
  res.json({ success: true, data: { steps, reflectionPrompts: [
    'What did you try in class after your last session, and how did students respond?',
    'Which problem keeps coming back? What would help you most with it?',
    'What will you do differently in your next lesson?',
  ] } });
});

router.post('/goals', validateBody(goalSchema), async (req: Request, res: Response) => {
  const { data, error } = await supabase.from('pd_goals').insert({
    teacher_id: getUser(req)!.user_id, competency_area: req.body.competencyArea, goal: req.body.goal,
    target_date: req.body.targetDate || null,
  }).select('*').single();
  if (error) return res.status(500).json({ success: false, error: error.message });
  res.status(201).json({ success: true, data: { goal: toGoal(data) } });
});

router.patch('/goals/:id', validateBody(goalPatch), async (req: Request, res: Response) => {
  const b = req.body;
  const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (b.competencyArea) update.competency_area = b.competencyArea;
  if (b.goal) update.goal = b.goal;
  if (b.targetDate !== undefined) update.target_date = b.targetDate;
  if (b.status) update.status = b.status;
  const { data, error } = await supabase.from('pd_goals').update(update)
    .eq('id', req.params.id).eq('teacher_id', getUser(req)!.user_id).select('*').maybeSingle();
  if (error) return res.status(500).json({ success: false, error: error.message });
  if (!data) return res.status(404).json({ success: false, error: 'Goal not found' });
  res.json({ success: true, data: { goal: toGoal(data) } });
});

router.delete('/goals/:id', async (req: Request, res: Response) => {
  await supabase.from('pd_goals').delete().eq('id', req.params.id).eq('teacher_id', getUser(req)!.user_id);
  res.json({ success: true });
});

router.post('/certificates', async (req: Request, res: Response) => {
  const teacherId = getUser(req)!.user_id;
  const year = academicYear();
  const summary = await cpdSummary(teacherId, year.start, year.end);
  if (summary.hours <= 0) {
    return res.status(400).json({ success: false, error: 'No CPD hours recorded yet this year.' });
  }
  const today = new Date().toISOString().slice(0, 10);
  const { data: existing } = await supabase.from('certificates').select('*').eq('teacher_id', teacherId)
    .eq('period_start', year.start).eq('hours', summary.hours).eq('revoked', false).maybeSingle();
  if (existing) return res.json({ success: true, data: { certificate: toCert(existing) } });

  const { data, error } = await supabase.from('certificates').insert({
    teacher_id: teacherId, code: newCertificateCode(), hours: summary.hours,
    title: `Continuing Professional Development, academic year ${year.label}`,
    period_start: year.start, period_end: today < year.end ? today : year.end,
  }).select('*').single();
  if (error) return res.status(500).json({ success: false, error: error.message });
  res.status(201).json({ success: true, data: { certificate: toCert(data) } });
});

router.get('/certificates/:id/pdf', async (req: Request, res: Response) => {
  const teacherId = getUser(req)!.user_id;
  const { data: cert } = await supabase.from('certificates').select('*')
    .eq('id', req.params.id).eq('teacher_id', teacherId).maybeSingle();
  if (!cert) return res.status(404).json({ success: false, error: 'Certificate not found' });
  const { data: teacher } = await supabase.from('teachers').select('name, school, cluster').eq('id', teacherId).single();
  const pdf = await certificatePdf(cert, teacher);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="certificate-${cert.code}.pdf"`);
  res.send(pdf);
});

/** Public certificate check, mounted at /api/verify/:code */
export async function verifyCertificate(req: Request, res: Response) {
  const code = String(req.params.code || '').toUpperCase().trim();
  if (!/^GS-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) {
    return res.status(400).json({ success: false, valid: false, error: 'Not a certificate code' });
  }
  const { data: cert } = await supabase.from('certificates').select('*, teachers(name, school, cluster)')
    .eq('code', code).maybeSingle();
  if (!cert) return res.status(404).json({ success: true, valid: false });
  res.json({
    success: true, valid: !cert.revoked, revoked: cert.revoked,
    certificate: {
      code: cert.code, title: cert.title, hours: Number(cert.hours), periodStart: cert.period_start,
      periodEnd: cert.period_end, issuedAt: cert.issued_at, teacherName: cert.teachers?.name,
      school: cert.teachers?.school, cluster: cert.teachers?.cluster,
    },
  });
}

export default router;
