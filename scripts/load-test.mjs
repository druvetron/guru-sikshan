#!/usr/bin/env node
/**
 * Load test: N teachers using the app at the same time, for D seconds.
 * Reports requests/s, error rate and p50/p95/p99 latency per endpoint.
 *
 * Realistic mode (recommended): give an admin login. The script creates N
 * temporary teachers, each virtual user signs in as its own teacher (so the
 * per-teacher limits apply as they would in a real pilot), and the teachers
 * are removed at the end.
 *
 *   node scripts/load-test.mjs --url http://localhost:8080 --users 50 --seconds 60 \
 *        --admin-email admin@example.org --admin-password '...'
 *
 * Quick mode: one teacher login shared by every virtual user. The per-user API
 * limit (API_REQUESTS_PER_MINUTE) then applies to all of them together, so
 * expect 429s unless --think is large.
 *
 *   node scripts/load-test.mjs --users 5 --email teacher@example.org --password '...'
 *
 * Options:
 *   --think MS   pause between one user's requests (default 1000: a teacher
 *                clicking about once a second; 0 = as fast as possible)
 *   --ask        also start real assistant sessions (calls Gemini: keep --users small)
 *   --p95 MS     latency target (default 1000)
 * Logins can also come from LOAD_EMAIL / LOAD_PASSWORD / LOAD_ADMIN_EMAIL / LOAD_ADMIN_PASSWORD.
 */
import { randomBytes } from 'node:crypto';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const base = arg('url', 'http://localhost:8080').replace(/\/$/, '');
const users = Number(arg('users', 50));
const seconds = Number(arg('seconds', 30));
const think = Number(arg('think', 1000));
const ask = process.argv.includes('--ask');
const adminEmail = arg('admin-email', process.env.LOAD_ADMIN_EMAIL);
const adminPassword = arg('admin-password', process.env.LOAD_ADMIN_PASSWORD);
const email = arg('email', process.env.LOAD_EMAIL);
const password = arg('password', process.env.LOAD_PASSWORD);

if (!(adminEmail && adminPassword) && !(email && password)) {
  console.error('Give an admin login (--admin-email, --admin-password) to create test teachers,\n' +
    'or one teacher login (--email, --password) shared by every user.');
  process.exit(1);
}

const json = { 'Content-Type': 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(e, p, as) {
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: json, body: JSON.stringify({ email: e, password: p, as }) });
  if (!res.ok) throw new Error(`Login failed for ${as}: HTTP ${res.status}`);
  return (await res.json()).accessToken;
}

// ── accounts ────────────────────────────────────────────────────────────────
const created = [];   // { id }
let adminAuth = null;
let tokens = [];

if (adminEmail && adminPassword) {
  adminAuth = { Authorization: `Bearer ${await login(adminEmail, adminPassword, 'admin')}` };
  const run = randomBytes(3).toString('hex');
  process.stdout.write(`Creating ${users} temporary teachers (run ${run}) … `);
  for (let i = 0; i < users; i++) {
    const t = {
      name: `Load Test ${run}-${i + 1}`, email: `loadtest-${run}-${i + 1}@example.invalid`,
      cluster: 'Load test', employeeId: `LT-${run}-${i + 1}`, password: randomBytes(12).toString('hex'),
    };
    const res = await fetch(`${base}/api/admin/teachers`, { method: 'POST', headers: { ...adminAuth, ...json }, body: JSON.stringify(t) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { console.error(`\nCould not create a teacher: HTTP ${res.status} ${body.error || ''}`); await cleanup(); process.exit(1); }
    created.push({ id: body.data?.teacher?.id });
    tokens.push(await login(t.email, t.password, 'teacher'));
    if (think > 0) await sleep(50);
  }
  console.log('done');
} else {
  const token = await login(email, password, 'teacher');
  tokens = Array.from({ length: users }, () => token);
  if (users > 1) console.log('Note: every user shares one login, so they share one per-user rate limit.');
}

async function cleanup() {
  if (!adminAuth || !created.length) return;
  let removed = 0, kept = 0;
  for (const { id } of created) {
    if (!id) continue;
    const res = await fetch(`${base}/api/admin/teachers/${id}`, { method: 'DELETE', headers: adminAuth });
    if (res.ok) { removed++; continue; }
    // teachers with questions (--ask) cannot be deleted: deactivate them instead
    await fetch(`${base}/api/admin/teachers/${id}`, { method: 'PUT', headers: { ...adminAuth, ...json }, body: JSON.stringify({ isActive: false }) });
    kept++;
  }
  console.log(`Removed ${removed} temporary teachers${kept ? `; ${kept} with questions were deactivated (cluster "Load test")` : ''}.`);
}

// ── traffic ─────────────────────────────────────────────────────────────────
function endpointsFor(token) {
  const auth = { Authorization: `Bearer ${token}` };
  return [
    ['health', () => fetch(`${base}/api/health`)],
    ['sessions', () => fetch(`${base}/api/assistant/sessions?limit=20`, { headers: auth })],
    ['history', () => fetch(`${base}/api/teacher/issues`, { headers: auth })],
    ['growth', () => fetch(`${base}/api/pd/summary`, { headers: auth })],
    ['plan', () => fetch(`${base}/api/pd/plan`, { headers: auth })],
    ...(ask ? [['ask', () => fetch(`${base}/api/assistant/sessions`, {
      method: 'POST', headers: { ...auth, ...json },
      body: JSON.stringify({ question: 'How can I keep students attentive during a lesson?' }),
    })]] : []),
  ];
}

const names = endpointsFor('x').map(([n]) => n);
const stats = Object.fromEntries(names.map((n) => [n, { ms: [], errors: 0, codes: {} }]));
let end = 0;

async function user(id) {
  const endpoints = endpointsFor(tokens[id]);
  let i = id;
  await sleep(Math.random() * Math.max(think, 50));   // don't start everyone in the same millisecond
  while (Date.now() < end) {
    const [name, call] = endpoints[i++ % endpoints.length];
    const t0 = performance.now();
    try {
      const res = await call();
      await res.arrayBuffer();
      const s = stats[name];
      s.ms.push(performance.now() - t0);
      s.codes[res.status] = (s.codes[res.status] || 0) + 1;
      if (res.status >= 500 || res.status === 429) s.errors++;
    } catch {
      stats[name].errors++;
    }
    if (think > 0) await sleep(think * (0.5 + Math.random()));
  }
}

let failed = false;
try {
  console.log(`${users} users × ${seconds}s against ${base}, ~${think} ms between clicks${ask ? ', with real questions' : ''} …`);
  end = Date.now() + seconds * 1000;
  const t0 = Date.now();
  await Promise.all(Array.from({ length: users }, (_, i) => user(i)));
  const elapsed = (Date.now() - t0) / 1000;

  const q = (arr, p) => (arr.length ? arr.slice().sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor(p * arr.length))] : 0);
  let total = 0, errs = 0, all = [];
  console.log('\nendpoint     requests  errors   p50 ms   p95 ms   p99 ms   status codes');
  for (const [name, s] of Object.entries(stats)) {
    total += s.ms.length; errs += s.errors; all = all.concat(s.ms);
    console.log(`${name.padEnd(12)} ${String(s.ms.length).padStart(8)} ${String(s.errors).padStart(7)} ${q(s.ms, .5).toFixed(0).padStart(8)} ${q(s.ms, .95).toFixed(0).padStart(8)} ${q(s.ms, .99).toFixed(0).padStart(8)}   ${JSON.stringify(s.codes)}`);
  }
  const p95 = q(all, .95);
  const target = Number(arg('p95', 1000));
  console.log(`\nTotal ${total} requests in ${elapsed.toFixed(1)}s = ${(total / elapsed).toFixed(1)} req/s · errors ${(errs / Math.max(total, 1) * 100).toFixed(2)}% · p95 ${p95.toFixed(0)} ms`);
  failed = p95 > target || errs / Math.max(total, 1) > 0.01;
  console.log(failed ? `✗ Target not met (p95 ≤ ${target} ms, errors ≤ 1%)` : `✓ Target met (p95 ≤ ${target} ms, errors ≤ 1%)`);
} finally {
  await cleanup();
}
process.exit(failed ? 1 : 0);
