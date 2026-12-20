# Guru Sikshan

A teacher professional-development platform. Teachers report classroom issues from the teacher app. The AI service then maps each issue to a competency gap and assigns a personalized training. Admins manage teachers, issues, modules and lesson plans from the dashboard.

This repo merges the teacher app and issue → training AI flow from `guru-sikshan-main` with the admin architecture from `guru-sikshan-june13` (JWT and roles, admin management, module library, lesson planner and partner API). **RAGFlow has been removed.** Gemini is the only LLM, and Supabase is the only data store.

## Architecture

```
frontend-teacher-app (React, :8080)  ─┐
frontend-dashboard   (React, :5173)  ─┤  Bearer JWT
                                      ▼
backend-api (Express + TS, :3000) ───────────── Supabase (Postgres + Storage)
  /api/teacher/*   teacher login, issues, trainings, training feedback
  /api/admin/*     admin login, admins, teachers, activity logs
  /api/dashboard/* issues, stats, modules + upload, training feedback, lesson plans
        │  issue submitted / lesson generate
        ▼
ai-personalization (Flask, :5001) ────────────── Supabase, Gemini
  /api/issue-to-training   issue → gap → module → personalized message
  /api/lesson/*            lesson plan + worksheet (grounded on module text)
  /api/resources*          curated NCERT/DSERT/UNESCO resources
  /api/public/auth/token   partner client_credentials → scoped JWT
  /api/public/chat/*       partner chat (Gemini), rate-limited + audit-logged
```

**Auth**
- `backend-api` signs JWTs `{ user_id, email, role }` with `JWT_SECRET`.
- Roles are `super_admin`, `admin` (dashboard) and `teacher` (teacher app).
- The AI service verifies the same tokens.
- Partners get separate scoped tokens through `/api/public/auth/token`.
- All Supabase tables have RLS on with no policies, so only the service-role key (server side) can touch data.

**Module uploads and RAG (replacement for RAGFlow)**
- The file goes to the private Storage bucket `training-modules`.
- PDF text is extracted page by page into `training_modules.full_content`.
- The AI service splits it into ~1,000-character chunks with page numbers (`module_chunks`)
  and embeds them with `gemini-embedding-001` (pgvector, 768 dims). Embedding runs in the
  background. A free-tier Gemini key allows about 100 chunks a minute, so a 280-page book
  takes about 5 minutes. Progress is shown on the module page.
- Retrieval is hybrid: Postgres full-text search plus embedding similarity, fused by rank.
  A chunk is used only if similarity ≥ 0.70, or ≥ 0.63 with enough of the question's key terms.
  Contents-page chunks are skipped.
- If no chunk passes, or Gemini finds that the chunks do not answer the question, the answer is
  "I don't have enough information in the provided context to answer this question." and no
  sources are returned.
- A teacher issue gets a grounded answer with citations. The issue's answer, sources, confidence
  and retrieval signals are saved in `issue_ai_answers`.
- Dashboard: **Modules → View chunks** lists a module's chunks (with **Re-index**).
  **Issues → View** shows the question, answer, source chunks and signals.
- The lesson planner and partner chat use the same retrieval.
- Modules uploaded before chunking existed are chunked when the AI service starts. To get page
  numbers for them, click **Re-index**.

## Setup

1. **Database** (pick one). The code talks to Supabase's API, so it needs Supabase, either cloud or local in Docker; a bare Postgres/MySQL is not enough.
   - **Supabase Cloud**: run `supabase/migrations/20261218000000_guru_sikshan_schema.sql` in the SQL editor, or with `supabase db push`.
   - **Local Supabase in Docker** (no cloud account): install the Supabase CLI (`brew install supabase/tap/supabase`), then from the repo root run `supabase start` (config is in `supabase/config.jsonc`). The migration is applied automatically; `supabase db reset` wipes and re-applies it. `supabase status -o env` prints `SERVICE_ROLE_KEY`. Postgres is at `postgresql://postgres:postgres@127.0.0.1:54322/postgres` and Studio at http://127.0.0.1:54323.
     In `.env` use `SUPABASE_URL=http://host.docker.internal:54321`. The same value works inside `docker compose` and when running packages directly (outside a container it is mapped to 127.0.0.1).
   - Either way this creates every table and the `training-modules` bucket.
2. **Env**: `cp .env.example .env` and fill in the Supabase URL and service-role key, `JWT_SECRET` and `GEMINI_API_KEY`.
3. **First admin and a teacher**:
   ```bash
   cd packages/backend-api && npm install
   npm run create-user -- --type admin --name "Admin" --email admin@example.org --password 'choose-one' --role super_admin
   npm run create-user -- --type teacher --name "Teacher" --email teacher@example.org --password 'choose-one' --cluster "Cluster A" --employee-id T001
   ```
   You can also create teachers from the dashboard later.

## Run

**Everything in Docker**
```bash
docker compose up --build
```
- Dashboard: http://localhost:5173
- Teacher app: http://localhost:8080
- API: http://localhost:3000
- AI service: http://localhost:5001

**Package by package (dev)**
```bash
# AI service
cd packages/ai-personalization && python3.11 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt && cd src && python app.py

# backend
cd packages/backend-api && npm install && npm run dev

# frontends
cd packages/frontend-dashboard && npm install && npm run dev      # :5173
cd packages/frontend-teacher-app && npm install && npm run dev    # :8080
```

**Partner API client**: `cd packages/ai-personalization/src && python -m scripts.create_client --name "Partner X"`

## Environment variables

See `.env.example`. These are required:
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `JWT_SECRET`
- `GEMINI_API_KEY`, which the AI features need. Without it retrieval uses keywords only and no answers are written.

## Notes

- `supabase/functions/summarize-module/index.ts` is an empty placeholder from the original repo.
- The partner rate limiter is in-memory, so with more than one AI-service instance, move it to Redis.
