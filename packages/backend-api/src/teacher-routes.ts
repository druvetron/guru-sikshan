/**
 * Teacher App Routes  (/api/teacher/*)
 *
 * Handles:
 * - Teacher login (bcrypt) → JWT with role "teacher"
 * - Issue reporting + history (table: issues)
 * - AI training assignment on new issues (AI service /api/issue-to-training)
 * - Assigned trainings + training feedback
 *
 * Security:
 * - Everything except /auth/login needs a teacher JWT
 * - A teacher can only read/write their own rows
 */
import { Router, Request, Response } from 'express';
import bcrypt from 'bcrypt';
import { supabase } from './supabaseClient.js';
import { handleLogin, revokeAllRefreshTokens } from './auth-routes.js';
import { loginLockout, validateBody, schemas } from './security.js';
import { recordTrainingCpd } from './cpd.js';
import { config } from './config.js';
import { requireAuth, requireTeacher, signToken, getUser } from './auth.js';

const router = Router();
const teacherOnly = [requireAuth(), requireTeacher()];

function toIssue(item: any) {
  return {
    id: item.id,
    teacherId: item.teacher_id,
    cluster: item.cluster,
    category: item.category,
    description: item.description,
    status: item.status,
    createdAt: item.created_at,
    updatedAt: item.updated_at,
    adminRemarks: item.admin_remarks,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Auth (PUBLIC)
// ─────────────────────────────────────────────────────────────────────────────

// Kept for older clients: same handler as POST /api/auth/login
router.post('/auth/login', loginLockout, validateBody(schemas.login), (req: Request, res: Response) =>
  handleLogin(req, res, 'teacher'));

// ─────────────────────────────────────────────────────────────────────────────
// Issues (TEACHER)
// ─────────────────────────────────────────────────────────────────────────────

/** GET /api/teacher/issues  — the logged-in teacher's issues */
router.get('/issues', ...teacherOnly, async (req: Request, res: Response) => {
  const teacherId = getUser(req)!.user_id;
  try {
    const { data, error } = await supabase
      .from('issues')
      .select('*, assistant_sessions(id)')
      .eq('teacher_id', teacherId)
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json({
      success: true,
      issues: (data || []).map((i: any) => ({ ...toIssue(i), sessionId: i.assistant_sessions?.[0]?.id || null })),
    });
  } catch (error) {
    console.error('[Teacher] Get issues error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

/** GET /api/teacher/issues/:id */
router.get('/issues/:id', ...teacherOnly, async (req: Request, res: Response) => {
  const teacherId = getUser(req)!.user_id;
  try {
    const { data, error } = await supabase
      .from('issues')
      .select('*')
      .eq('id', req.params.id)
      .eq('teacher_id', teacherId)
      .single();

    if (error || !data) return res.status(404).json({ success: false, error: 'Issue not found' });
    res.json({ success: true, issue: toIssue(data) });
  } catch (error) {
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

/** Short source list a teacher sees: the cited documents + pages, no chunk text or scores */
function teacherSources(sources: any[] = [], cited: number[] = []) {
  const used = cited.length ? sources.filter((src: any) => cited.includes(src.n)) : sources;
  return used.map((src: any) => ({
    n: src.n,
    document: src.document,
    pageStart: src.page_start ?? null,
    pageEnd: src.page_end ?? null,
  }));
}

/**
 * GET /api/teacher/issues/:id/ai-response
 * The AI answer for this issue (grounded in uploaded modules, or the
 * "not enough information" sentence) and the training assigned, if any.
 */
router.get('/issues/:id/ai-response', ...teacherOnly, async (req: Request, res: Response) => {
  const teacherId = getUser(req)!.user_id;
  try {
    const { data: issue } = await supabase
      .from('issues').select('id').eq('id', req.params.id).eq('teacher_id', teacherId).maybeSingle();
    if (!issue) return res.status(404).json({ success: false, error: 'Issue not found' });

    const [{ data: answer }, { data: trainings, error }] = await Promise.all([
      supabase.from('issue_ai_answers').select('answer, status, confidence, sources, signals')
        .eq('issue_id', req.params.id).maybeSingle(),
      supabase.from('personalized_training').select('*, training_modules(id, title)')
        .eq('issue_id', req.params.id).eq('teacher_id', teacherId)
        .order('created_at', { ascending: false }).limit(1),
    ]);
    if (error) throw error;

    const row = trainings?.[0];
    if (!answer && !row) return res.json({ success: true, aiResponse: null });

    res.json({
      success: true,
      aiResponse: {
        answer: answer?.answer || null,
        answerStatus: answer?.status || null,
        confidenceLabel: answer?.signals?.confidence_label || null,
        sources: teacherSources(answer?.sources, answer?.signals?.cited_sources),
        assigned_module: row ? (row.training_modules?.title || row.training_module || 'Training module') : null,
        suggestion: row?.personalized_content || '',
        training_id: row?.id || null,
        module_id: row?.module_id || null,
        status: row?.status || null,
      },
    });
  } catch (error) {
    console.error('[Teacher] Get AI response error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

/** POST /api/teacher/issues — report a classroom issue; AI assigns a training */
// Must match the issues.category check in the SQL migration
const ISSUE_CATEGORIES = ['academic', 'infrastructure', 'administrative', 'safety', 'technology', 'other'];

router.post('/issues', ...teacherOnly, async (req: Request, res: Response) => {
  const teacherId = getUser(req)!.user_id;
  const { cluster, category, description } = req.body || {};

  if (!category || !description) {
    return res.status(400).json({ success: false, error: 'category and description are required' });
  }
  if (!ISSUE_CATEGORIES.includes(category)) {
    return res.status(400).json({ success: false, error: `category must be one of: ${ISSUE_CATEGORIES.join(', ')}` });
  }

  try {
    // Fall back to the teacher's own cluster if the app did not send one
    let issueCluster = cluster;
    if (!issueCluster) {
      const { data: t } = await supabase.from('teachers').select('cluster').eq('id', teacherId).single();
      issueCluster = t?.cluster || null;
    }

    const { data: issue, error } = await supabase
      .from('issues')
      .insert({ teacher_id: teacherId, cluster: issueCluster, category, description, status: 'pending' })
      .select()
      .single();

    if (error) throw error;

    // Ask the AI service to assign a training (non-fatal if it is down)
    let aiResponse = null;
    try {
      const aiRes = await fetch(`${config.aiServiceUrl}/api/issue-to-training`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: req.headers.authorization || '', // AI service checks it is this teacher
        },
        body: JSON.stringify({ teacher_id: teacherId, issue_id: issue.id }),
      });
      if (aiRes.ok) {
        const aiData: any = await aiRes.json();
        aiResponse = {
          answer: aiData.answer,
          answerStatus: aiData.answer_status,
          confidenceLabel: aiData.confidence_label,
          sources: teacherSources(aiData.sources, aiData.cited_sources),
          suggestion: aiData.personalized_message,
          assignedModule: aiData.assigned_module,
          inferredGaps: aiData.inferred_gaps,
        };
      } else {
        console.warn('[Teacher] AI service returned', aiRes.status);
      }
    } catch (aiError: any) {
      console.warn('[Teacher] AI service unreachable (skipping):', aiError?.message);
    }

    res.status(201).json({ success: true, issue: toIssue(issue), aiResponse });
  } catch (error) {
    console.error('[Teacher] Submit issue error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Trainings (TEACHER)
// ─────────────────────────────────────────────────────────────────────────────

/** GET /api/teacher/trainings — trainings assigned to the logged-in teacher */
router.get('/trainings', ...teacherOnly, async (req: Request, res: Response) => {
  const teacherId = getUser(req)!.user_id;
  try {
    const { data, error } = await supabase
      .from('personalized_training')
      .select('*, training_modules(id, title, description, competency_area, full_content, pdf_storage_path)')
      .eq('teacher_id', teacherId)
      .order('created_at', { ascending: false });

    if (error) throw error;

    const trainings = (data || []).map((row: any) => ({
      id: row.id,
      moduleId: row.module_id,
      issueId: row.issue_id,
      title: row.training_modules?.title || row.training_module || 'Training module',
      description: row.training_modules?.description || '',
      competencyArea: row.training_modules?.competency_area || null,
      personalizedContent: row.personalized_content || '',
      status: row.status,
      completionPercentage: row.completion_percentage || 0,
      createdAt: row.created_at,
    }));

    res.json({ success: true, trainings });
  } catch (error) {
    console.error('[Teacher] Get trainings error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

/** PATCH /api/teacher/trainings/:id/progress  { completionPercentage, status? } */
router.patch('/trainings/:id/progress', ...teacherOnly, async (req: Request, res: Response) => {
  const teacherId = getUser(req)!.user_id;
  const pct = Math.max(0, Math.min(100, Number(req.body?.completionPercentage ?? 0)));
  const status = req.body?.status || (pct >= 100 ? 'completed' : 'in_progress');
  if (!['assigned', 'in_progress', 'completed'].includes(status)) {
    return res.status(400).json({ success: false, error: 'status must be assigned, in_progress or completed' });
  }
  try {
    const { data, error } = await supabase
      .from('personalized_training')
      .update({ completion_percentage: pct, status, updated_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .eq('teacher_id', teacherId)
      .select()
      .single();

    if (error || !data) return res.status(404).json({ success: false, error: 'Training not found' });
    if (data.status === 'completed') await recordTrainingCpd(teacherId, data.id, data.training_module || 'Training');
    res.json({ success: true, training: data });
  } catch (error) {
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

/** POST /api/teacher/training-feedback — rating after finishing a training */
router.post('/training-feedback', ...teacherOnly, async (req: Request, res: Response) => {
  const user = getUser(req)!;
  const {
    assignmentId, moduleId, rating, wasHelpful, comment,
    strengths, improvements, stillHasIssue, needsAdditionalSupport,
  } = req.body || {};

  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ success: false, error: 'rating must be a whole number from 1 to 5' });
  }

  try {
    if (assignmentId) {
      const { data: own } = await supabase.from('personalized_training').select('id')
        .eq('id', assignmentId).eq('teacher_id', user.user_id).maybeSingle();
      if (!own) return res.status(404).json({ success: false, error: 'Training not found' });
    }
    const { data: t } = await supabase.from('teachers').select('name').eq('id', user.user_id).single();
    const { data, error } = await supabase
      .from('training_feedback')
      .insert({
        teacher_id: user.user_id,
        teacher_name: t?.name || null,
        assignment_id: assignmentId || null,
        module_id: moduleId || null,
        rating,
        was_helpful: wasHelpful ?? null,
        comment: comment || null,
        strengths: strengths || [],
        improvements: improvements || [],
        still_has_issue: stillHasIssue ?? false,
        needs_additional_support: needsAdditionalSupport ?? false,
      })
      .select()
      .single();

    if (error) throw error;
    res.status(201).json({ success: true, feedback: data });
  } catch (error) {
    console.error('[Teacher] Training feedback error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

/** GET /api/teacher/me — the signed-in teacher's profile (incl. consent) */
router.get('/me', ...teacherOnly, async (req: Request, res: Response) => {
  const { data } = await supabase.from('teachers')
    .select('id, name, email, employee_id, cluster, phone, school, subject, experience, consent_at, created_at')
    .eq('id', getUser(req)!.user_id).maybeSingle();
  if (!data) return res.status(404).json({ success: false, error: 'Teacher not found' });
  res.json({ success: true, teacher: data });
});

/** POST /api/teacher/consent — the teacher accepted the data-use notice */
router.post('/consent', ...teacherOnly, async (req: Request, res: Response) => {
  if (req.body?.accepted !== true) return res.status(400).json({ success: false, error: 'accepted must be true' });
  const at = new Date().toISOString();
  await supabase.from('teachers').update({ consent_at: at }).eq('id', getUser(req)!.user_id);
  res.json({ success: true, consentAt: at });
});

export default router;
