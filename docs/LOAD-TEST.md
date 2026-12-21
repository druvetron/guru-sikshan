# Load test results

**Target** (roadmap Phase 6): 50 teachers at once, p95 ≤ 1000 ms, errors ≤ 1%.

## Local Docker stack, 21 Dec 2026

- Machine: Apple Silicon laptop, Docker in Colima (4 CPUs, 8 GB), local Supabase in Docker.
- Stack: `docker compose up` (web/nginx → backend-api → Supabase), as in production but without Caddy.
- Command:

  ```bash
  node scripts/load-test.mjs --url http://localhost:8080 --users 50 --seconds 60 \
       --admin-email <admin> --admin-password <password>
  ```

  50 temporary teachers, each signed in separately, each clicking about once a second.

| endpoint | requests | errors | p50 ms | p95 ms | p99 ms |
|---|---:|---:|---:|---:|---:|
| health (`/api/health`, checks the database) | 569 | 0 | 10 | 63 | 110 |
| session list | 570 | 0 | 10 | 62 | 164 |
| history | 575 | 0 | 11 | 64 | 180 |
| growth summary | 575 | 0 | 11 | 57 | 413 |
| PD plan | 574 | 0 | 11 | 65 | 10528 |

**Total:** 2,863 requests in 69.5 s (41 req/s), **0 errors, p95 62 ms. Target met.**

Straight to the backend (port 3000, no nginx) the same test gave p95 49 ms and p99 under 100 ms.

### Notes

- **Shared login is not a fair test.** With one login shared by 50 virtual users firing without pause,
  78% of requests got HTTP 429: the per-user limit (`API_REQUESTS_PER_MINUTE`, 300) did its job.
  The script now creates one teacher per virtual user.
- **nginx keep-alive.** The first run through nginx had p99 ≈ 10 s on several endpoints: nginx opened
  a new connection to the backend for every request. Upstream keep-alive (in `packages/frontend-web/nginx.conf`)
  removed almost all of it. A few requests (< 1%) still took ~10 s on this laptop; nginx and the
  backend logged no errors. We think this comes from Colima's port forwarding on the Mac. Repeat
  the test on staging to confirm it does not happen there.
- **Assistant questions were not part of this run.** Each question calls Gemini (embedding + answer)
  and takes 3–8 s. The real limit is the Gemini quota, not the server: a free-tier key allows
  about 1,000 embedding requests a day. Use a paid key for the pilot and set `GEMINI_DAILY_LIMIT`
  (see OPERATIONS.md, "Gemini budget").
- `AI_THREADS` (default 16) caps how many questions the AI service answers at once. Raise it on a
  bigger server if many teachers ask at the same moment.
