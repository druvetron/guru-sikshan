# Guru Sikshan Assistant

A classroom assistant for teachers, run by a DIET. A teacher asks about a classroom
problem; the answer comes **only from the books in the DIET's library**, and always
names the book, pages and section it came from. If the books do not cover it, the
assistant says so instead of guessing. DIET admins manage the library, review every
conversation, see what the library is missing, measure answer quality, and help
teachers through a mentor queue. Teachers also get CPD hours, goals and certificates.

Gemini is the only LLM. Supabase (Postgres + Storage) is the only data store.

## The seven rules

1. Every answer starts by naming the book, pages and heading (built from the passages, not by the model).
2. The left panel shows the top 3 passages with relevance %; tapping one highlights where the answer used it.
3. Those passages are pinned to the chat; follow-ups use only them.
4. Anything outside them gets a fixed message: *"Out of context. This is not covered by the sources above."*
5. "Search the library for this" starts a new chat for that question.
6. "End chat" makes the chat read-only, asks "Did this help?" and offers "Mark resolved".
7. Admins can open any chat: question, passages, answer, the exact prompt, verdict.

## Architecture

```
browser ──https──▶ Caddy ──▶ web (nginx: React app + /api proxy)
                                ├─ /api/public/* ─▶ ai-personalization (Flask + gunicorn, private :5001)
                                └─ /api/*        ─▶ backend-api (Express + TS, private :3000) ─▶ ai-personalization
                                                          └─▶ Supabase (Postgres + pgvector + Storage)
```

**packages/frontend-web** — one React app for both roles. One sign-in page; the server decides the role.
- Teachers land on `/assistant`: question box + recent chats; the chat screen (source bar, passages,
  streamed answer, Lesson plan / Worksheet / Hindi / Ask a mentor, End chat); History, Training,
  Growth (CPD hours, goals, PD plan, certificates), Settings, Tutorial. A consent notice is shown once.
- Admins land on `/admin`: Library (ingestion status and report, chunk viewer, re-index, retrieval
  test), Sessions, Insights, Evaluation, Mentor queue, Reports, Users, Issues, Feedback, Lesson planner, Admins.

**packages/backend-api** — auth and everything the browser calls.
- `/api/auth/login | refresh | logout`: 15-minute access tokens, rotating refresh tokens, login lockout
  (the 6th wrong password in 15 minutes gets HTTP 429), helmet, rate limits, zod validation.
- `/api/assistant/sessions…`: start, list, read, follow-up (Server-Sent Events), specialists, end.
- `/api/pd/…`: goals, PD plan, CPD summary, certificates (PDF). Public `/api/verify/:code`.
- `/api/dashboard/…`: library, uploads (PDF signature and size checks, streamed to storage),
  ingestion jobs, sessions + CSV, insights, retrieval test, golden questions and eval runs,
  mentor tickets, cluster reports, certificates.

**packages/ai-personalization** — ingestion, retrieval and generation.
- Ingestion runs in the background: PyMuPDF text per page, OCR (Tesseract eng+hin) for empty or
  garbled pages, printed book page numbers, headings, ~1,000-character chunks, a per-PDF report and a
  duplicate check. Chunks are swapped in one transaction, so a failed re-index never leaves a book empty.
- Retrieval: Postgres full-text search (with a small vocabulary bridge) plus `gemini-embedding-001`
  vectors, fused by rank; a passage is used only above a relevance threshold.
- `/api/assistant/answer | chat | agent | route`, `/api/retrieve`, `/api/eval/run`.
- Daily Gemini caps (`GEMINI_DAILY_LIMIT`, `GEMINI_DAILY_EMBED_LIMIT`) and an answer cache.
- Partner API (`/api/public/…`), lesson planner and issue → training, as before.

**Data** (`supabase/migrations/`, run in name order): teachers, admins, training_modules, module_chunks,
ingestion_jobs, rag_interactions, assistant_sessions, assistant_messages, agent_runs, mentor_tickets,
golden_questions, eval_runs, pd_goals, cpd_log, certificates, llm_usage, auth_refresh_tokens, plus the
earlier issue and training tables. RLS is on everywhere with no policies: only the server-side key reads data.

## Run it locally

```bash
brew install supabase/tap/supabase colima docker docker-compose   # or Docker Desktop
colima start
supabase start && supabase migration up      # local Supabase in Docker
cp .env.example .env                         # SUPABASE_URL=http://host.docker.internal:54321,
                                             # service-role key from `supabase status -o env`,
                                             # JWT_SECRET from `openssl rand -base64 48`, GEMINI_API_KEY
node scripts/check-env.mjs
docker compose up --build                    # → http://localhost:8080
```

First admin and a teacher:

```bash
cd packages/backend-api && npm install
npm run create-user -- --type admin --name "Admin" --email admin@example.org --password 'choose-one' --role super_admin
npm run create-user -- --type teacher --name "Teacher" --email teacher@example.org --password 'choose-one' --cluster "Cluster A" --employee-id T001
```

Sign in as **DIET admin**, upload a book in **Library**, then sign in as the teacher.

Without Docker: `npm run dev:backend` (:3000), `npm run dev:web` (:5173, proxies `/api` to :3000), and in
`packages/ai-personalization`: `pip install -r requirements.txt && gunicorn -c gunicorn.conf.py` (:5001).

Partner API client: `cd packages/ai-personalization/src && python -m scripts.create_client --name "Partner X"`

## Tests

```bash
npm --prefix packages/backend-api test                       # lockout → 429, JWT secret, PDF check, retries
cd packages/ai-personalization && pip install -r requirements-dev.txt && python -m pytest -q
npm --prefix packages/frontend-web run build
```

CI (`.github/workflows/ci.yml`) runs these plus type checks and `npm audit` on every push.

## Docs

- [docs/DEPLOY.md](docs/DEPLOY.md) — staging and production with HTTPS, secrets, automatic deploys
- [docs/OPERATIONS.md](docs/OPERATIONS.md) — runbook: backups and restore drill, monitoring, Gemini budget, load test, fixes
- [docs/PRIVACY.md](docs/PRIVACY.md) — DPDP Act 2023 checklist, retention, erasing a teacher's data
- [docs/TEACHER-GUIDE.md](docs/TEACHER-GUIDE.md) · [हिंदी](docs/TEACHER-GUIDE.hi.md) — pilot guide for teachers
- [docs/ADMIN-GUIDE.md](docs/ADMIN-GUIDE.md) · [हिंदी](docs/ADMIN-GUIDE.hi.md) — pilot guide for DIET admins

## Environment

All settings live in one `.env` at the repo root, read by both services and by compose.
`.env.example` documents every variable. Never commit `.env`.

## Notes

- `supabase/functions/summarize-module/index.ts` is an empty placeholder from the original repo.
- The login lockout and the partner rate limiter are in memory: with more than one backend or AI
  instance, move them to Redis.
