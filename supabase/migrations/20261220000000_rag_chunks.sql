-- ─────────────────────────────────────────────────────────────────────────────
-- RAG: stored chunks for every uploaded module, and the AI answer given for
-- each teacher issue (answer, sources, confidence, retrieval signals).
--
-- Retrieval is hybrid: Postgres full-text search (tsvector) + Gemini
-- embeddings (pgvector, 768 dims, cosine). Both are queried from the AI
-- service through the functions below.
-- ─────────────────────────────────────────────────────────────────────────────

create extension if not exists vector with schema extensions;

-- ── Chunks ───────────────────────────────────────────────────────────────────
create table if not exists public.module_chunks (
  id           uuid primary key default gen_random_uuid(),
  module_id    uuid not null references public.training_modules(id) on delete cascade,
  chunk_index  integer not null,
  content      text not null,
  page_start   integer,
  page_end     integer,
  char_count   integer not null default 0,
  embedding    extensions.vector(768),
  tsv          tsvector generated always as (to_tsvector('english', content)) stored,
  created_at   timestamptz not null default now(),
  unique (module_id, chunk_index)
);

create index if not exists module_chunks_module_idx on public.module_chunks(module_id, chunk_index);
create index if not exists module_chunks_tsv_idx    on public.module_chunks using gin (tsv);
create index if not exists module_chunks_embedding_idx
  on public.module_chunks using hnsw (embedding extensions.vector_cosine_ops);

alter table public.training_modules
  add column if not exists chunk_count     integer not null default 0,
  add column if not exists page_count      integer,
  add column if not exists embedding_model  text,
  add column if not exists embedding_status text,   -- pending | in_progress | done | failed | skipped
  add column if not exists embedding_error  text,
  add column if not exists indexed_at       timestamptz;

-- ── AI answer per issue ──────────────────────────────────────────────────────
create table if not exists public.issue_ai_answers (
  id          uuid primary key default gen_random_uuid(),
  issue_id    uuid not null unique references public.issues(id) on delete cascade,
  question    text not null,
  answer      text not null,
  status      text not null check (status in ('answered', 'insufficient_context', 'error')),
  confidence  numeric(4,3),
  sources     jsonb not null default '[]',   -- chunks used: document, pages, chunk text, scores
  signals     jsonb not null default '{}',   -- retrieval details: method, thresholds, candidates, timing
  model       text,
  created_at  timestamptz not null default now()
);

alter table public.module_chunks    enable row level security;
alter table public.issue_ai_answers enable row level security;

-- ── Search functions (called by the AI service with the service-role key) ───

-- Full-text candidates. `q` is a to_tsquery string built by the AI service,
-- e.g. 'unicef | defin | life | skill'.
-- dropped first so this file can run again after 20261221 changed the return columns
drop function if exists public.search_chunks_text(text, integer);
create or replace function public.search_chunks_text(q text, match_count integer default 40)
returns table (
  id uuid, module_id uuid, chunk_index integer, content text,
  page_start integer, page_end integer, rank real
)
language sql stable
set search_path = public, extensions
as $$
  select c.id, c.module_id, c.chunk_index, c.content, c.page_start, c.page_end,
         ts_rank_cd(c.tsv, to_tsquery('english', q), 32) as rank
  from public.module_chunks c
  where c.tsv @@ to_tsquery('english', q)
  order by rank desc
  limit match_count;
$$;

-- How many chunks contain each term (for IDF weighting), plus the total.
create or replace function public.chunk_term_stats(terms text[])
returns table (term text, df bigint, total bigint)
language sql stable
set search_path = public, extensions
as $$
  select t.term,
         (select count(*) from public.module_chunks c where c.tsv @@ plainto_tsquery('english', t.term)),
         (select count(*) from public.module_chunks)
  from unnest(terms) as t(term);
$$;

-- Nearest chunks by embedding (cosine similarity, 1 = identical).
drop function if exists public.match_chunks_vector(extensions.vector, integer);
create or replace function public.match_chunks_vector(query_embedding extensions.vector(768), match_count integer default 40)
returns table (
  id uuid, module_id uuid, chunk_index integer, content text,
  page_start integer, page_end integer, similarity double precision
)
language sql stable
set search_path = public, extensions
as $$
  select c.id, c.module_id, c.chunk_index, c.content, c.page_start, c.page_end,
         1 - (c.embedding <=> query_embedding) as similarity
  from public.module_chunks c
  where c.embedding is not null
  order by c.embedding <=> query_embedding
  limit match_count;
$$;
