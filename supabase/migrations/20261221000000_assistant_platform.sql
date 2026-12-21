-- ─────────────────────────────────────────────────────────────────────────────
-- Guru Sikshan Assistant: everything the roadmap adds on top of the RAG tables.
--
--   Phase 1  auth_refresh_tokens, teachers.is_active / consent / last_login
--   Phase 2  module_chunks headings + book pages + kind, ingestion_jobs,
--            rag_interactions, replace_module_chunks() (re-index never leaves
--            a book empty)
--   Phase 3  assistant_sessions, assistant_messages
--   Phase 4  agent_runs, mentor_tickets
--   Phase 5  golden_questions, eval_runs
--   Phase 6  pd_goals, cpd_log, certificates
--   Phase 7  llm_usage (daily Gemini budget), purge_old_sessions() (retention)
--
-- Safe to run more than once. Every table has RLS on and no policies: only the
-- backend and AI service (service-role key) read and write them.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── Phase 1: accounts and tokens ─────────────────────────────────────────────
alter table public.teachers
  add column if not exists is_active  boolean not null default true,
  add column if not exists last_login timestamptz,
  add column if not exists consent_at timestamptz;

-- Long-lived refresh tokens (only a SHA-256 hash is stored). Access tokens are
-- short; revoking a user's refresh tokens signs them out everywhere.
create table if not exists public.auth_refresh_tokens (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null,
  role        text not null check (role in ('teacher', 'admin', 'super_admin')),
  token_hash  text not null unique,
  expires_at  timestamptz not null,
  revoked_at  timestamptz,
  replaced_by uuid,
  user_agent  text,
  ip          text,
  created_at  timestamptz not null default now()
);
create index if not exists auth_refresh_tokens_user_idx on public.auth_refresh_tokens(user_id);

-- ── Phase 2: library ─────────────────────────────────────────────────────────
alter table public.module_chunks
  add column if not exists heading         text,
  add column if not exists book_page_start integer,
  add column if not exists book_page_end   integer,
  add column if not exists kind            text not null default 'content';

alter table public.training_modules
  add column if not exists file_hash        text,
  add column if not exists ingestion_status text,     -- queued | processing | ready | failed
  add column if not exists ingestion_report jsonb not null default '{}'::jsonb;
create index if not exists training_modules_file_hash_idx on public.training_modules(file_hash);

create table if not exists public.ingestion_jobs (
  id            uuid primary key default gen_random_uuid(),
  module_id     uuid not null references public.training_modules(id) on delete cascade,
  status        text not null default 'queued'
                check (status in ('queued', 'processing', 'ready', 'failed')),
  stage         text,                       -- downloading | extracting | ocr | chunking | embedding
  file_hash     text,
  pages         integer,
  chunks        integer,
  empty_pages   integer[] not null default '{}',   -- no text even after OCR
  ocr_pages     integer[] not null default '{}',   -- text came from OCR
  garbled_pages integer[] not null default '{}',   -- text layer looks broken (legacy fonts)
  duplicate_of  uuid references public.training_modules(id) on delete set null,
  warnings      jsonb not null default '[]'::jsonb,
  error         text,
  started_at    timestamptz,
  finished_at   timestamptz,
  created_at    timestamptz not null default now()
);
create index if not exists ingestion_jobs_module_idx on public.ingestion_jobs(module_id, created_at desc);

-- One row per retrieval, wherever it came from.
create table if not exists public.rag_interactions (
  id          uuid primary key default gen_random_uuid(),
  source      text not null,          -- issue | assistant | followup | agent | admin_test | eval | lesson
  session_id  uuid,
  issue_id    uuid,
  teacher_id  uuid,
  question    text not null,
  chunks      jsonb not null default '[]'::jsonb,  -- snapshot with scores
  answer      text,
  verdict     text,                   -- answered | insufficient_context | out_of_context | error
  prompt      text,
  model       text,
  signals     jsonb not null default '{}'::jsonb,
  latency_ms  integer,
  created_at  timestamptz not null default now()
);
create index if not exists rag_interactions_created_idx on public.rag_interactions(created_at desc);
create index if not exists rag_interactions_verdict_idx on public.rag_interactions(verdict);

-- Search functions now also return the heading and book pages, and skip
-- table-of-contents chunks. Return types change, so drop first.
drop function if exists public.search_chunks_text(text, integer);
create function public.search_chunks_text(q text, match_count integer default 40)
returns table (
  id uuid, module_id uuid, chunk_index integer, content text,
  page_start integer, page_end integer, heading text,
  book_page_start integer, book_page_end integer, kind text, rank real
)
language sql stable
set search_path = public, extensions
as $$
  select c.id, c.module_id, c.chunk_index, c.content, c.page_start, c.page_end, c.heading,
         c.book_page_start, c.book_page_end, c.kind,
         ts_rank_cd(c.tsv, to_tsquery('english', q), 32) as rank
  from public.module_chunks c
  where c.tsv @@ to_tsquery('english', q) and c.kind = 'content'
  order by rank desc
  limit match_count;
$$;

drop function if exists public.match_chunks_vector(extensions.vector, integer);
create function public.match_chunks_vector(query_embedding extensions.vector(768), match_count integer default 40)
returns table (
  id uuid, module_id uuid, chunk_index integer, content text,
  page_start integer, page_end integer, heading text,
  book_page_start integer, book_page_end integer, kind text, similarity double precision
)
language sql stable
set search_path = public, extensions
as $$
  select c.id, c.module_id, c.chunk_index, c.content, c.page_start, c.page_end, c.heading,
         c.book_page_start, c.book_page_end, c.kind,
         1 - (c.embedding <=> query_embedding) as similarity
  from public.module_chunks c
  where c.embedding is not null and c.kind = 'content'
  order by c.embedding <=> query_embedding
  limit match_count;
$$;

-- Swap a module's chunks in one transaction: if anything fails the old chunks
-- stay. Embeddings of chunks whose text did not change are kept.
create or replace function public.replace_module_chunks(p_module_id uuid, p_chunks jsonb)
returns integer
language plpgsql
set search_path = public, extensions
as $$
declare
  n integer;
begin
  create temp table _old_embeddings on commit drop as
    select md5(content) as h, embedding from public.module_chunks
    where module_id = p_module_id and embedding is not null;

  delete from public.module_chunks where module_id = p_module_id;

  insert into public.module_chunks
    (module_id, chunk_index, content, page_start, page_end, char_count,
     heading, book_page_start, book_page_end, kind)
  select p_module_id, r.chunk_index, r.content, r.page_start, r.page_end, r.char_count,
         r.heading, r.book_page_start, r.book_page_end, coalesce(r.kind, 'content')
  from jsonb_to_recordset(p_chunks) as r(
    chunk_index integer, content text, page_start integer, page_end integer, char_count integer,
    heading text, book_page_start integer, book_page_end integer, kind text);
  get diagnostics n = row_count;

  update public.module_chunks c set embedding = o.embedding
  from (select distinct on (h) h, embedding from _old_embeddings) o
  where c.module_id = p_module_id and md5(c.content) = o.h;

  return n;
end;
$$;

-- ── Phase 3: assistant sessions ──────────────────────────────────────────────
create table if not exists public.assistant_sessions (
  id                uuid primary key default gen_random_uuid(),
  teacher_id        uuid not null references public.teachers(id) on delete cascade,
  issue_id          uuid references public.issues(id) on delete set null,
  question          text not null,
  status            text not null default 'open' check (status in ('open', 'closed')),
  verdict           text not null default 'answered'
                    check (verdict in ('answered', 'insufficient_context', 'error')),
  pinned_chunks     jsonb not null default '[]'::jsonb,  -- snapshot: survives a book being replaced
  source            jsonb not null default '{}'::jsonb,  -- book, pages, heading of the best chunk
  confidence        numeric(4,3),
  signals           jsonb not null default '{}'::jsonb,
  helpful           boolean,
  resolved          boolean not null default false,
  note              text,
  reflection        text,
  active_seconds    integer not null default 0,
  parent_session_id uuid references public.assistant_sessions(id) on delete set null,
  started_at        timestamptz not null default now(),
  last_activity_at  timestamptz not null default now(),
  ended_at          timestamptz
);
create index if not exists assistant_sessions_teacher_idx on public.assistant_sessions(teacher_id, started_at desc);
create index if not exists assistant_sessions_started_idx on public.assistant_sessions(started_at desc);

create table if not exists public.assistant_messages (
  id          uuid primary key default gen_random_uuid(),
  session_id  uuid not null references public.assistant_sessions(id) on delete cascade,
  role        text not null check (role in ('user', 'assistant')),
  content     text not null,
  verdict     text check (verdict in ('answered', 'out_of_context', 'insufficient_context', 'error')),
  cited       integer[] not null default '{}',   -- pinned chunk numbers the answer used
  agent       text,                              -- coach | lesson_plan | worksheet | translator | escalation
  card        jsonb,                             -- structured agent output (plan, worksheet)
  prompt      text,
  model       text,
  latency_ms  integer,
  created_at  timestamptz not null default now()
);
create index if not exists assistant_messages_session_idx on public.assistant_messages(session_id, created_at);

-- ── Phase 4: agents ──────────────────────────────────────────────────────────
create table if not exists public.agent_runs (
  id          uuid primary key default gen_random_uuid(),
  session_id  uuid references public.assistant_sessions(id) on delete cascade,
  agent       text not null,
  routed_by   text not null default 'button',   -- button | router
  input       text,
  output      jsonb not null default '{}'::jsonb,
  chunks_used integer[] not null default '{}',
  status      text not null default 'ok' check (status in ('ok', 'declined', 'error')),
  latency_ms  integer,
  created_at  timestamptz not null default now()
);
create index if not exists agent_runs_session_idx on public.agent_runs(session_id, created_at);

create table if not exists public.mentor_tickets (
  id                uuid primary key default gen_random_uuid(),
  session_id        uuid references public.assistant_sessions(id) on delete set null,
  teacher_id        uuid not null references public.teachers(id) on delete cascade,
  reason            text,
  transcript        jsonb not null default '[]'::jsonb,
  status            text not null default 'open' check (status in ('open', 'in_progress', 'resolved')),
  assignee_admin_id uuid references public.admins(id) on delete set null,
  admin_note        text,
  due_at            timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  resolved_at       timestamptz
);
create index if not exists mentor_tickets_status_idx on public.mentor_tickets(status, created_at desc);

-- ── Phase 5: evaluation ──────────────────────────────────────────────────────
create table if not exists public.golden_questions (
  id                  uuid primary key default gen_random_uuid(),
  question            text not null,
  kind                text not null default 'in_scope' check (kind in ('in_scope', 'out_of_scope')),
  expected_module_id  uuid references public.training_modules(id) on delete set null,
  expected_page_start integer,
  expected_page_end   integer,
  notes               text,
  active              boolean not null default true,
  created_at          timestamptz not null default now()
);

create table if not exists public.eval_runs (
  id          uuid primary key default gen_random_uuid(),
  started_by  uuid references public.admins(id) on delete set null,
  status      text not null default 'running' check (status in ('running', 'done', 'failed')),
  with_answers boolean not null default false,
  metrics     jsonb not null default '{}'::jsonb,
  results     jsonb not null default '[]'::jsonb,
  error       text,
  created_at  timestamptz not null default now(),
  finished_at timestamptz
);

-- ── Phase 6: PD platform ─────────────────────────────────────────────────────
create table if not exists public.pd_goals (
  id              uuid primary key default gen_random_uuid(),
  teacher_id      uuid not null references public.teachers(id) on delete cascade,
  competency_area text not null,
  goal            text not null,
  target_date     date,
  status          text not null default 'active' check (status in ('active', 'achieved', 'dropped')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists pd_goals_teacher_idx on public.pd_goals(teacher_id);

-- Counted CPD time. Only active time is counted (see backend cpd.ts).
create table if not exists public.cpd_log (
  id            uuid primary key default gen_random_uuid(),
  teacher_id    uuid not null references public.teachers(id) on delete cascade,
  source        text not null check (source in ('session', 'training', 'manual')),
  ref_id        uuid,
  minutes       integer not null check (minutes >= 0),
  activity_date date not null default current_date,
  description   text,
  created_at    timestamptz not null default now(),
  unique (source, ref_id)
);
create index if not exists cpd_log_teacher_idx on public.cpd_log(teacher_id, activity_date);

create table if not exists public.certificates (
  id           uuid primary key default gen_random_uuid(),
  teacher_id   uuid not null references public.teachers(id) on delete cascade,
  code         text not null unique,
  title        text not null,
  hours        numeric(6,2) not null,
  period_start date not null,
  period_end   date not null,
  revoked      boolean not null default false,
  issued_at    timestamptz not null default now()
);

-- ── Phase 7: operations ──────────────────────────────────────────────────────
create table if not exists public.llm_usage (
  day          date primary key default current_date,
  calls        integer not null default 0,
  embed_calls  integer not null default 0
);

-- Atomically count one Gemini call; returns today's total for that kind.
create or replace function public.bump_llm_usage(p_kind text default 'calls')
returns integer
language plpgsql
set search_path = public
as $$
declare
  total integer;
begin
  insert into public.llm_usage(day) values (current_date) on conflict (day) do nothing;
  if p_kind = 'embed' then
    update public.llm_usage set embed_calls = embed_calls + 1 where day = current_date returning embed_calls into total;
  else
    update public.llm_usage set calls = calls + 1 where day = current_date returning calls into total;
  end if;
  return total;
end;
$$;

-- Data retention: remove assistant sessions (and their messages, agent runs)
-- and retrieval logs older than N days. Called daily by the backend.
create or replace function public.purge_old_sessions(retention_days integer)
returns integer
language plpgsql
set search_path = public
as $$
declare
  n integer;
begin
  delete from public.assistant_sessions
  where coalesce(ended_at, last_activity_at) < now() - make_interval(days => retention_days);
  get diagnostics n = row_count;
  delete from public.rag_interactions where created_at < now() - make_interval(days => retention_days);
  delete from public.auth_refresh_tokens where expires_at < now() - interval '1 day';
  return n;
end;
$$;

-- ── RLS: service role only ───────────────────────────────────────────────────
alter table public.auth_refresh_tokens enable row level security;
alter table public.ingestion_jobs      enable row level security;
alter table public.rag_interactions    enable row level security;
alter table public.assistant_sessions  enable row level security;
alter table public.assistant_messages  enable row level security;
alter table public.agent_runs          enable row level security;
alter table public.mentor_tickets      enable row level security;
alter table public.golden_questions    enable row level security;
alter table public.eval_runs           enable row level security;
alter table public.pd_goals            enable row level security;
alter table public.cpd_log             enable row level security;
alter table public.certificates        enable row level security;
alter table public.llm_usage           enable row level security;

-- Functions are for the service role only.
revoke execute on function public.replace_module_chunks(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.bump_llm_usage(text) from public, anon, authenticated;
revoke execute on function public.purge_old_sessions(integer) from public, anon, authenticated;

notify pgrst, 'reload schema';
