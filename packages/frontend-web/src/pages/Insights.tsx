import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, Loader2 } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { DashboardLayout } from '@/layouts/DashboardLayout';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { adminApi, pct } from '@/lib/adminApi';
import { toast } from '@/hooks/use-toast';

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="dashboard-card py-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold">{value}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function BarList({ rows, labelKey, valueKey, empty }: { rows: any[]; labelKey: string; valueKey: string; empty: string }) {
  if (!rows?.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  const max = Math.max(...rows.map((r) => r[valueKey]), 1);
  return (
    <ul className="space-y-2">
      {rows.slice(0, 10).map((r) => (
        <li key={r[labelKey]} className="text-sm">
          <div className="flex justify-between gap-3"><span className="truncate">{r[labelKey]}</span><span className="font-medium tabular-nums">{r[valueKey]}</span></div>
          <div className="mt-1 h-1.5 rounded-full bg-muted"><div className="h-1.5 rounded-full bg-primary" style={{ width: `${(r[valueKey] / max) * 100}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}

export default function Insights({ onLogout }: { onLogout: () => void }) {
  const [days, setDays] = useState('30');
  const [unanswered, setUnanswered] = useState<any>(null);
  const [usage, setUsage] = useState<any>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    setUnanswered(null); setUsage(null);
    adminApi.unanswered(Number(days)).then(setUnanswered).catch((e) => toast({ title: e.message, variant: 'destructive' }));
    adminApi.usage(Number(days)).then(setUsage).catch((e) => toast({ title: e.message, variant: 'destructive' }));
  }, [days]);

  const t = usage?.totals;
  return (
    <DashboardLayout title="Insights" subtitle="What teachers ask, what the library could not answer, and what helped" onLogout={onLogout}>
      <div className="mb-4 flex justify-end">
        <Select value={days} onValueChange={setDays}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="7">Last 7 days</SelectItem>
            <SelectItem value="30">Last 30 days</SelectItem>
            <SelectItem value="90">Last 90 days</SelectItem>
            <SelectItem value="365">Last year</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {!usage ? <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /> : (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
            <Stat label="Sessions" value={String(t.sessions)} hint={`${t.activeTeachers} teachers`} />
            <Stat label="Answered from library" value={pct(t.answeredRate)} />
            <Stat label="Helpful" value={pct(t.helpfulRate)} hint={`${t.ratedSessions} rated`} />
            <Stat label="Resolved" value={pct(t.resolutionRate)} />
            <Stat label="Active hours" value={String(t.activeHours)} />
          </div>
          {usage.gemini && (
            <p className="mt-3 text-sm text-muted-foreground">
              Gemini today: {usage.gemini.today.calls} answer calls{usage.gemini.dailyLimit ? ` of ${usage.gemini.dailyLimit}` : ''},
              {' '}{usage.gemini.today.embed_calls} embedding calls{usage.gemini.dailyEmbedLimit ? ` of ${usage.gemini.dailyEmbedLimit}` : ''}.
              {' '}Last {usage.gemini.days.length} days: {usage.gemini.days.reduce((a: number, d: any) => a + d.calls, 0)} answer calls.
            </p>
          )}

          <div className="mt-6 grid gap-4 lg:grid-cols-2">
            <div className="dashboard-card">
              <h3 className="mb-3 font-semibold">Sessions per week</h3>
              {usage.byWeek.length === 0 ? <p className="text-sm text-muted-foreground">No sessions yet.</p> : (
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={usage.byWeek}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="week" tickFormatter={(w) => w.slice(5)} fontSize={12} />
                    <YAxis allowDecimals={false} fontSize={12} width={32} />
                    <Tooltip labelFormatter={(w) => `Week of ${w}`} />
                    <Bar dataKey="sessions" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
            <div className="dashboard-card">
              <h3 className="mb-3 font-semibold">By cluster</h3>
              <BarList rows={usage.byCluster} labelKey="cluster" valueKey="sessions" empty="No sessions yet." />
            </div>
            <div className="dashboard-card">
              <h3 className="mb-3 font-semibold">Books cited</h3>
              <BarList rows={usage.booksCited} labelKey="title" valueKey="sessions" empty="No answers from the library yet." />
            </div>
            <div className="dashboard-card">
              <h3 className="mb-3 font-semibold">By subject</h3>
              <BarList rows={usage.bySubject} labelKey="subject" valueKey="sessions" empty="Add subjects to books in the Library to see this." />
              {usage.agents.length > 0 && (
                <>
                  <h3 className="mb-2 mt-5 font-semibold">Specialists used</h3>
                  <ul className="text-sm">{usage.agents.map((a: any) => (
                    <li key={a.agent} className="flex justify-between"><span>{a.agent.replace('_', ' ')}</span><span>{a.runs} runs{a.declined ? `, ${a.declined} declined` : ''}</span></li>
                  ))}</ul>
                </>
              )}
            </div>
          </div>
        </>
      )}

      <div className="mt-6 dashboard-card">
        <h3 className="font-semibold">Questions we couldn't answer</h3>
        <p className="mb-3 text-sm text-muted-foreground">
          Grouped by their most common word. These show what books or sections the library is missing.
        </p>
        {!unanswered ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : unanswered.total === 0 ? (
          <p className="text-sm text-muted-foreground">Every question in this period was answered from the library.</p>
        ) : (
          <ul className="divide-y divide-border">
            {unanswered.groups.map((g: any) => (
              <li key={g.topic}>
                <button className="flex w-full items-center gap-3 py-2.5 text-left" onClick={() => setOpen(open === g.topic ? null : g.topic)}>
                  <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${open === g.topic ? 'rotate-180' : ''}`} />
                  <span className="flex-1 font-medium capitalize">{g.topic}</span>
                  <span className="rounded-full bg-warning/15 px-2 py-0.5 text-xs font-semibold text-warning">{g.count}</span>
                </button>
                {open === g.topic && (
                  <ul className="mb-3 ml-7 space-y-1.5 text-sm">
                    {g.items.map((it: any, i: number) => (
                      <li key={i} className="flex gap-2">
                        <Link to={`/admin/sessions/${it.sessionId}`} className="flex-1 hover:underline">{it.question}</Link>
                        <span className="whitespace-nowrap text-xs text-muted-foreground">{it.kind} · {String(it.at).slice(0, 10)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </DashboardLayout>
  );
}
