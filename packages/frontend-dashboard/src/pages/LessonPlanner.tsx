import { useEffect, useState } from 'react';
import { Loader2, Sparkles, Save, Trash2, RefreshCw, BookOpen } from 'lucide-react';
import { DashboardLayout } from '@/layouts/DashboardLayout';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import {
  api,
  type Teacher,
  type GenerateLessonResult,
  type LessonPlanSummary,
} from '@/services/api';

interface LessonPlannerProps {
  onLogout: () => void;
}

const emptyForm = {
  teacherId: '',
  className: '',
  subject: '',
  topic: '',
  board: 'CBSE',
  language: 'English',
  duration: 45,
  objectives: '',
  useModuleContext: true,
};

export default function LessonPlanner({ onLogout }: LessonPlannerProps) {
  const { toast } = useToast();
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [plans, setPlans] = useState<LessonPlanSummary[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [result, setResult] = useState<GenerateLessonResult | null>(null);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyPlanId, setBusyPlanId] = useState<string | null>(null);

  const loadPlans = () =>
    api.getLessonPlans({ limit: 50 }).then(setPlans).catch(() => setPlans([]));

  useEffect(() => {
    api.getTeachers().then(setTeachers).catch(() => setTeachers([]));
    loadPlans();
  }, []);

  const set = (key: keyof typeof emptyForm, value: string | number | boolean) =>
    setForm((f) => ({ ...f, [key]: value }));

  const teacherName = (id: string) => teachers.find((t) => t.id === id)?.name ?? 'Unknown teacher';

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    setGenerating(true);
    setResult(null);
    try {
      const res = await api.generateLesson({
        class_name: form.className,
        subject: form.subject,
        topic: form.topic,
        board: form.board,
        language: form.language,
        duration_minutes: Number(form.duration) || 45,
        learning_objectives: form.objectives.split('\n').map((s) => s.trim()).filter(Boolean),
        use_module_context: form.useModuleContext,
        teacher_id: form.teacherId || undefined,
      });
      setResult(res);
    } catch (err: any) {
      toast({ title: 'Generation failed', description: err.message, variant: 'destructive' });
    } finally {
      setGenerating(false);
    }
  }

  async function handleSave() {
    if (!result?.lesson) return;
    if (!form.teacherId) {
      toast({ title: 'Pick a teacher', description: 'A lesson plan is saved for a teacher.', variant: 'destructive' });
      return;
    }
    setSaving(true);
    try {
      await api.saveLessonPlan({
        teacher_id: form.teacherId,
        class_name: form.className,
        subject: form.subject,
        topic: form.topic,
        board: form.board,
        language: form.language,
        duration_minutes: Number(form.duration) || 45,
        lesson_json: result.lesson,
        assignment_json: result.assignment,
        context_chunks_used: result.context_chunks_used,
      });
      toast({ title: 'Lesson plan saved' });
      loadPlans();
    } catch (err: any) {
      toast({ title: 'Save failed', description: err.message, variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  }

  async function handleOpen(planId: string) {
    setBusyPlanId(planId);
    try {
      const plan = await api.getLessonPlan(planId);
      setForm((f) => ({
        ...f,
        teacherId: plan.teacher_id,
        className: plan.class_name,
        subject: plan.subject,
        topic: plan.topic,
        board: plan.board || 'CBSE',
        language: plan.language || 'English',
        duration: plan.duration_minutes || 45,
      }));
      setResult({
        success: true,
        lesson: plan.lesson_json,
        assignment: plan.assignment_json,
        context_modules: [],
        context_chunks_used: plan.context_chunks_used || 0,
        saved_id: plan.id,
      });
    } catch (err: any) {
      toast({ title: 'Could not open plan', description: err.message, variant: 'destructive' });
    } finally {
      setBusyPlanId(null);
    }
  }

  async function handleRegenerate(planId: string) {
    setBusyPlanId(planId);
    try {
      const assignment = await api.regenerateAssignment(planId);
      if (result?.saved_id === planId) setResult({ ...result, assignment });
      toast({ title: 'Worksheet regenerated' });
    } catch (err: any) {
      toast({ title: 'Regenerate failed', description: err.message, variant: 'destructive' });
    } finally {
      setBusyPlanId(null);
    }
  }

  async function handleDelete(planId: string) {
    if (!window.confirm('Delete this lesson plan? This cannot be undone.')) return;
    setBusyPlanId(planId);
    try {
      await api.deleteLessonPlan(planId);
      if (result?.saved_id === planId) setResult(null);
      loadPlans();
    } catch (err: any) {
      toast({ title: 'Delete failed', description: err.message, variant: 'destructive' });
    } finally {
      setBusyPlanId(null);
    }
  }

  const lesson = result?.lesson;
  const assignment = result?.assignment;

  return (
    <DashboardLayout title="Lesson Planner" subtitle="Generate lesson plans and worksheets with Gemini" onLogout={onLogout}>
      <div className="grid gap-6 lg:grid-cols-[380px_1fr]">
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">New lesson plan</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleGenerate} className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="teacher">Teacher (needed to save)</Label>
                  <select
                    id="teacher"
                    className="w-full h-10 rounded-md border border-input bg-background px-3 text-sm"
                    value={form.teacherId}
                    onChange={(e) => set('teacherId', e.target.value)}
                  >
                    <option value="">Select a teacher</option>
                    {teachers.map((t) => (
                      <option key={t.id} value={t.id}>{t.name} ({t.cluster})</option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="class">Class</Label>
                    <Input id="class" required placeholder="Class 6" value={form.className} onChange={(e) => set('className', e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="subject">Subject</Label>
                    <Input id="subject" required placeholder="Science" value={form.subject} onChange={(e) => set('subject', e.target.value)} />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="topic">Topic</Label>
                  <Input id="topic" required placeholder="Photosynthesis" value={form.topic} onChange={(e) => set('topic', e.target.value)} />
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="board">Board</Label>
                    <Input id="board" value={form.board} onChange={(e) => set('board', e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="language">Language</Label>
                    <Input id="language" value={form.language} onChange={(e) => set('language', e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="duration">Minutes</Label>
                    <Input id="duration" type="number" min={10} max={180} value={form.duration} onChange={(e) => set('duration', Number(e.target.value))} />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="objectives">Learning objectives (one per line, optional)</Label>
                  <Textarea id="objectives" rows={3} value={form.objectives} onChange={(e) => set('objectives', e.target.value)} />
                </div>
                <div className="flex items-center justify-between rounded-md border p-3">
                  <div>
                    <p className="text-sm font-medium">Use uploaded module text</p>
                    <p className="text-xs text-muted-foreground">Grounds the plan on matching training modules</p>
                  </div>
                  <Switch checked={form.useModuleContext} onCheckedChange={(v) => set('useModuleContext', v)} />
                </div>
                <Button type="submit" className="w-full" disabled={generating}>
                  {generating ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
                  {generating ? 'Generating…' : 'Generate'}
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Saved plans</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {plans.length === 0 && <p className="text-sm text-muted-foreground">No saved plans yet.</p>}
              {plans.map((p) => (
                <div key={p.id} className="flex items-center gap-2 rounded-md border p-2">
                  <button type="button" className="flex-1 text-left" onClick={() => handleOpen(p.id)}>
                    <p className="text-sm font-medium">{p.topic}</p>
                    <p className="text-xs text-muted-foreground">
                      {p.class_name} · {p.subject} · {teacherName(p.teacher_id)}
                    </p>
                  </button>
                  {busyPlanId === p.id ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <>
                      <Button size="icon" variant="ghost" title="Regenerate worksheet" onClick={() => handleRegenerate(p.id)}>
                        <RefreshCw className="h-4 w-4" />
                      </Button>
                      <Button size="icon" variant="ghost" title="Delete" onClick={() => handleDelete(p.id)}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </>
                  )}
                </div>
              ))}
            </CardContent>
          </Card>
        </div>

        <Card className="min-h-[400px]">
          <CardHeader className="flex flex-row items-center justify-between gap-4">
            <CardTitle className="text-base">{lesson?.title || 'Preview'}</CardTitle>
            {lesson && !result?.saved_id && (
              <Button size="sm" onClick={handleSave} disabled={saving}>
                {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                Save plan
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-6 text-sm">
            {!lesson && !generating && (
              <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
                <BookOpen className="mb-3 h-8 w-8" />
                Fill in the form and generate a lesson plan.
              </div>
            )}
            {generating && (
              <div className="flex items-center justify-center py-16">
                <Loader2 className="h-8 w-8 animate-spin text-primary" />
              </div>
            )}
            {lesson && (
              <>
                {result && result.context_modules.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    Based on: {result.context_modules.map((m) => m.title).join(', ')}
                  </p>
                )}
                {lesson.learning_objectives?.length ? (
                  <section>
                    <h3 className="mb-2 font-semibold">Learning objectives</h3>
                    <ul className="list-disc space-y-1 pl-5">{lesson.learning_objectives.map((o, i) => <li key={i}>{o}</li>)}</ul>
                  </section>
                ) : null}
                {lesson.materials_needed?.length ? (
                  <section>
                    <h3 className="mb-2 font-semibold">Materials</h3>
                    <ul className="list-disc space-y-1 pl-5">{lesson.materials_needed.map((o, i) => <li key={i}>{o}</li>)}</ul>
                  </section>
                ) : null}
                {lesson.sections?.map((s, i) => (
                  <section key={i} className="rounded-md border p-4">
                    <h3 className="font-semibold">
                      {s.name} {s.duration_minutes ? <span className="font-normal text-muted-foreground">· {s.duration_minutes} min</span> : null}
                    </h3>
                    {s.content && <p className="mt-2 whitespace-pre-line">{s.content}</p>}
                    {s.activities?.length ? (
                      <ul className="mt-2 list-disc space-y-1 pl-5">{s.activities.map((a, j) => <li key={j}>{a}</li>)}</ul>
                    ) : null}
                  </section>
                ))}
                {lesson.differentiation && (
                  <section>
                    <h3 className="mb-2 font-semibold">Differentiation</h3>
                    {lesson.differentiation.struggling && <p><span className="font-medium">Struggling learners:</span> {lesson.differentiation.struggling}</p>}
                    {lesson.differentiation.advanced && <p className="mt-1"><span className="font-medium">Advanced learners:</span> {lesson.differentiation.advanced}</p>}
                  </section>
                )}
                {lesson.zero_resource_tips?.length ? (
                  <section>
                    <h3 className="mb-2 font-semibold">Zero-resource tips</h3>
                    <ul className="list-disc space-y-1 pl-5">{lesson.zero_resource_tips.map((o, i) => <li key={i}>{o}</li>)}</ul>
                  </section>
                ) : null}
                {lesson.homework && (
                  <section>
                    <h3 className="mb-2 font-semibold">Homework</h3>
                    <p>{lesson.homework}</p>
                  </section>
                )}
              </>
            )}
            {assignment?.questions?.length ? (
              <section className="rounded-md bg-muted/50 p-4">
                <h3 className="mb-3 font-semibold">
                  {assignment.title || 'Worksheet'}
                  {assignment.estimated_minutes ? <span className="font-normal text-muted-foreground"> · {assignment.estimated_minutes} min</span> : null}
                </h3>
                <ol className="list-decimal space-y-3 pl-5">
                  {assignment.questions.map((q, i) => (
                    <li key={i}>
                      <p>{q.question}</p>
                      {q.options?.length ? (
                        <ul className="mt-1 space-y-0.5 pl-2 text-muted-foreground">
                          {q.options.map((o, j) => <li key={j}>{String.fromCharCode(65 + j)}. {o}</li>)}
                        </ul>
                      ) : null}
                      {q.answer && <p className="mt-1 text-xs text-emerald-700">Answer: {q.answer}</p>}
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </DashboardLayout>
  );
}
