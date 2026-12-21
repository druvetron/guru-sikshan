import { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, Loader2, RefreshCw, Search, XCircle } from 'lucide-react';
import { api, TrainingModule } from '@/services/api';
import { adminApi } from '@/lib/adminApi';
import { AnswerText } from '@/components/AnswerText';
import { toast } from '@/hooks/use-toast';

const STATUS: Record<string, { label: string; cls: string }> = {
  queued: { label: 'Queued', cls: 'bg-gray-100 text-gray-700' },
  processing: { label: 'Processing', cls: 'bg-blue-50 text-blue-700' },
  ready: { label: 'Ready', cls: 'bg-emerald-50 text-emerald-700' },
  failed: { label: 'Failed', cls: 'bg-red-50 text-red-700' },
};

function list(pages?: number[]) {
  if (!pages?.length) return '';
  return pages.length > 12 ? `${pages.slice(0, 12).join(', ')} … (+${pages.length - 12})` : pages.join(', ');
}

/** Ingestion status, the per-PDF report, and a Re-index button for one book. */
export function IngestionStatus({ module, onReindexed }: { module: TrainingModule; onReindexed: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const status = module.ingestionStatus || (module.chunkCount ? 'ready' : null);
  const r = module.ingestionReport || {};
  const problems = (r.empty_pages?.length || 0) + (r.garbled_pages?.length || 0) + (r.duplicate_of ? 1 : 0) + (r.warnings?.length || 0);
  const embedding = module.embeddingStatus;

  const reindex = async () => {
    if (!confirm('Re-read this book and rebuild its chunks? Teachers keep getting answers from the current chunks until the new ones are ready.')) return;
    setBusy(true);
    try {
      await api.reindexModule(module.id);
      toast({ title: 'Re-index started', description: 'This runs in the background.' });
      onReindexed();
    } catch (e: any) {
      toast({ title: 'Could not re-index', description: e.message, variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  if (!status) return null;
  const s = STATUS[status] || STATUS.queued;
  return (
    <div className="mt-3 rounded-lg border border-gray-100 bg-gray-50/60 p-2.5 text-xs">
      <div className="flex items-center gap-2">
        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ${s.cls}`}>
          {(status === 'queued' || status === 'processing') && <Loader2 className="h-3 w-3 animate-spin" />}
          {status === 'ready' && <CheckCircle2 className="h-3 w-3" />}
          {status === 'failed' && <XCircle className="h-3 w-3" />}
          {s.label}
        </span>
        {status === 'ready' && embedding && embedding !== 'done' && (
          <span className={module.embeddingError ? 'text-amber-700' : 'text-gray-500'} title={module.embeddingError || undefined}>
            {embedding === 'pending' || embedding === 'in_progress'
              ? (module.embeddingError ? 'meaning search: waiting for Gemini quota' : 'meaning search: building…')
              : embedding === 'skipped' ? 'keyword search only' : `embeddings ${embedding}`}
          </span>
        )}
        {problems > 0 && status === 'ready' && (
          <span className="inline-flex items-center gap-1 text-amber-700"><AlertTriangle className="h-3 w-3" />{problems} note{problems === 1 ? '' : 's'}</span>
        )}
        <div className="ml-auto flex items-center gap-1">
          {(r.pages || r.error) && (
            <button className="inline-flex items-center text-gray-500 hover:text-gray-800" onClick={() => setOpen(!open)} aria-expanded={open}>
              Report<ChevronDown className={`ml-0.5 h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`} />
            </button>
          )}
          <button onClick={reindex} disabled={busy || status === 'processing' || status === 'queued'}
            className="ml-2 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-gray-600 hover:bg-white disabled:opacity-40" title="Re-index">
            <RefreshCw className={`h-3 w-3 ${busy ? 'animate-spin' : ''}`} />Re-index
          </button>
        </div>
      </div>
      {open && (
        <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-gray-600">
          {r.error && <><dt className="col-span-2 font-medium text-red-700">Error: {r.error}</dt><dd className="col-span-2 text-gray-500">The previous chunks were kept.</dd></>}
          {r.pages != null && <><dt>Pages</dt><dd>{r.pages}</dd></>}
          {r.chunks != null && <><dt>Chunks</dt><dd>{r.content_chunks ?? r.chunks}{r.contents_chunks ? ` (+${r.contents_chunks} contents pages, not searched)` : ''}</dd></>}
          {r.book_page_numbers != null && <><dt>Printed page numbers</dt><dd>{r.book_page_numbers ? 'found' : 'not found (PDF pages used)'}</dd></>}
          <dt>Empty pages</dt><dd>{list(r.empty_pages) || 'none'}</dd>
          <dt>Garbled pages</dt><dd>{list(r.garbled_pages) || 'none'}</dd>
          {r.ocr_pages && r.ocr_pages.length > 0 && <><dt>Read by OCR</dt><dd>{list(r.ocr_pages)}</dd></>}
          {r.duplicate_of && <><dt className="text-amber-700">Duplicate</dt><dd className="text-amber-700">Same file as another book</dd></>}
          {r.seconds != null && <><dt>Took</dt><dd>{r.seconds}s</dd></>}
          {r.warnings?.map((w, i) => <dd key={i} className="col-span-2 text-amber-700">{w}</dd>)}
        </dl>
      )}
    </div>
  );
}

/** Ask a question the way a teacher would and see the top chunks with scores. */
export function RetrievalTestBox() {
  const [q, setQ] = useState('');
  const [withAnswer, setWithAnswer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<any>(null);

  const run = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!q.trim()) return;
    setBusy(true);
    try {
      setRes(await adminApi.retrieve(q.trim(), withAnswer));
    } catch (err: any) {
      toast({ title: 'Test failed', description: err.message, variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <form onSubmit={run} className="flex flex-col gap-2 md:flex-row md:items-center">
        <div className="flex-1">
          <p className="mb-1 text-sm font-semibold text-gray-900">Retrieval test</p>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask like a teacher would, e.g. How do I help students make decisions?"
            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30" />
        </div>
        <label className="flex items-center gap-2 text-sm text-gray-600 md:mt-6">
          <input type="checkbox" checked={withAnswer} onChange={(e) => setWithAnswer(e.target.checked)} />Write the answer too
        </label>
        <button type="submit" disabled={busy || !q.trim()}
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white disabled:opacity-50 md:mt-6">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}Test
        </button>
      </form>
      {res && (
        <div className="mt-4 space-y-3">
          <p className="text-sm">
            <span className={`mr-2 rounded-full px-2 py-0.5 text-xs font-medium ${res.status === 'answered' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
              {res.status === 'answered' ? 'Would answer' : 'Would say: not in the library'}
            </span>
            confidence {res.confidence != null ? Number(res.confidence).toFixed(2) : '—'} ({res.confidence_label})
            {res.source?.document && <span className="text-gray-500"> · source bar: {res.source.document}, {res.source.pages}</span>}
          </p>
          <ol className="grid gap-2 md:grid-cols-3">
            {(res.chunks || []).slice(0, 3).map((c: any, i: number) => (
              <li key={c.chunk_id || i} className="rounded-lg border border-gray-200 p-3 text-xs">
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded bg-primary/10 font-bold text-primary">{c.n || i + 1}</span>
                  <span className="flex-1 truncate font-medium text-gray-900">{c.document}</span>
                  {c.relevance != null && <span className="font-semibold text-emerald-700">{Math.round(c.relevance * 100)}%</span>}
                </div>
                <p className="mt-1 text-gray-500">
                  {c.book_page_start ? `book p. ${c.book_page_start}` : c.page_start ? `PDF p. ${c.page_start}` : ''}{c.heading ? ` · ${c.heading}` : ''}
                </p>
                <p className="mt-1 text-gray-500">
                  sim {c.similarity != null ? Number(c.similarity).toFixed(3) : '—'} · coverage {c.keyword_coverage != null ? Number(c.keyword_coverage).toFixed(2) : '—'}
                  {c.matched_terms?.length ? ` · ${c.matched_terms.slice(0, 5).join(', ')}` : ''}
                </p>
                <p className="mt-2 line-clamp-5 whitespace-pre-line text-gray-700">{c.content}</p>
              </li>
            ))}
          </ol>
          {res.answer && <div className="rounded-lg bg-gray-50 p-3"><AnswerText text={res.answer} /></div>}
        </div>
      )}
    </div>
  );
}
