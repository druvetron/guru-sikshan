import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, FileText, Layers, RefreshCw, Search } from 'lucide-react';
import DashboardLayout from '@/layouts/DashboardLayout';
import { api, type ModuleChunksPage } from '@/services/api';
import { toast } from '@/hooks/use-toast';

const PAGE_SIZE = 50;

const embeddingLabel: Record<string, { text: string; cls: string }> = {
  done: { text: 'Embeddings ready', cls: 'bg-emerald-50 text-emerald-700' },
  in_progress: { text: 'Embedding…', cls: 'bg-amber-50 text-amber-700' },
  pending: { text: 'Embedding queued', cls: 'bg-amber-50 text-amber-700' },
  failed: { text: 'Embedding failed', cls: 'bg-red-50 text-red-700' },
  skipped: { text: 'Keyword search only', cls: 'bg-gray-100 text-gray-600' },
};

function pagesText(start: number | null, end: number | null) {
  if (!start) return null;
  return start === end || !end ? `p. ${start}` : `pp. ${start}–${end}`;
}

function highlight(text: string, q: string) {
  if (!q) return text;
  const parts = text.split(new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'ig'));
  return parts.map((p, i) =>
    p.toLowerCase() === q.toLowerCase() ? <mark key={i} className="bg-yellow-200 rounded px-0.5">{p}</mark> : p,
  );
}

export default function ModuleDetail({ onLogout }: { onLogout: () => void }) {
  const { id = '' } = useParams();
  const [searchParams] = useSearchParams();
  const focusChunk = searchParams.get('chunk') !== null ? Number(searchParams.get('chunk')) : null;

  const [data, setData] = useState<ModuleChunksPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [reindexing, setReindexing] = useState(false);
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [offset, setOffset] = useState(focusChunk !== null ? Math.floor(focusChunk / PAGE_SIZE) * PAGE_SIZE : 0);
  const focusRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      setData(await api.getModuleChunks(id, { q: appliedQuery, limit: PAGE_SIZE, offset }));
    } catch (e: any) {
      toast({ title: 'Could not load chunks', description: e.message, variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  }, [id, appliedQuery, offset]);

  useEffect(() => { load(); }, [load]);

  // While embeddings are being built, refresh the progress every few seconds
  const status = data?.module.embeddingStatus;
  useEffect(() => {
    if (status !== 'pending' && status !== 'in_progress') return;
    const t = setInterval(() => load(true), 5000);
    return () => clearInterval(t);
  }, [status, load]);

  useEffect(() => {
    if (focusRef.current) focusRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [data?.chunks]);

  const reindex = async () => {
    setReindexing(true);
    try {
      const r = await api.reindexModule(id);
      toast({ title: 'Re-indexed', description: `${r.indexing?.chunks ?? 0} chunks created from ${r.indexing?.pages ?? '?'} pages` });
      setOffset(0);
      await load();
    } catch (e: any) {
      toast({ title: 'Re-index failed', description: e.message, variant: 'destructive' });
    } finally {
      setReindexing(false);
    }
  };

  const m = data?.module;
  const total = data?.total ?? 0;
  const embedded = data?.embeddedCount ?? 0;
  const chunkTotal = m?.chunkCount ?? 0;
  const emb = embeddingLabel[m?.embeddingStatus || ''] || null;
  const pageNo = Math.floor(offset / PAGE_SIZE) + 1;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const avgChars = useMemo(() => {
    const c = data?.chunks || [];
    return c.length ? Math.round(c.reduce((s, x) => s + x.charCount, 0) / c.length) : 0;
  }, [data?.chunks]);

  return (
    <DashboardLayout title="Module chunks" subtitle="What retrieval searches when a teacher asks a question" onLogout={onLogout}>
      <Link to="/admin/modules" className="mb-4 inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-900">
        <ArrowLeft className="h-4 w-4" /> Modules
      </Link>

      {/* Module header */}
      <div className="mb-6 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold text-gray-900">{m?.title || (loading ? 'Loading…' : 'Module')}</h2>
            {m?.fileName && (
              <p className="mt-1 flex items-center gap-1.5 text-sm text-gray-500">
                <FileText className="h-4 w-4" /> {m.fileName}
              </p>
            )}
          </div>
          <button
            onClick={reindex}
            disabled={reindexing || !m}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-gray-200 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${reindexing ? 'animate-spin' : ''}`} />
            {reindexing ? 'Re-indexing…' : 'Re-index'}
          </button>
        </div>

        <dl className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div>
            <dt className="text-xs uppercase tracking-wider text-gray-500">Chunks</dt>
            <dd className="text-2xl font-semibold tabular-nums text-gray-900">{chunkTotal}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wider text-gray-500">Pages</dt>
            <dd className="text-2xl font-semibold tabular-nums text-gray-900">{m?.pageCount ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wider text-gray-500">Avg chunk size</dt>
            <dd className="text-2xl font-semibold tabular-nums text-gray-900">{avgChars ? `${avgChars} chars` : '—'}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wider text-gray-500">Embeddings</dt>
            <dd className="mt-1">
              {emb ? <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${emb.cls}`}>{emb.text}</span> : '—'}
              <span className="ml-2 text-sm tabular-nums text-gray-600">{embedded}/{chunkTotal}</span>
            </dd>
          </div>
        </dl>
        {(m?.embeddingStatus === 'in_progress' || m?.embeddingStatus === 'pending') && chunkTotal > 0 && (
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-gray-100">
            <div className="h-full bg-amber-500 transition-all" style={{ width: `${(embedded / chunkTotal) * 100}%` }} />
          </div>
        )}
        {m?.embeddingStatus === 'failed' && m.embeddingError && (
          <p className="mt-3 text-sm text-red-600">{m.embeddingError}</p>
        )}
        {chunkTotal === 0 && !loading && (
          <p className="mt-4 text-sm text-gray-600">
            No chunks yet. Click <b>Re-index</b> to split this module's text into chunks.
          </p>
        )}
        <p className="mt-4 text-xs text-gray-500">
          Chunks are ~1,000 characters with a 150-character overlap. Each one is searched by keywords and by meaning
          (Gemini embeddings) when a teacher reports an issue.
        </p>
      </div>

      {/* Search + paging */}
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <form
          className="flex w-full max-w-md gap-2"
          onSubmit={(e) => { e.preventDefault(); setOffset(0); setAppliedQuery(query.trim()); }}
        >
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find text in chunks"
              className="w-full rounded-lg border border-gray-200 py-2 pl-9 pr-3 text-sm focus:border-primary focus:outline-none"
            />
          </div>
          <button type="submit" className="rounded-lg bg-primary px-3 py-2 text-sm font-medium text-white">Search</button>
        </form>
        <div className="flex items-center gap-2 text-sm text-gray-600">
          <span className="tabular-nums">
            {total === 0 ? '0' : `${offset + 1}–${Math.min(offset + PAGE_SIZE, total)}`} of {total}
            {appliedQuery ? ` matching "${appliedQuery}"` : ''}
          </span>
          <button
            onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            disabled={offset === 0}
            className="rounded-md border border-gray-200 p-1.5 disabled:opacity-40"
            aria-label="Previous page"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="tabular-nums">{pageNo}/{pageCount}</span>
          <button
            onClick={() => setOffset(offset + PAGE_SIZE)}
            disabled={offset + PAGE_SIZE >= total}
            className="rounded-md border border-gray-200 p-1.5 disabled:opacity-40"
            aria-label="Next page"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Chunks */}
      <div className="space-y-3">
        {loading && !data && <p className="text-sm text-gray-500">Loading chunks…</p>}
        {data?.chunks.map((c) => {
          const focused = focusChunk === c.chunkIndex;
          return (
            <div
              key={c.id}
              id={`chunk-${c.chunkIndex}`}
              ref={focused ? focusRef : undefined}
              className={`rounded-xl border bg-white p-4 shadow-sm ${focused ? 'border-primary ring-2 ring-primary/30' : 'border-gray-200'}`}
            >
              <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
                <span className="inline-flex items-center gap-1 rounded-full bg-gray-900 px-2 py-0.5 font-medium text-white">
                  <Layers className="h-3 w-3" /> Chunk #{c.chunkIndex}
                </span>
                {pagesText(c.pageStart, c.pageEnd) && (
                  <span className="rounded-full bg-blue-50 px-2 py-0.5 font-medium text-blue-700">{pagesText(c.pageStart, c.pageEnd)}</span>
                )}
                {c.bookPageStart && (
                  <span className="rounded-full bg-indigo-50 px-2 py-0.5 font-medium text-indigo-700">
                    book p. {c.bookPageStart}{c.bookPageEnd && c.bookPageEnd !== c.bookPageStart ? `-${c.bookPageEnd}` : ''}
                  </span>
                )}
                {c.kind === 'contents' && <span className="rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-700">contents page · not searched</span>}
                <span className="tabular-nums text-gray-500">{c.charCount} chars</span>
                {focused && <span className="font-medium text-primary">Used in the answer</span>}
              </div>
              {c.heading && <p className="mb-1 text-xs font-semibold text-gray-700">{c.heading}</p>}
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-gray-800">{highlight(c.content, appliedQuery)}</p>
            </div>
          );
        })}
      </div>
    </DashboardLayout>
  );
}
