# Privacy and the DPDP Act 2023

Guru Sikshan processes teachers' personal data on behalf of the DIET. Under the
Digital Personal Data Protection Act 2023 the **DIET (or the State SCERT) is the
Data Fiduciary**; whoever hosts the app is a Data Processor acting on its written
instructions. This page lists what the software does and what the DIET must still do.
It is a checklist, not legal advice: have the State's legal/IT cell review it before the pilot.

## What is collected

| Data | Why | Where | Kept for |
|---|---|---|---|
| Teacher name, email, employee ID, school, cluster, phone (optional) | sign-in, reports by cluster | `teachers` | while the account exists |
| Password | sign-in | `teachers.password_hash` (bcrypt, never stored in plain text) | while the account exists |
| Questions, answers, sources shown, follow-ups, specialist cards | answering, DIET review, improving the library | `assistant_sessions`, `assistant_messages`, `agent_runs`, `rag_interactions`, `issues` | `RETENTION_DAYS` (default 365), then deleted automatically |
| Helpful / resolved / notes / reflections | measuring usefulness, PD plan | `assistant_sessions` | same as above |
| Active time, completed trainings | CPD hours, certificates | `cpd_log`, `certificates` | academic year + audit period (DIET decides) |
| Mentor escalations | human follow-up | `mentor_tickets` | until resolved + DIET policy |
| Sign-in tokens | keep sessions secure | `auth_refresh_tokens` (hashed) | 14 days |
| IP address | rate limits, lockout | memory only; web server logs | logs: rotate after 30 days |

No student data is needed. Teachers are told not to type students' names.

## Built in

- [x] **Notice and consent** (Sec. 5, 6): every teacher sees a plain-language notice and must tick
      "I agree" before first use. The time is stored in `teachers.consent_at`.
- [x] **Purpose limitation**: data is used only for answering, review, PD hours and reports.
- [x] **Data minimisation**: no student data; reports show totals, not teachers' words.
- [x] **Retention** (Sec. 8(7)): a daily job deletes assistant sessions, messages, agent runs and
      retrieval logs older than `RETENTION_DAYS` (`purge_old_sessions`).
- [x] **Security safeguards** (Sec. 8(5)): HTTPS only (Caddy, HSTS); passwords hashed with bcrypt;
      15-minute access tokens with revocable refresh tokens; login lockout; rate limits;
      strict security headers; database reachable only with the server-side key (RLS on,
      no public policies); AI service not exposed to the internet; secrets only in `.env`
      on the server.
- [x] **Access control**: teachers see only their own sessions; only DIET admins can open
      sessions (needed for review — say so in the notice, which it does).
- [x] **Third-party processor disclosed**: the notice tells teachers that questions are sent to
      Google Gemini. Use a paid Gemini API key (Google does not use paid-tier API data to train
      models; confirm current terms) and choose an Indian or nearest region where offered.
- [x] **Error reports carry no personal data** (Sentry default PII off).

## The DIET must still

- [ ] Name a contact for data questions and grievances (Sec. 8(10)) and add it to the notice
      in `ConsentGate.tsx` and to the teacher guide.
- [ ] Sign a data processing agreement with whoever hosts the server and the Supabase project.
- [ ] Choose a Supabase region (Mumbai `ap-south-1` keeps data in India).
- [ ] Decide retention for CPD logs and certificates (they may be needed for service records).
- [ ] Handle requests to access, correct or erase data (Sec. 11–13): an admin can edit a teacher
      in **Users**; to erase, delete the teacher (cascades to their sessions) — and record the request.
- [ ] Breach plan (Sec. 8(6)): who decides, who informs the Data Protection Board and the
      teachers, within 72 hours. Rotate secrets (see OPERATIONS.md).
- [ ] Remove accounts of teachers who leave (set inactive in **Users**; they cannot sign in again and are signed out within 15 minutes).
- [ ] Review admin accounts quarterly; give `super_admin` to as few people as possible.

## Erasing one teacher's data

```sql
-- in the Supabase SQL editor; deleting the teacher also deletes, by cascade, their
-- issues, sessions, messages, CPD log, goals, certificates and mentor tickets
with t as (select id from public.teachers where email = 'teacher@example.org')
delete from public.auth_refresh_tokens where user_id in (select id from t);
delete from public.rag_interactions where teacher_id in (select id from public.teachers where email = 'teacher@example.org');
delete from public.teachers where email = 'teacher@example.org';
```
