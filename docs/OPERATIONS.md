# Operations runbook

## Daily / weekly

| When | What |
|---|---|
| Daily (cron) | `scripts/backup.sh` at 02:00, plus `--with-files` on Sundays. Copy `backups/` off the server (e.g. `rclone` to a DIET Google Drive). |
| Daily | Glance at **Admin → Insights**: Gemini calls vs the daily cap, sessions, "Questions we couldn't answer". |
| Weekly | **Admin → Mentor queue**: nothing overdue. **Admin → Evaluation → Run**: Hit@3 and out-of-context accuracy should not drop. |
| Monthly | Restore drill (below). `npm audit` / CI green. Review Sentry issues. |

Example crontab (`crontab -e` as the deploy user):

```
0 2 * * *   cd /opt/guru-sikshan && scripts/backup.sh >> backups/backup.log 2>&1
0 3 * * 0   cd /opt/guru-sikshan && scripts/backup.sh --with-files >> backups/backup.log 2>&1
*/5 * * * * curl -fsS https://guru.example.org/api/health > /dev/null || echo "Guru Sikshan is DOWN" | mail -s "ALERT guru-sikshan" ops@example.org
```

Better than the cron line: a free uptime monitor (UptimeRobot, Better Stack, Healthchecks.io)
on `https://<domain>/api/health`. It returns HTTP 503 when the database is unreachable.

## Monitoring and alerts

- **Errors**: set `SENTRY_DSN`. Backend and AI service send unhandled errors (no
  personal data: `sendDefaultPii` is off). In Sentry, add an alert rule "new issue → email".
- **Uptime**: as above, `/api/health`.
- **Logs**: `docker compose logs -f backend-api ai-personalization`. Caddy logs JSON access lines.
- **Containers**: `docker compose ps` shows health; unhealthy containers are restarted.

## Gemini budget

Every answer, follow-up, specialist card and groundedness check is one "call";
every embedded chunk or question is one "embed call". Daily counts are in the
`llm_usage` table and on the Insights page.

- `GEMINI_DAILY_LIMIT`: when reached, teachers see "The assistant is busy right now"
  instead of an answer; nothing breaks. Resets at midnight (database time, UTC).
- `GEMINI_DAILY_EMBED_LIMIT`: when reached, new books stay keyword-searchable and
  embeddings resume the next day (`index_unindexed_modules` runs at start-up).
- Repeated identical first questions are answered from an in-memory cache.
- Rough sizing: 1 session ≈ 1 call + ~2 follow-ups + 0–1 cards ≈ 3–4 calls. 300 teachers ×
  2 sessions/week ≈ 400 calls/day. Ingesting a 300-page book ≈ 500 embed calls once.
- Also set a budget alert on the Google Cloud billing account behind the key.

## Load test

```bash
node scripts/load-test.mjs --url https://staging.guru.example.org --users 50 --seconds 60 \
     --admin-email <admin> --admin-password <password>
```

It creates 50 temporary teachers (cluster "Load test"), signs each one in, and has them
use the pages teachers open most (session list, history, growth, PD plan, health) about
once a second each, so per-teacher limits apply as in a real pilot. It fails if p95 > 1000 ms
or errors > 1%, and removes the teachers at the end. `--think 0` sends requests as fast as
possible; `--ask` also starts real assistant sessions (uses Gemini; keep `--users` small).
Run it against **staging**, not production. Results from the local Docker stack are in
`docs/LOAD-TEST.md`.

## Backup and restore

`scripts/backup.sh` → `backups/guru-sikshan-<UTC time>.dump` (all app tables, custom
format) and optionally `backups/storage-<time>/` (the PDFs).

**Restore drill** (monthly, and before any risky change):

1. Create a scratch Supabase project, or `supabase start` locally.
2. Run the migrations there (they create extensions and functions).
3. `scripts/restore.sh backups/<file>.dump "<scratch database URL>"` — it prints row counts.
4. Compare the counts with production; open a few sessions in the scratch app.
5. Delete the scratch project.

Last drill: 21 Dec 2026 on the local Docker stack, into an empty database and again over a
restored one: teachers, books, chunks (with their embeddings) and sessions matched the source.

**Real restore** after data loss: put the app in maintenance (`docker compose stop web`),
restore into the production database the same way, re-upload storage files if needed
(Supabase dashboard → Storage, or the Storage API), start `web` again.

## Common problems

| Symptom | Fix |
|---|---|
| `Could not find the table 'public.…' in the schema cache` | A migration was not run on this Supabase project. Run the missing files in `supabase/migrations/`. |
| Backend exits at start with "JWT_SECRET …" | The secret is weak or a placeholder. Set a random 32+ character value in `.env`. |
| A book stays **Processing** | `docker compose logs ai-personalization`. Re-index it from Library. A failed re-index keeps the old chunks. |
| Book shows **Garbled pages** | The PDF uses a legacy Hindi font. Re-index: pages that read badly are OCR'd (Tesseract eng+hin). If it persists, export the PDF again with Unicode fonts. |
| Teachers get "busy right now" | The Gemini daily cap was reached, or Gemini is down. Check Insights and the AI logs. |
| HTTP 429 on login | 5 wrong passwords in 15 minutes for that email or network. Wait, or restart the backend to clear the counter. |
| Certificate shows wrong address | Set `PUBLIC_APP_URL`. |

## Secrets rotation

- **JWT_SECRET**: change in `.env`, restart. Everyone is signed out.
- **Supabase service-role key**: rotate in Supabase → API settings, update `.env`, restart.
- **Gemini key**: create a new key, update `.env`, restart, delete the old key.
- **Deploy SSH key**: replace the GitHub secret and the server's `authorized_keys`.
