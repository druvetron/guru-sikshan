import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, Loader2, RefreshCw, Search } from 'lucide-react';
import { DashboardLayout } from '@/layouts/DashboardLayout';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { adminApi } from '@/lib/adminApi';
import { toast } from '@/hooks/use-toast';

const VERDICT: Record<string, { label: string; cls: string }> = {
  answered: { label: 'Answered', cls: 'bg-success/10 text-success' },
  insufficient_context: { label: 'Not in library', cls: 'bg-warning/15 text-warning' },
  error: { label: 'Error', cls: 'bg-destructive/10 text-destructive' },
};

const yesNo = (v: boolean | null) => (v === true ? 'Yes' : v === false ? 'No' : '—');

export default function Sessions({ onLogout }: { onLogout: () => void }) {
  const navigate = useNavigate();
  const [filters, setFilters] = useState({ q: '', verdict: '', helpful: '', resolved: '', status: '' });
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<{ sessions: any[]; total: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const limit = 50;

  const params = () => ({ ...filters, limit, offset });
  const load = async () => {
    setLoading(true);
    try { setData(await adminApi.sessions(params())); }
    catch (e: any) { toast({ title: 'Could not load sessions', description: e.message, variant: 'destructive' }); }
    finally { setLoading(false); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [offset, filters.verdict, filters.helpful, filters.resolved, filters.status]);

  const set = (k: keyof typeof filters) => (v: string) => { setOffset(0); setFilters((f) => ({ ...f, [k]: v === 'all' ? '' : v })); };

  return (
    <DashboardLayout title="Sessions" subtitle="Every assistant conversation: question, sources, answer, verdict" onLogout={onLogout}>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setOffset(0); load(); }}>
          <Input value={filters.q} onChange={(e) => setFilters((f) => ({ ...f, q: e.target.value }))} placeholder="Search questions" className="w-64" />
          <Button type="submit" variant="outline" size="icon" aria-label="Search"><Search className="h-4 w-4" /></Button>
        </form>
        <Select value={filters.verdict || 'all'} onValueChange={set('verdict')}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All verdicts</SelectItem>
            <SelectItem value="answered">Answered</SelectItem>
            <SelectItem value="insufficient_context">Not in library</SelectItem>
            <SelectItem value="error">Error</SelectItem>
          </SelectContent>
        </Select>
        <Select value={filters.helpful || 'all'} onValueChange={set('helpful')}>
          <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Helpful: any</SelectItem>
            <SelectItem value="true">Helpful</SelectItem>
            <SelectItem value="false">Not helpful</SelectItem>
            <SelectItem value="unknown">Not rated</SelectItem>
          </SelectContent>
        </Select>
        <Select value={filters.resolved || 'all'} onValueChange={set('resolved')}>
          <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Resolved: any</SelectItem>
            <SelectItem value="true">Resolved</SelectItem>
            <SelectItem value="false">Not resolved</SelectItem>
          </SelectContent>
        </Select>
        <Select value={filters.status || 'all'} onValueChange={set('status')}>
          <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Open + ended</SelectItem>
            <SelectItem value="open">Open</SelectItem>
            <SelectItem value="closed">Ended</SelectItem>
          </SelectContent>
        </Select>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" onClick={load} disabled={loading}><RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />Refresh</Button>
          <Button variant="outline" onClick={() => adminApi.exportSessions(filters).catch((e) => toast({ title: e.message, variant: 'destructive' }))}>
            <Download className="mr-2 h-4 w-4" />CSV
          </Button>
        </div>
      </div>

      <div className="dashboard-card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="border-b border-border bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="p-3">When</th><th className="p-3">Teacher</th><th className="p-3">Question</th>
              <th className="p-3">Source</th><th className="p-3">Verdict</th><th className="p-3">Msgs</th>
              <th className="p-3">Helpful</th><th className="p-3">Resolved</th>
            </tr>
          </thead>
          <tbody>
            {!data ? (
              <tr><td colSpan={8} className="p-8 text-center text-muted-foreground"><Loader2 className="mx-auto h-5 w-5 animate-spin" /></td></tr>
            ) : data.sessions.length === 0 ? (
              <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">No sessions match.</td></tr>
            ) : data.sessions.map((s) => (
              <tr key={s.id} onClick={() => navigate(`/admin/sessions/${s.id}`)} className="cursor-pointer border-b border-border last:border-0 hover:bg-muted/40">
                <td className="whitespace-nowrap p-3 text-xs text-muted-foreground">{new Date(s.startedAt).toLocaleDateString()}<br />{new Date(s.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
                <td className="p-3"><div className="font-medium">{s.teacherName}</div><div className="text-xs text-muted-foreground">{s.cluster}</div></td>
                <td className="min-w-[220px] max-w-sm p-3"><span className="line-clamp-2">{s.question}</span></td>
                <td className="min-w-[160px] max-w-[220px] p-3 text-xs text-muted-foreground">
                  {s.source?.document ? <><div className="truncate">{s.source.document}</div><div>{s.source.pages}</div></> : '—'}
                </td>
                <td className="p-3">{s.verdict && <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${VERDICT[s.verdict]?.cls}`}>{VERDICT[s.verdict]?.label}</span>}</td>
                <td className="p-3 text-center">{s.messageCount ?? '—'}</td>
                <td className="p-3">{yesNo(s.helpful)}</td>
                <td className="p-3">{yesNo(s.resolved)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data && data.total > limit && (
        <div className="mt-3 flex items-center justify-end gap-2 text-sm text-muted-foreground">
          {offset + 1}–{Math.min(offset + limit, data.total)} of {data.total}
          <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - limit))}>Previous</Button>
          <Button size="sm" variant="outline" disabled={offset + limit >= data.total} onClick={() => setOffset(offset + limit)}>Next</Button>
        </div>
      )}
    </DashboardLayout>
  );
}
