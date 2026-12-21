import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowLeft, BookOpen, CheckCircle2, ChevronDown, ChevronUp, ExternalLink, Gauge, RefreshCw, XCircle,
} from 'lucide-react';
import DashboardLayout from '@/layouts/DashboardLayout';
import { api, type AnswerSource, type IssueAiAnswer, type Issue } from '@/services/api';
import { toast } from '@/hooks/use-toast';

const statusBadge = {
  answered: { text: 'Answered from modules', cls: 'bg-emerald-50 text-emerald-700', Icon: CheckCircle2 },
  insufficient_context: { text: 'Not enough information', cls: 'bg-amber-50 text-amber-700', Icon: AlertTriangle },
  error: { text: 'Error', cls: 'bg-red-50 text-red-700', Icon: XCircle },
} as const;

const confidenceCls: Record<string, string> = {
  high: 'bg-emerald-500', medium: 'bg-amber-500', low: 'bg-red-500', none: 'bg-gray-300',
};

function pagesText(start: number | null, end: number | null) {
  if (!start) return null;
  return start === end || !end ? `page ${start}` : `pages ${start}–${end}`;
}

function fmt(n: number | null | undefined, digits = 3) {
  return n === null || n === undefined ? '—' : Number(n).toFixed(digits);
}

/** Render "[1]" / "[2][3]" citations in the answer as links to the source cards */
function AnswerText({ text, count }: { text: string; count: number }) {
  const parts = text.split(/(\[\d+\])/g);
  return (
    <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-gray-900">
      {parts.map((p, i) => {
        const m = p.match(/^\[(\d+)\]$/);
        if (m && Number(m[1]) <= count) {
          return (
            <a key={i} href={`#source-${m[1]}`} className="mx-0.5 rounded bg-primary/10 px-1 text-xs font-semibold text-primary align-super hover:bg-primary/20">
              {m[1]}
            </a>
          );
        }
        return p;
      })}
    </p>
  );
}

function SourceCard({ s, cited }: { s: AnswerSource; cited: boolean }) {
  const [open, setOpen] = useState(s.n === 1);
  return (
    <div id={`source-${s.n}`} className="scroll-mt-24 rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-primary text-xs font-bold text-white">{s.n}</span>
            <h4 className="truncate font-semibold text-gray-900">{s.document}</h4>
            {!cited && <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-500">retrieved, not cited</span>}
          </div>
          <p className="mt-1 text-sm text-gray-500">
            {s.file_name ? `${s.file_name} · ` : ''}Chunk #{s.chunk_index}{pagesText(s.page_start, s.page_end) ? ` · ${pagesText(s.page_start, s.page_end)}` : ''}
          </p>
        </div>
        <Link
          to={`/admin/modules/${s.module_id}?chunk=${s.chunk_index}`}
          className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
        >
          Open in module <ExternalLink className="h-3.5 w-3.5" />
        </Link>
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
        <div><dt className="text-xs text-gray-500">Similarity</dt><dd className="font-medium tabular-nums">{fmt(s.similarity)}</dd></div>
        <div><dt className="text-xs text-gray-500">Keyword coverage</dt><dd className="font-medium tabular-nums">{s.keyword_coverage !== null ? `${Math.round((s.keyword_coverage || 0) * 100)}%` : '—'}</dd></div>
        <div><dt className="text-xs text-gray-500">Rank (meaning / keywords)</dt><dd className="font-medium tabular-nums">{s.vector_rank ?? '—'} / {s.text_rank ?? '—'}</dd></div>
        <div><dt className="text-xs text-gray-500">Fused score (RRF)</dt><dd className="font-medium tabular-nums">{fmt(s.rrf_score, 4)}</dd></div>
      </dl>
      {s.matched_terms?.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {s.matched_terms.map((t) => (
            <span key={t} className="rounded-full bg-blue-50 px-2 py-0.5 text-xs text-blue-700">{t}</span>
          ))}
        </div>
      )}

      <button onClick={() => setOpen(!open)} className="mt-3 inline-flex items-center gap-1 text-sm text-gray-600 hover:text-gray-900">
        {open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />} {open ? 'Hide' : 'Show'} chunk text
      </button>
      {open && (
        <p className="mt-2 whitespace-pre-wrap rounded-lg bg-gray-50 p-3 text-sm leading-relaxed text-gray-800">{s.content}</p>
      )}
    </div>
  );
}

function Signal({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div>
      <dt className="text-xs text-gray-500">{label}</dt>
      <dd className="font-medium tabular-nums text-gray-900">{value}</dd>
      {hint && <p className="text-xs text-gray-400">{hint}</p>}
    </div>
  );
}

export default function IssueDetail({ onLogout }: { onLogout: () => void }) {
  const { id = '' } = useParams();
  const [data, setData] = useState<IssueAiAnswer | null>(null);
  const [loading, setLoading] = useState(true);
  const [regenerating, setRegenerating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api.getIssueAiAnswer(id));
    } catch (e: any) {
      toast({ title: 'Could not load issue', description: e.message, variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  const regenerate = async () => {
    setRegenerating(true);
    try {
      await api.regenerateIssueAiAnswer(id);
      await load();
      toast({ title: 'Answer regenerated' });
    } catch (e: any) {
      toast({ title: 'Regenerate failed', description: e.message, variant: 'destructive' });
    } finally {
      setRegenerating(false);
    }
  };

  const changeStatus = async (status: Issue['status']) => {
    try {
      await api.updateIssueStatus(id, status);
      setData((d) => (d ? { ...d, issue: { ...d.issue, status } } : d));
      toast({ title: 'Status updated' });
    } catch {
      toast({ title: 'Failed to update status', variant: 'destructive' });
    }
  };

  const issue = data?.issue;
  const a = data?.aiAnswer;
  const sig = a?.signals || {};
  const badge = a ? statusBadge[a.status] : null;
  const label: string = sig.confidence_label || 'none';
  const cited: number[] = sig.cited_sources || [];
  const timings: Record<string, number> = sig.timings_ms || {};

  return (
    <DashboardLayout title="Issue" subtitle="Teacher question, AI answer and the evidence behind it" onLogout={onLogout}>
      <Link to="/admin/issues" className="mb-4 inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-900">
        <ArrowLeft className="h-4 w-4" /> Issues
      </Link>

      {loading && !data && <p className="text-sm text-gray-500">Loading…</p>}

      {issue && (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            {/* Question */}
            <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
              <p className="text-xs uppercase tracking-wider text-gray-500">Teacher asked</p>
              <p className="mt-2 text-lg font-medium text-gray-900">{issue.description}</p>
              <p className="mt-3 text-sm text-gray-500">
                {issue.teacherName || 'Teacher'}{issue.cluster ? ` · ${issue.cluster}` : ''} · <span className="capitalize">{issue.category}</span> · {new Date(issue.createdAt).toLocaleString()}
              </p>
            </section>

            {/* 1. Synthesized answer */}
            <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-base font-semibold text-gray-900">1. Synthesized answer</h3>
                <div className="flex items-center gap-2">
                  {badge && (
                    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${badge.cls}`}>
                      <badge.Icon className="h-3.5 w-3.5" /> {badge.text}
                    </span>
                  )}
                  <button
                    onClick={regenerate}
                    disabled={regenerating}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${regenerating ? 'animate-spin' : ''}`} /> {regenerating ? 'Working…' : 'Regenerate'}
                  </button>
                </div>
              </div>
              {a ? (
                <>
                  <AnswerText text={a.answer} count={a.sources.length} />
                  {a.status === 'insufficient_context' && (
                    <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
                      {sig.rejected_by_model
                        ? 'Chunks passed the similarity threshold, but the model found they do not answer the question, so no sources are shown.'
                        : `No chunk passed the relevance threshold${sig.best_rejected_similarity != null ? ` (closest chunk scored ${fmt(sig.best_rejected_similarity)}; needs ${fmt(sig.similarity_threshold, 2)}, or ${fmt(sig.similarity_min_with_keywords, 2)} with matching key terms)` : ''}, so no sources are returned.`}
                    </p>
                  )}
                </>
              ) : (
                <p className="text-sm text-gray-500">No AI answer was stored for this issue (it was reported before RAG answers existed). Click Regenerate.</p>
              )}
            </section>

            {/* 2. Sources */}
            <section>
              <h3 className="mb-3 text-base font-semibold text-gray-900">
                2. Source attributions <span className="font-normal text-gray-500">({a?.sources.length ?? 0} chunks)</span>
              </h3>
              {a && a.sources.length > 0 ? (
                <div className="space-y-3">
                  {a.sources.map((s) => <SourceCard key={s.chunk_id} s={s} cited={cited.length === 0 || cited.includes(s.n)} />)}
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-gray-300 bg-white p-6 text-center text-sm text-gray-500">
                  No relevant chunk in the uploaded modules.
                </div>
              )}
            </section>
          </div>

          {/* 3. Confidence & signals */}
          <aside className="space-y-6">
            <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
              <h3 className="mb-4 flex items-center gap-2 text-base font-semibold text-gray-900">
                <Gauge className="h-4 w-4" /> 3. Confidence & retrieval signals
              </h3>
              <div className="mb-1 flex items-baseline justify-between">
                <span className="text-3xl font-semibold tabular-nums text-gray-900">{a?.confidence != null ? `${Math.round(Number(a.confidence) * 100)}%` : '—'}</span>
                <span className="text-sm font-medium capitalize text-gray-600">{label}</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-gray-100">
                <div className={`h-full ${confidenceCls[label] || 'bg-gray-300'}`} style={{ width: `${Math.round(Number(a?.confidence || 0) * 100)}%` }} />
              </div>
              <p className="mt-2 text-xs text-gray-500">75% from the top chunk's similarity, 25% from how many of the question's key terms it contains.</p>

              <dl className="mt-5 grid grid-cols-2 gap-4 text-sm">
                <Signal label="Method" value={sig.method === 'hybrid' ? 'Hybrid (meaning + keywords)' : sig.method === 'keyword' ? 'Keywords only' : '—'} />
                <Signal
                  label="Top similarity"
                  value={fmt(sig.top_similarity)}
                  hint={sig.similarity_threshold != null
                    ? `relevant if ≥ ${fmt(sig.similarity_threshold, 2)}, or ≥ ${fmt(sig.similarity_min_with_keywords, 2)} with ${Math.round((sig.keyword_coverage_with_min ?? 0) * 100)}% key terms`
                    : undefined}
                />
                <Signal label="Chunks considered" value={sig.candidates_considered ?? '—'} />
                <Signal label="Passed threshold" value={sig.chunks_passed_threshold ?? '—'} hint={`top ${sig.top_k ?? 3} kept`} />
                <Signal label="Best rejected" value={fmt(sig.best_rejected_similarity)} hint={sig.contents_pages_skipped ? `${sig.contents_pages_skipped} contents-page chunks skipped` : undefined} />
                <Signal label="Cited in answer" value={cited.length ? cited.map((n) => `[${n}]`).join(' ') : '—'} />
                <Signal label="Retrieval time" value={timings.total_ms != null ? `${timings.total_ms} ms` : '—'} />
                <Signal label="Answer time" value={sig.synthesis_ms != null ? `${sig.synthesis_ms} ms` : '—'} />
              </dl>

              {sig.query_terms?.length > 0 && (
                <div className="mt-5">
                  <p className="mb-1.5 text-xs text-gray-500">Query terms (weight)</p>
                  <div className="flex flex-wrap gap-1.5">
                    {sig.query_terms.map((t: string) => (
                      <span key={t} className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-700">
                        {t} <span className="tabular-nums text-gray-400">{fmt(sig.term_idf?.[t], 1)}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <p className="mt-5 text-xs text-gray-400">
                Answer model: {a?.model || '—'} · Embeddings: {sig.embedding_model || '—'}
              </p>
              {sig.error && <p className="mt-2 text-xs text-red-600">{sig.error}</p>}
            </section>

            <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
              <h3 className="mb-3 flex items-center gap-2 text-base font-semibold text-gray-900"><BookOpen className="h-4 w-4" /> Training</h3>
              {data?.training ? (
                <p className="text-sm text-gray-700">
                  <b>{data.training.title}</b> assigned
                  {data.training.assignedBy === 'rag' ? ' (the module the answer came from)' : data.training.assignedBy === 'keyword_mapping' ? ' (matched from issue keywords)' : ''}.
                </p>
              ) : (
                <p className="text-sm text-gray-500">No training assigned: nothing in the modules matched this issue.</p>
              )}
              <label className="mt-4 block text-xs text-gray-500">Issue status</label>
              <select
                value={issue.status}
                onChange={(e) => changeStatus(e.target.value as Issue['status'])}
                className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm"
              >
                <option value="pending">Pending</option>
                <option value="reviewed">Reviewed</option>
                <option value="training_assigned">Training assigned</option>
                <option value="resolved">Resolved</option>
              </select>
            </section>
          </aside>
        </div>
      )}
    </DashboardLayout>
  );
}
