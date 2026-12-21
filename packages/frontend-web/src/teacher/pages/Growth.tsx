import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Award, BookOpen, Download, Flag, LifeBuoy, Loader2, Plus, RotateCcw, Target, Trash2 } from 'lucide-react';
import { MobileLayout } from '@/teacher/components/TeacherLayout';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { pdApi, PdSummary } from '@/lib/assistantApi';
import { toast } from '@/hooks/use-toast';

const label = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const SOURCE_LABEL: Record<string, string> = { session: 'Assistant sessions', training: 'Trainings', manual: 'Other' };
const STEP_ICON: Record<string, any> = { read: BookOpen, goal: Target, revisit: RotateCcw, mentor: LifeBuoy };

export default function Growth() {
  const navigate = useNavigate();
  const [data, setData] = useState<PdSummary | null>(null);
  const [plan, setPlan] = useState<Awaited<ReturnType<typeof pdApi.plan>> | null>(null);
  const [area, setArea] = useState('');
  const [goal, setGoal] = useState('');
  const [target, setTarget] = useState('');
  const [issuing, setIssuing] = useState(false);

  const load = () => {
    pdApi.summary().then(setData).catch((e) => toast({ title: 'Could not load', description: e.message, variant: 'destructive' }));
    pdApi.plan().then(setPlan).catch(() => setPlan({ steps: [], reflectionPrompts: [] }));
  };
  useEffect(load, []);

  const addGoal = async () => {
    if (!area || goal.trim().length < 3) return;
    try {
      await pdApi.addGoal({ competencyArea: area, goal: goal.trim(), targetDate: target || null });
      setGoal(''); setTarget('');
      load();
    } catch (e: any) {
      toast({ title: 'Could not save the goal', description: e.message, variant: 'destructive' });
    }
  };

  const issue = async () => {
    setIssuing(true);
    try {
      const cert = await pdApi.issueCertificate();
      await pdApi.downloadCertificate(cert.id, cert.code);
      load();
    } catch (e: any) {
      toast({ title: 'No certificate yet', description: e.message, variant: 'destructive' });
    } finally {
      setIssuing(false);
    }
  };

  if (!data) {
    return <MobileLayout><div className="flex h-[60vh] items-center justify-center text-muted-foreground"><Loader2 className="mr-2 h-5 w-5 animate-spin" />Loading…</div></MobileLayout>;
  }
  const pct = Math.min(100, Math.round((data.cpd.hours / data.cpd.targetHours) * 100));

  return (
    <MobileLayout>
      <div className="mx-auto max-w-4xl space-y-6 px-4 py-6">
        <div>
          <h1 className="text-2xl font-bold">My growth</h1>
          <p className="text-sm text-muted-foreground">Professional development for {data.period.label} (April to March)</p>
        </div>

        {/* CPD hours */}
        <section className="rounded-2xl border border-border bg-card p-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-sm text-muted-foreground">CPD hours this year</p>
              <p className="text-3xl font-bold">{data.cpd.hours.toFixed(1)} <span className="text-base font-normal text-muted-foreground">/ {data.cpd.targetHours} h</span></p>
            </div>
            <Button onClick={issue} disabled={issuing || data.cpd.hours <= 0} variant="outline">
              {issuing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Award className="mr-2 h-4 w-4" />}
              Get certificate
            </Button>
          </div>
          <Progress value={pct} className="mt-3 h-2.5" />
          <p className="mt-2 text-xs text-muted-foreground">
            NEP 2020 suggests {data.cpd.targetHours} hours a year. Only active time counts: long pauses in a chat are capped.
          </p>
          {Object.keys(data.cpd.bySourceHours).length > 0 && (
            <div className="mt-3 flex flex-wrap gap-3 text-sm">
              {Object.entries(data.cpd.bySourceHours).map(([k, v]) => (
                <span key={k} className="rounded-lg bg-muted px-2.5 py-1">{SOURCE_LABEL[k] || k}: <b>{v.toFixed(1)} h</b></span>
              ))}
            </div>
          )}
        </section>

        {/* PD plan */}
        <section>
          <h2 className="mb-2 font-semibold">Suggested next steps</h2>
          {!plan ? <div className="h-20 animate-pulse rounded-xl bg-muted" /> : plan.steps.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">
              Ask the assistant a few questions and set a goal; your plan will be built from them.
            </p>
          ) : (
            <ul className="space-y-2">
              {plan.steps.map((s, i) => {
                const Icon = STEP_ICON[s.kind] || Flag;
                return (
                  <li key={i}>
                    <button
                      onClick={() => s.sessionId && navigate(`/assistant/s/${s.sessionId}`)}
                      className="flex w-full gap-3 rounded-xl border border-border bg-card p-3 text-left disabled:cursor-default"
                      disabled={!s.sessionId}
                    >
                      <Icon className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                      <span><span className="block text-sm font-medium">{s.title}</span>
                        <span className="block text-sm text-muted-foreground">{s.detail}</span></span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {plan && plan.reflectionPrompts.length > 0 && (
            <div className="mt-3 rounded-xl bg-accent/50 p-4 text-sm">
              <p className="mb-1 font-medium">Think about</p>
              <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                {plan.reflectionPrompts.map((q) => <li key={q}>{q}</li>)}
              </ul>
            </div>
          )}
        </section>

        {/* goals */}
        <section>
          <h2 className="mb-2 font-semibold">My goals</h2>
          <div className="rounded-xl border border-border bg-card p-3">
            <div className="grid gap-2 sm:grid-cols-[200px_1fr_150px_auto]">
              <Select value={area} onValueChange={setArea}>
                <SelectTrigger><SelectValue placeholder="Area" /></SelectTrigger>
                <SelectContent>
                  {data.competencyAreas.map((a) => <SelectItem key={a} value={a}>{label(a)}</SelectItem>)}
                </SelectContent>
              </Select>
              <Input value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="e.g. Use group work once a week" maxLength={500} />
              <Input type="date" value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Target date" />
              <Button onClick={addGoal} disabled={!area || goal.trim().length < 3}><Plus className="mr-1 h-4 w-4" />Add</Button>
            </div>
          </div>
          <ul className="mt-2 space-y-2">
            {data.goals.map((g) => (
              <li key={g.id} className="flex items-center gap-3 rounded-xl border border-border bg-card p-3">
                <Target className="h-5 w-5 shrink-0 text-primary" />
                <div className="min-w-0 flex-1">
                  <p className={`text-sm font-medium ${g.status === 'achieved' ? 'line-through opacity-60' : ''}`}>{g.goal}</p>
                  <p className="text-xs text-muted-foreground">{label(g.competencyArea)}{g.targetDate ? ` · by ${g.targetDate}` : ''}</p>
                </div>
                {g.status !== 'achieved' && (
                  <Button size="sm" variant="outline" onClick={async () => { await pdApi.updateGoal(g.id, { status: 'achieved' }); load(); }}>Achieved</Button>
                )}
                <Button size="icon" variant="ghost" aria-label="Delete goal" onClick={async () => { await pdApi.deleteGoal(g.id); load(); }}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </li>
            ))}
          </ul>
        </section>

        {/* certificates + log */}
        {data.certificates.length > 0 && (
          <section>
            <h2 className="mb-2 font-semibold">Certificates</h2>
            <ul className="space-y-2">
              {data.certificates.map((c) => (
                <li key={c.id} className="flex items-center gap-3 rounded-xl border border-border bg-card p-3">
                  <Award className="h-5 w-5 shrink-0 text-warning" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{c.hours.toFixed(1)} hours · {c.periodStart} to {c.periodEnd}</p>
                    <p className="text-xs text-muted-foreground">Code {c.code}{c.revoked ? ' · revoked' : ''}</p>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => pdApi.downloadCertificate(c.id, c.code)}>
                    <Download className="mr-1.5 h-4 w-4" />PDF
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section>
          <h2 className="mb-2 font-semibold">Activity log</h2>
          {data.cpd.entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">Ended chats and completed trainings are logged here.</p>
          ) : (
            <div className="overflow-hidden rounded-xl border border-border">
              <table className="w-full text-sm">
                <tbody>
                  {data.cpd.entries.slice(0, 50).map((e) => (
                    <tr key={e.id} className="border-b border-border last:border-0">
                      <td className="whitespace-nowrap p-2.5 text-muted-foreground">{e.date}</td>
                      <td className="p-2.5">{e.description}</td>
                      <td className="whitespace-nowrap p-2.5 text-right">{e.minutes} min</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </MobileLayout>
  );
}
