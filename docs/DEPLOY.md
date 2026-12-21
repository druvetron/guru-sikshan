# Deploying Guru Sikshan

One server (or VM) runs four containers: **Caddy** (HTTPS), **web** (the app plus
an internal `/api` proxy), **backend-api** and **ai-personalization**. Only Caddy
is reachable from the internet. Data lives in **Supabase** (database + PDF
storage). Run **staging** and **production** as two separate servers, each with
its own Supabase project and its own `.env`.

```
browser ──https──▶ Caddy :443 ──▶ web (nginx) ──/api/public/*──▶ ai-personalization :5001
                                        └──────/api/*──────────▶ backend-api :3000 ──▶ ai-personalization
                                                                       └──▶ Supabase (Postgres + Storage)
```

## 1. What you need

| Item | Notes |
|---|---|
| Linux server | 2 vCPU, 4 GB RAM, 20 GB disk is enough for a district pilot. Ubuntu 24.04 tested. |
| Docker Engine + Compose v2.24 or newer | `docker compose version` |
| A domain name | an A record pointing at the server, e.g. `guru.example.org` (and `staging.guru.example.org`) |
| Supabase project | one per environment; Pro plan recommended for production (daily backups, no pausing) |
| Gemini API key | from Google AI Studio; set a budget alert in Google Cloud billing too |
| Ports 80 and 443 open | Caddy needs both to get the certificate |

## 2. Database

In the Supabase dashboard → **SQL editor**, run every file in `supabase/migrations/`
**in name order** (oldest first). Each file is safe to run once. Or, with the
Supabase CLI linked to the project: `supabase db push`.

Then create the storage bucket named in `SUPABASE_STORAGE_BUCKET`
(default `training-modules`), **private**.

Optional: after the Life Skills Class VIII book is uploaded and shows **Ready**, run
`supabase/seed/golden_questions_life_skills_viii.sql` to add 20 golden questions for
**Evaluation**.

Create the first super admin once, from any machine with Node and the repo, with `.env`
pointing at this Supabase project:

```bash
cd packages/backend-api && npm install
npm run create-user -- --type admin --name "DIET Admin" --email admin@your-diet.example --password '<strong password>' --role super_admin
```

## 3. Configure

```bash
git clone <repo> /opt/guru-sikshan && cd /opt/guru-sikshan
cp .env.example .env
nano .env                       # fill in every value; see the comments
node scripts/check-env.mjs --online
```

Production settings that matter:

- `APP_ENV=production`
- `JWT_SECRET`: `openssl rand -base64 48`, different for staging and production
- `DOMAIN=guru.example.org`, `ACME_EMAIL=you@example.org`
- `PUBLIC_APP_URL=https://guru.example.org`
- `CORS_ORIGINS=https://guru.example.org` (the app is same-origin, so this only matters for other tools)
- `VITE_API_URL=` (empty)
- `GEMINI_DAILY_LIMIT` / `GEMINI_DAILY_EMBED_LIMIT`: your daily budget (see OPERATIONS.md)
- `SENTRY_DSN`: create a project at sentry.io (or self-host) to get error alerts
- `SMTP_URL`, `MAIL_FROM`, `ESCALATION_NOTIFY_TO`: so mentors are emailed when a teacher escalates

The `.env` file stays on the server only (`chmod 600 .env`). It is in `.gitignore`;
never commit it. In GitHub, only the SSH deploy key is stored (as a secret).

## 4. Start

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
docker compose ps                         # all "healthy" after ~1 minute
curl https://guru.example.org/api/health  # {"status":"ok",...}
```

Open `https://guru.example.org`, sign in as the super admin (choose **DIET admin**),
then: **Library → New Resource** to upload the first books, **Users** to add teachers.

## 5. Automatic deploys (optional)

`.github/workflows/ci.yml` runs type checks, tests, builds and `npm audit` on every
push. `.github/workflows/deploy.yml` deploys **staging** after CI passes on `main`,
and **production** when you run it by hand (Actions → Deploy → Run workflow →
production). It does nothing until you add:

- repository secret `DEPLOY_SSH_KEY` (a key whose public half is in the server user's `~/.ssh/authorized_keys`)
- repository variables `STAGING_HOST`, `PRODUCTION_HOST`, `DEPLOY_USER`, `DEPLOY_PATH` (e.g. `/opt/guru-sikshan`)
- GitHub environments `staging` and `production`; add required reviewers to `production`

Each deploy: checks `.env`, takes a database backup, rebuilds, restarts, checks `/api/health`.

## 6. Local development

```bash
supabase start                                   # local Postgres + storage (Docker)
supabase migration up                            # apply migrations
cp .env.example .env                             # SUPABASE_URL=http://host.docker.internal:54321 for Docker
docker compose up --build                        # → http://localhost:8080
# or run pieces directly:
npm run dev:backend                              # :3000
npm run dev:web                                  # :5173, proxies /api to :3000
cd packages/ai-personalization && gunicorn -c gunicorn.conf.py   # :5001
```

## 7. Updating

```bash
cd /opt/guru-sikshan && git pull
# run any new files in supabase/migrations/ first (SQL editor)
scripts/backup.sh
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

To roll back: `git checkout <previous commit>` and run the same `up` command. Migrations
only add tables and columns, so older code keeps working against a newer database.

### From the version before the assistant (December 2026)

1. Run `supabase/migrations/20261220000000_rag_chunks.sql` (if not run yet), then
   `20261221000000_assistant_platform.sql`.
2. Add the new settings from `.env.example` to `.env` (at least `PUBLIC_APP_URL`,
   `GEMINI_DAILY_LIMIT`, `GEMINI_DAILY_EMBED_LIMIT`; SMTP and Sentry are optional), then
   `node scripts/check-env.mjs`.
3. `docker compose up -d --build --remove-orphans`. The two old frontends are replaced by one
   app on port 8080 (`/assistant` for teachers, `/admin` for admins); old bookmarks redirect.
4. In **Library**, click **Re-index** on each book once, to get book page numbers and headings.
   Embeddings of unchanged passages are kept, so this costs few Gemini calls.
5. Everyone signs in again once (sign-in now uses short tokens that renew themselves).
