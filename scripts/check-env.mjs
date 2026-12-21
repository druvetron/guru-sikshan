#!/usr/bin/env node
/**
 * Checks .env before you start or deploy. Prints problems; exits 1 on any error.
 *   node scripts/check-env.mjs              (reads ./.env)
 *   node scripts/check-env.mjs path/.env
 *   node scripts/check-env.mjs --online     also asks Gemini whether GEMINI_MODEL exists
 * Values are never printed.
 */
import fs from 'node:fs';

const args = process.argv.slice(2);
const online = args.includes('--online');
const file = args.find((a) => !a.startsWith('--')) || '.env';

if (!fs.existsSync(file)) {
  console.error(`✗ ${file} not found. Copy .env.example to .env and fill it in.`);
  process.exit(1);
}

const env = {};
for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
  const line = raw.trim();
  if (!line || line.startsWith('#')) continue;
  const i = line.indexOf('=');
  if (i < 0) continue;
  let v = line.slice(i + 1).replace(/\s+#.*$/, '').trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  env[line.slice(0, i).trim()] = v;
}

const errors = [];
const warnings = [];
const placeholder = (v) => !v || /your-|change-me|example\.|xxx/i.test(v);

for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'JWT_SECRET', 'GEMINI_API_KEY']) {
  if (placeholder(env[k])) errors.push(`${k} is missing or still the example value.`);
}

const secret = env.JWT_SECRET || '';
if (secret && !placeholder(secret)) {
  if (secret.length < 32) errors.push('JWT_SECRET must be at least 32 characters (openssl rand -base64 48).');
  if (new Set(secret).size < 10) errors.push('JWT_SECRET looks too simple; use a random value.');
}

if (env.SUPABASE_URL && !/^https?:\/\//.test(env.SUPABASE_URL)) errors.push('SUPABASE_URL must start with http:// or https://');
if (env.SUPABASE_SERVICE_ROLE_KEY && env.SUPABASE_SERVICE_ROLE_KEY.split('.').length !== 3 && !env.SUPABASE_SERVICE_ROLE_KEY.startsWith('sb_secret_')) {
  warnings.push('SUPABASE_SERVICE_ROLE_KEY does not look like a service-role key (JWT or sb_secret_…).');
}

const prod = (env.APP_ENV || env.NODE_ENV) === 'production';
const cors = (env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
if (prod) {
  if (cors.some((o) => /localhost|127\.0\.0\.1/.test(o))) warnings.push('CORS_ORIGINS includes localhost in production.');
  if (cors.some((o) => o.startsWith('http://'))) warnings.push('CORS_ORIGINS has a plain http:// origin in production.');
  if (!env.PUBLIC_APP_URL || !env.PUBLIC_APP_URL.startsWith('https://')) warnings.push('PUBLIC_APP_URL should be the https:// address teachers use (used in certificates and emails).');
  if (!env.SENTRY_DSN) warnings.push('SENTRY_DSN is not set: errors will only be in container logs.');
  if (env.VITE_API_URL) warnings.push('VITE_API_URL is set; production builds should leave it empty (same origin).');
}

for (const k of ['GEMINI_DAILY_LIMIT', 'GEMINI_DAILY_EMBED_LIMIT', 'UPLOAD_MAX_MB', 'RETENTION_DAYS', 'ASSISTANT_MESSAGES_PER_HOUR']) {
  if (env[k] && !/^\d+$/.test(env[k])) errors.push(`${k} must be a whole number.`);
}
if (!env.GEMINI_DAILY_LIMIT) warnings.push('GEMINI_DAILY_LIMIT is not set: there is no daily cap on Gemini calls.');
if (env.SMTP_URL && !env.MAIL_FROM) warnings.push('SMTP_URL is set but MAIL_FROM is not; no emails will be sent.');

if (online && env.GEMINI_API_KEY && !placeholder(env.GEMINI_API_KEY)) {
  const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`, {
      headers: { 'x-goog-api-key': env.GEMINI_API_KEY },
    });
    if (res.status === 404) errors.push(`GEMINI_MODEL "${model}" does not exist for this key.`);
    else if (!res.ok) warnings.push(`Could not check GEMINI_MODEL (HTTP ${res.status}).`);
    else console.log(`✓ Gemini model "${model}" is available.`);
  } catch (e) {
    warnings.push(`Could not reach Gemini to check the model: ${e.message}`);
  }
}

for (const w of warnings) console.log(`! ${w}`);
for (const e of errors) console.log(`✗ ${e}`);
if (errors.length) process.exit(1);
console.log(`✓ ${file} looks good${warnings.length ? ` (${warnings.length} warning${warnings.length > 1 ? 's' : ''})` : ''}.`);
