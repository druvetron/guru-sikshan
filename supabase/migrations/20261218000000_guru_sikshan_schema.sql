-- Guru-Sikshan schema (merged: teacher app + june13 admin side, no RAGFlow)
--
-- All app access goes through backend-api / ai-personalization with the
-- service-role key, so RLS is enabled with NO policies: anon/browser keys
-- cannot read or write any of these tables.
--
-- Safe to re-run: everything uses IF NOT EXISTS.

create extension if not exists pgcrypto;

-- ── updated_at helper ─────────────────────────────────────────────────────
create or replace function public.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ── Admins (dashboard users) ──────────────────────────────────────────────
create table if not exists public.admins (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  email         text not null unique,
  password_hash text not null,
  role          text not null default 'admin' check (role in ('super_admin', 'admin')),
  permissions   jsonb not null default '[]'::jsonb,
  is_active     boolean not null default true,
  last_login    timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists public.admin_activity_logs (
  id          uuid primary key default gen_random_uuid(),
  admin_id    uuid references public.admins(id) on delete cascade,
  action      text not null,
  details     jsonb,
  ip_address  text,
  created_at  timestamptz not null default now()
);
create index if not exists admin_activity_logs_admin_idx on public.admin_activity_logs(admin_id, created_at desc);

-- ── Teachers ──────────────────────────────────────────────────────────────
create table if not exists public.teachers (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  email         text not null unique,
  employee_id   text unique,
  cluster       text,
  password_hash text,
  phone         text,
  school        text,
  subject       text,
  experience    integer,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists teachers_cluster_idx on public.teachers(cluster);

-- ── Teacher-reported issues (was `feedback` in the old teacher app) ──────
create table if not exists public.issues (
  id            uuid primary key default gen_random_uuid(),
  teacher_id    uuid not null references public.teachers(id) on delete cascade,
  cluster       text,
  category      text not null default 'other'
                check (category in ('academic','infrastructure','administrative','safety','technology','other')),
  description   text not null,
  status        text not null default 'pending'
                check (status in ('pending','reviewed','training_assigned','resolved')),
  admin_remarks text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists issues_teacher_idx on public.issues(teacher_id, created_at desc);
create index if not exists issues_status_idx  on public.issues(status);

create table if not exists public.ai_responses (
  id          uuid primary key default gen_random_uuid(),
  issue_id    uuid references public.issues(id) on delete cascade,
  response    jsonb,
  created_at  timestamptz not null default now()
);

create table if not exists public.issue_competency_mapping (
  id               uuid primary key default gen_random_uuid(),
  issue_keyword    text not null unique,
  competency_area  text not null,
  confidence_score numeric(3,2) not null default 0.80,
  created_at       timestamptz not null default now()
);

-- ── Training modules (uploaded files live in Storage bucket training-modules)
create table if not exists public.training_modules (
  id                    uuid primary key default gen_random_uuid(),
  title                 text not null,
  description           text,
  competency_area       text,
  module_type           text default 'student_textbook',
  module_subtype        text,
  teacher_material_type text,
  textbook_type         text,
  intended_use          text,
  audience              text default 'student',
  audience_tags         text[] default '{}',
  resource_format       text default 'pdf',
  source_org            text default 'NCERT',
  source_platform       text,
  source_url            text,
  education_level       text,
  class_grades          text[] default '{}',
  subject_areas         text[] default '{}',
  state_codes           text[] default '{}',
  board                 text,
  program_tags          text[] default '{}',
  medium_tags           text[] default '{}',
  language              text default 'English',
  tags                  text[] default '{}',
  full_content          text default '',
  module_source         text,
  target_clusters       text[] default '{}',
  contextual_metadata   jsonb default '{}'::jsonb,
  pdf_storage_path      text,
  is_ncert              boolean default false,
  is_state_specific     boolean default false,
  file_name             text,
  file_size_bytes       bigint,
  edition_label         text,
  publication_year      integer,
  version_label         text,
  status                text not null default 'draft',
  uploader_admin_id     uuid references public.admins(id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create index if not exists training_modules_competency_idx on public.training_modules(competency_area);

create table if not exists public.personalized_training (
  id                    uuid primary key default gen_random_uuid(),
  teacher_id            uuid not null references public.teachers(id) on delete cascade,
  module_id             uuid references public.training_modules(id) on delete set null,
  training_module       text,           -- module title snapshot (or fallback title)
  issue_id              uuid references public.issues(id) on delete set null,
  personalized_content  text,
  adaptation_metadata   jsonb default '{}'::jsonb,
  status                text not null default 'assigned'
                        check (status in ('assigned','in_progress','completed')),
  completion_percentage integer not null default 0 check (completion_percentage between 0 and 100),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create index if not exists personalized_training_teacher_idx on public.personalized_training(teacher_id);
create index if not exists personalized_training_issue_idx   on public.personalized_training(issue_id);

create table if not exists public.training_feedback (
  id                       uuid primary key default gen_random_uuid(),
  teacher_id               uuid references public.teachers(id) on delete cascade,
  teacher_name             text,
  assignment_id            uuid references public.personalized_training(id) on delete set null,
  module_id                uuid references public.training_modules(id) on delete set null,
  rating                   integer check (rating between 1 and 5),
  was_helpful              boolean,
  comment                  text,
  strengths                text[] default '{}',
  improvements             text[] default '{}',
  still_has_issue          boolean default false,
  needs_additional_support boolean default false,
  created_at               timestamptz not null default now()
);

-- ── Competency analytics (ml_engine) ─────────────────────────────────────
create table if not exists public.teacher_assessments (
  id                         uuid primary key default gen_random_uuid(),
  teacher_id                 uuid not null references public.teachers(id) on delete cascade,
  classroom_management_score numeric default 0,
  content_knowledge_score    numeric default 0,
  pedagogy_score             numeric default 0,
  technology_usage_score     numeric default 0,
  student_engagement_score   numeric default 0,
  created_at                 timestamptz not null default now()
);

create table if not exists public.competency_gaps (
  id                  uuid primary key default gen_random_uuid(),
  teacher_id          uuid not null references public.teachers(id) on delete cascade,
  gap_areas           text[] default '{}',
  priority_level      text,
  recommended_modules text[] default '{}',
  cluster_assignment  text,
  created_at          timestamptz not null default now()
);

-- ── Lesson planner ───────────────────────────────────────────────────────
create table if not exists public.lesson_plans (
  id                  uuid primary key default gen_random_uuid(),
  teacher_id          uuid not null references public.teachers(id) on delete cascade,
  class_name          text not null,
  subject             text not null,
  topic               text not null,
  board               text default 'CBSE',
  language            text default 'English',
  duration_minutes    integer default 45,
  lesson_json         jsonb not null,
  assignment_json     jsonb,
  context_chunks_used integer default 0,
  notes               text,
  status              text default 'saved',
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists lesson_plans_teacher_idx on public.lesson_plans(teacher_id, created_at desc);

-- ── Partner API (client_credentials + chat) ──────────────────────────────
create table if not exists public.api_clients (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null,
  client_id          text not null unique,
  client_secret_hash text not null,
  allowed_scopes     text[] not null default '{}',
  is_active          boolean not null default true,
  last_used_at       timestamptz,
  created_at         timestamptz not null default now()
);

create table if not exists public.api_sessions (
  id                  uuid primary key default gen_random_uuid(),
  client_id           text not null references public.api_clients(client_id) on delete cascade,
  external_user_id    text,
  internal_session_id text not null unique,
  context_json        jsonb default '{}'::jsonb,
  expires_at          timestamptz not null,
  created_at          timestamptz not null default now()
);

create table if not exists public.api_chat_messages (
  id          uuid primary key default gen_random_uuid(),
  session_id  text not null references public.api_sessions(internal_session_id) on delete cascade,
  role        text not null check (role in ('user','assistant')),
  content     text not null,
  sources     jsonb default '[]'::jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists api_chat_messages_session_idx on public.api_chat_messages(session_id, created_at);

create table if not exists public.api_request_logs (
  id            uuid primary key default gen_random_uuid(),
  client_id     text,
  endpoint      text,
  status_code   integer,
  latency_ms    integer,
  ip_address    text,
  request_id    text,
  error_message text,
  created_at    timestamptz not null default now()
);

-- ── updated_at triggers ──────────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['admins','teachers','issues','training_modules','personalized_training','lesson_plans']
  loop
    execute format('drop trigger if exists %I_set_updated_at on public.%I', t, t);
    execute format('create trigger %I_set_updated_at before update on public.%I
                    for each row execute function public.set_updated_at()', t, t);
  end loop;
end $$;

-- ── Lock everything down to the service role ─────────────────────────────
do $$
declare t text;
begin
  foreach t in array array[
    'admins','admin_activity_logs','teachers','issues','ai_responses','issue_competency_mapping',
    'training_modules','personalized_training','training_feedback','teacher_assessments',
    'competency_gaps','lesson_plans','api_clients','api_sessions','api_chat_messages','api_request_logs'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- ── Storage bucket for module files (private) ────────────────────────────
insert into storage.buckets (id, name, public)
values ('training-modules', 'training-modules', false)
on conflict (id) do nothing;
