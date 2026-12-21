import { useEffect, useRef, useState } from 'react';
import { FlaskConical, Loader2, Plus, Trash2 } from 'lucide-react';
import { DashboardLayout } from '@/layouts/DashboardLayout';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { adminApi, pct } from '@/lib/adminApi';
import { api } from '@/services/api';
import { toast } from '@/hooks/use-toast';

const METRICS: [string, string, (v: any) => string][] = [
  ['hit_at_1', 'Hit@1', pct], ['hit_at_3', 'Hit@3', pct], ['mrr', 'MRR', (v) => (v == null ? '—' : Number(v).toFixed(2))],
  ['out_of_scope_accuracy', 'Out-of-context', pct], ['groundedness', 'Grounded', pct], ['answered_rate', 'Answered', pct],
  ['latency_p50_ms', 'p50', (v) => (v == null ? '—' : `${v} ms`)], ['latency_p95_ms', 'p95', (v) => (v == null ? '—' : `${v} ms`)],
];

export default function Evaluation({ onLogout }: { onLogout: () => void }) {
  const [questions, setQuestions] = useState<any[] | null>(null);
  const [runs, setRuns] = useState<any[]>([]);
  const [modules, setModules] = useState<any[]>([]);
  const [form, setForm] = useState({ question: '', kind: 'in_scope', expectedModuleId: '', expectedPageStart: '', expectedPageEnd: '' });
  const [withAnswers, setWithAnswers] = useState(false);
  const [running, setRunning] = useState(false);
  const [detail, setDetail] = useState<any>(null);
  const poll = useRef<number | null>(null);

  const load = () => {
    adminApi.goldenQuestions().then(setQuestions).catch((e) => toast({ title: e.message, variant: 'destructive' }));
    adminApi.evalRuns().then((r) => {
      setRuns(r);
      const busy = r.some((x: any) => x.status === 'running');
      setRunning(busy);
      if (busy && !poll.current) poll.current = window.setTimeout(() => { poll.current = null; load(); }, 3000);
    }).catch(() => {});
  };
  useEffect(() => {
    load();
    api.getTrainingModules().then(setModules).catch(() => {});
    return () => { if (poll.current) clearTimeout(poll.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const add = async () => {
    if (form.question.trim().length < 3) return;
    try {
      await adminApi.addGolden({
        question: form.question.trim(), kind: form.kind,
        expectedModuleId: form.kind === 'in_scope' && form.expectedModuleId ? form.expectedModuleId : null,
        expectedPageStart: form.expectedPageStart ? Number(form.expectedPageStart) : null,
        expectedPageEnd: form.expectedPageEnd ? Number(form.expectedPageEnd) : null,
      });
      setForm({ question: '', kind: form.kind, expectedModuleId: form.expectedModuleId, expectedPageStart: '', expectedPageEnd: '' });
      load();
    } catch (e: any) { toast({ title: 'Could not add', description: e.message, variant: 'destructive' }); }
  };

  const run = async () => {
    setRunning(true);
    try { await adminApi.runEval(withAnswers); setTimeout(load, 1000); }
    catch (e: any) { setRunning(false); toast({ title: 'Could not start', description: e.message, variant: 'destructive' }); }
  };

  return (
    <DashboardLayout title="Evaluation" subtitle="Golden questions and retrieval quality over time" onLogout={onLogout}>
      <div className="dashboard-card mb-6">
        <div className="flex flex-wrap items-center gap-4">
          <Button onClick={run} disabled={running || !questions?.length}>
            {running ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FlaskConical className="mr-2 h-4 w-4" />}
            {running ? 'Running…' : 'Run evaluation'}
          </Button>
          <div className="flex items-center gap-2">
            <Checkbox id="wa" checked={withAnswers} onCheckedChange={(v) => setWithAnswers(v === true)} />
            <Label htmlFor="wa" className="text-sm">Also write answers and check groundedness (uses Gemini)</Label>
          </div>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted-foreground">
              <tr><th className="py-2 pr-4">Run</th><th className="pr-4">Qs</th>{METRICS.map(([k, l]) => <th key={k} className="pr-4">{l}</th>)}</tr>
            </thead>
            <tbody>
              {runs.length === 0 ? <tr><td colSpan={10} className="py-3 text-muted-foreground">No runs yet.</td></tr> : runs.map((r) => (
                <tr key={r.id} className="cursor-pointer border-t border-border hover:bg-muted/40" onClick={() => adminApi.evalRun(r.id).then(setDetail)}>
                  <td className="whitespace-nowrap py-2 pr-4">{new Date(r.created_at).toLocaleString()}{r.with_answers ? ' · answers' : ''}{r.status !== 'done' ? ` · ${r.status}` : ''}</td>
                  <td className="pr-4">{r.metrics?.questions ?? '—'}</td>
                  {METRICS.map(([k, , f]) => <td key={k} className="pr-4 tabular-nums">{f(r.metrics?.[k])}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {detail && (
          <div className="mt-4 border-t border-border pt-4">
            <div className="mb-2 flex justify-between"><h4 className="font-semibold">Results of {new Date(detail.created_at).toLocaleString()}</h4>
              <button className="text-sm text-muted-foreground" onClick={() => setDetail(null)}>Close</button></div>
            {detail.error && <p className="text-sm text-destructive">{detail.error}</p>}
            <ul className="space-y-2 text-sm">
              {(detail.results || []).map((r: any, i: number) => {
                const good = r.kind === 'in_scope' ? r.rank === 1 : r.declined;
                return (
                  <li key={i} className={`rounded-lg border p-2.5 ${good ? 'border-border' : 'border-warning/50 bg-warning/5'}`}>
                    <p className="font-medium">{r.question}</p>
                    <p className="text-xs text-muted-foreground">
                      {r.kind === 'in_scope' ? `Expected source at rank: ${r.rank ?? 'not in top 3'}` : (r.declined ? 'Correctly declined' : 'Should have declined')}
                      {r.grounded != null && ` · ${r.grounded ? 'grounded' : 'NOT grounded'}`} · {r.latency_ms} ms
                    </p>
                    <p className="text-xs text-muted-foreground">Top: {(r.top_chunks || []).map((c: any) => `${c.document} p.${c.book_page_start || c.page_start}`).join(' | ') || '—'}</p>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>

      <div className="dashboard-card">
        <h3 className="mb-1 font-semibold">Golden questions</h3>
        <p className="mb-3 text-sm text-muted-foreground">
          In-scope questions name the book and the pages (book or PDF page numbers) where the answer is. Out-of-scope questions should be declined.
        </p>
        <div className="grid gap-2 lg:grid-cols-[1fr_140px_220px_90px_90px_auto]">
          <Input value={form.question} onChange={(e) => setForm({ ...form, question: e.target.value })} placeholder="A question a teacher might ask" />
          <Select value={form.kind} onValueChange={(v) => setForm({ ...form, kind: v })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="in_scope">In scope</SelectItem><SelectItem value="out_of_scope">Out of scope</SelectItem></SelectContent>
          </Select>
          <Select value={form.expectedModuleId || 'none'} onValueChange={(v) => setForm({ ...form, expectedModuleId: v === 'none' ? '' : v })} disabled={form.kind !== 'in_scope'}>
            <SelectTrigger><SelectValue placeholder="Book" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Any book</SelectItem>
              {modules.map((m) => <SelectItem key={m.id} value={m.id}>{m.title}</SelectItem>)}
            </SelectContent>
          </Select>
          <Input type="number" min={1} value={form.expectedPageStart} onChange={(e) => setForm({ ...form, expectedPageStart: e.target.value })} placeholder="Page from" disabled={form.kind !== 'in_scope'} />
          <Input type="number" min={1} value={form.expectedPageEnd} onChange={(e) => setForm({ ...form, expectedPageEnd: e.target.value })} placeholder="to" disabled={form.kind !== 'in_scope'} />
          <Button onClick={add}><Plus className="mr-1 h-4 w-4" />Add</Button>
        </div>
        <ul className="mt-4 divide-y divide-border">
          {questions === null ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : questions.map((q) => (
            <li key={q.id} className="flex items-center gap-3 py-2 text-sm">
              <span className={`rounded px-1.5 py-0.5 text-xs ${q.kind === 'in_scope' ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'}`}>{q.kind === 'in_scope' ? 'in' : 'out'}</span>
              <span className={`flex-1 ${q.active ? '' : 'opacity-50'}`}>{q.question}</span>
              <span className="text-xs text-muted-foreground">{q.moduleTitle || ''}{q.expectedPageStart ? ` p.${q.expectedPageStart}${q.expectedPageEnd ? `-${q.expectedPageEnd}` : ''}` : ''}</span>
              <Checkbox checked={q.active} onCheckedChange={async (v) => { await adminApi.updateGolden(q.id, { active: v === true }); load(); }} aria-label="Active" />
              <Button size="icon" variant="ghost" aria-label="Delete" onClick={async () => { await adminApi.deleteGolden(q.id); load(); }}><Trash2 className="h-4 w-4" /></Button>
            </li>
          ))}
        </ul>
      </div>
    </DashboardLayout>
  );
}
