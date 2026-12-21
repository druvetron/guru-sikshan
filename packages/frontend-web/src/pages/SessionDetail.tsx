import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Bot, ChevronDown, Loader2, User } from 'lucide-react';
import { DashboardLayout } from '@/layouts/DashboardLayout';
import { AnswerText } from '@/components/AnswerText';
import { AgentCard } from '@/components/AgentCard';
import { adminApi } from '@/lib/adminApi';
import { OUT_OF_CONTEXT } from '@/lib/assistantApi';

const yesNo = (v: boolean | null) => (v === true ? 'Yes' : v === false ? 'No' : 'Not given');

function toPinned(c: any) {
  return {
    n: c.n, document: c.document, moduleId: c.module_id, heading: c.heading, pageStart: c.page_start, pageEnd: c.page_end,
    bookPageStart: c.book_page_start, bookPageEnd: c.book_page_end, content: c.content, relevance: c.relevance,
  };
}

function pages(c: any) {
  if (c.book_page_start) return `book p. ${c.book_page_start}${c.book_page_end && c.book_page_end !== c.book_page_start ? `-${c.book_page_end}` : ''}`;
  if (c.page_start) return `PDF p. ${c.page_start}${c.page_end && c.page_end !== c.page_start ? `-${c.page_end}` : ''}`;
  return '';
}

/** Rule 7: an admin can open any session and see question, chunks, answer, prompt and verdict. */
export default function SessionDetail({ onLogout }: { onLogout: () => void }) {
  const { id = '' } = useParams();
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [openPrompt, setOpenPrompt] = useState<string | null>(null);

  useEffect(() => { adminApi.session(id).then(setData).catch((e) => setError(e.message)); }, [id]);

  if (error) return <DashboardLayout title="Session" onLogout={onLogout}><p className="text-muted-foreground">{error}</p></DashboardLayout>;
  if (!data) return <DashboardLayout title="Session" onLogout={onLogout}><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></DashboardLayout>;

  const s = data.session;
  const chunks = (s.pinnedChunks || []).map(toPinned);

  return (
    <DashboardLayout title="Session" subtitle={`${s.teacherName} · ${s.cluster || ''}`} onLogout={onLogout}>
      <Link to="/admin/sessions" className="mb-4 inline-flex items-center text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="mr-1 h-4 w-4" />All sessions
      </Link>

      <div className="dashboard-card mb-4">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">Question</p>
        <p className="mt-1 text-lg font-medium">{s.question}</p>
        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
          <div><dt className="text-muted-foreground">Verdict</dt><dd className="font-medium">{s.verdict}</dd></div>
          <div><dt className="text-muted-foreground">Confidence</dt><dd className="font-medium">{s.confidence != null ? Number(s.confidence).toFixed(2) : '—'}</dd></div>
          <div><dt className="text-muted-foreground">Helpful</dt><dd className="font-medium">{yesNo(s.helpful)}</dd></div>
          <div><dt className="text-muted-foreground">Resolved</dt><dd className="font-medium">{yesNo(s.resolved)}</dd></div>
          <div><dt className="text-muted-foreground">Status</dt><dd className="font-medium">{s.status}</dd></div>
          <div><dt className="text-muted-foreground">Active time</dt><dd className="font-medium">{Math.round((s.activeSeconds || 0) / 60)} min</dd></div>
          <div><dt className="text-muted-foreground">Started</dt><dd className="font-medium">{new Date(s.startedAt).toLocaleString()}</dd></div>
          <div><dt className="text-muted-foreground">Issue</dt><dd>{s.issueId ? <Link className="text-primary underline" to={`/admin/issues/${s.issueId}`}>Open issue</Link> : '—'}</dd></div>
        </dl>
        {s.source?.document && (
          <p className="mt-3 text-sm">Source bar: <b>{s.source.document}</b>{s.source.pages ? `, ${s.source.pages}` : ''}{s.source.heading ? ` — ${s.source.heading}` : ''}</p>
        )}
        {s.note && <p className="mt-2 text-sm">Teacher's note: <i>{s.note}</i></p>}
        {s.reflection && <p className="mt-1 text-sm">Reflection: <i>{s.reflection}</i></p>}
        {data.tickets?.length > 0 && <p className="mt-2 text-sm">Escalated to a mentor ({data.tickets[0].status}). <Link className="text-primary underline" to="/admin/mentor-queue">Mentor queue</Link></p>}
      </div>

      <div className="grid gap-4 xl:grid-cols-[380px_1fr]">
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Pinned chunks</p>
          {(s.pinnedChunks || []).length === 0 && <p className="text-sm text-muted-foreground">None — nothing matched well enough.</p>}
          {(s.pinnedChunks || []).map((c: any) => (
            <button key={c.n} onClick={() => setSelected(selected === c.n ? null : c.n)}
              className={`w-full rounded-xl border p-3 text-left text-sm ${selected === c.n ? 'border-primary ring-1 ring-primary' : 'border-border bg-card'}`}>
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-6 items-center justify-center rounded bg-primary/10 text-xs font-bold text-primary">{c.n}</span>
                <span className="flex-1 truncate font-medium">{c.document}</span>
                {c.relevance != null && <span className="text-xs font-semibold text-success">{Math.round(c.relevance * 100)}%</span>}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{[pages(c), c.heading].filter(Boolean).join(' · ')}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                sim {c.similarity != null ? Number(c.similarity).toFixed(3) : '—'} · coverage {c.keyword_coverage != null ? Number(c.keyword_coverage).toFixed(2) : '—'} · {c.judged_by || ''}
              </p>
              <p className={`mt-2 whitespace-pre-line text-xs ${selected === c.n ? '' : 'line-clamp-4'}`}>{c.content}</p>
            </button>
          ))}
        </div>

        <div className="space-y-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Transcript</p>
          {data.messages.map((m: any) => (
            <div key={m.id} className="dashboard-card">
              <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                {m.role === 'user' ? <User className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
                <span className="font-medium text-foreground">{m.role === 'user' ? 'Teacher' : `Assistant${m.agent && m.agent !== 'coach' ? ` · ${m.agent}` : ''}`}</span>
                {m.verdict && <span className="rounded bg-muted px-1.5 py-0.5">{m.verdict}</span>}
                {m.latencyMs != null && <span>{m.latencyMs} ms</span>}
                {m.model && <span>{m.model}</span>}
                <span className="ml-auto">{new Date(m.createdAt).toLocaleTimeString()}</span>
              </div>
              {m.card && m.agent ? <AgentCard agent={m.agent} card={m.card} chunks={chunks} onCite={setSelected} />
                : m.role === 'assistant' && m.verdict !== 'out_of_context'
                  ? <AnswerText text={m.content} selected={selected} onCite={(n) => setSelected(selected === n ? null : n)} />
                  : <p className="whitespace-pre-wrap text-sm">{m.verdict === 'out_of_context' ? OUT_OF_CONTEXT : m.content}</p>}
              {m.prompt && (
                <div className="mt-3 border-t border-border pt-2">
                  <button className="flex items-center text-xs font-medium text-muted-foreground hover:text-foreground" onClick={() => setOpenPrompt(openPrompt === m.id ? null : m.id)}>
                    <ChevronDown className={`mr-1 h-3 w-3 transition-transform ${openPrompt === m.id ? 'rotate-180' : ''}`} />Prompt sent to the model
                  </button>
                  {openPrompt === m.id && <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded bg-muted p-3 text-xs">{m.prompt}</pre>}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </DashboardLayout>
  );
}
