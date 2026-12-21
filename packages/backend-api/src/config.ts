/**
 * Central config: loads the repo-root .env once and validates required vars.
 * Works from both src/ (tsx) and dist/ (node), since both sit two levels below
 * packages/backend-api/.
 */
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../../..', '.env') });
dotenv.config(); // also allow a package-local .env / real env vars

/**
 * `host.docker.internal` only resolves inside a container. When the same .env
 * is used outside Docker (npm run dev, create-user), point it at 127.0.0.1.
 */
function hostReachable(url: string): string {
  if (fs.existsSync('/.dockerenv')) return url;
  return url.replace('://host.docker.internal', '://127.0.0.1');
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`[config] Missing required environment variable: ${name}`);
  }
  return value;
}

/**
 * The JWT secret signs every login. Refuse to start with a short or
 * placeholder value: anyone who guesses it can sign in as any user.
 */
export function checkJwtSecret(secret: string): string | null {
  if (secret.length < 32) return 'must be at least 32 characters (generate one with: openssl rand -hex 32)';
  if (/change[-_ ]?me|your[-_ ]?secret|secret[-_ ]?key|example|placeholder|^(.)\1+$/i.test(secret)) {
    return 'looks like a placeholder; generate a random one with: openssl rand -hex 32';
  }
  if (new Set(secret).size < 10) return 'is not random enough (too few different characters)';
  return null;
}

const jwtSecret = required('JWT_SECRET');
const secretProblem = checkJwtSecret(jwtSecret);
if (secretProblem) {
  throw new Error(`[config] JWT_SECRET ${secretProblem}. The server will not start with a weak secret.`);
}

const num = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

export const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  supabaseUrl: hostReachable(required('SUPABASE_URL')),
  supabaseServiceRoleKey: required('SUPABASE_SERVICE_ROLE_KEY'),
  jwtSecret,
  isProduction: process.env.NODE_ENV === 'production',
  // Access tokens are short; the refresh token (stored hashed) renews them.
  accessTokenTtl: process.env.ACCESS_TOKEN_TTL || '15m',
  refreshTokenDays: num('REFRESH_TOKEN_DAYS', 14),
  // Login lockout: after LOGIN_MAX_FAILURES wrong passwords within the window,
  // further attempts get HTTP 429 until the window passes.
  loginMaxFailures: num('LOGIN_MAX_FAILURES', 5),
  loginMaxFailuresPerIp: num('LOGIN_MAX_FAILURES_PER_IP', 50),
  loginWindowMinutes: num('LOGIN_WINDOW_MINUTES', 15),
  uploadMaxMb: num('UPLOAD_MAX_MB', 50),
  // Assistant limits per teacher
  assistantMessagesPerHour: num('ASSISTANT_MESSAGES_PER_HOUR', 60),
  assistantMaxMessageChars: num('ASSISTANT_MAX_MESSAGE_CHARS', 1000),
  // CPD rules (agree these with the DIET; see docs/OPERATIONS.md)
  cpdSessionGapCapMinutes: num('CPD_SESSION_GAP_CAP_MINUTES', 5),
  cpdTrainingMinutes: num('CPD_TRAINING_MINUTES', 60),
  cpdYearlyTargetHours: num('CPD_YEARLY_TARGET_HOURS', 50),
  retentionDays: num('RETENTION_DAYS', 365),
  sentryDsn: process.env.SENTRY_DSN || '',
  smtpUrl: process.env.SMTP_URL || '',
  mailFrom: process.env.MAIL_FROM || '',
  escalationNotifyTo: process.env.ESCALATION_NOTIFY_TO || '',
  publicAppUrl: (process.env.PUBLIC_APP_URL || 'http://localhost:8080').replace(/\/$/, ''),
  aiServiceUrl: process.env.AI_SERVICE_URL || 'http://127.0.0.1:5001',
  storageBucket: process.env.SUPABASE_STORAGE_BUCKET || 'training-modules',
  corsOrigins: (process.env.CORS_ORIGINS ||
    'http://localhost:5173,http://127.0.0.1:5173,http://localhost:8080,http://127.0.0.1:8080')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
};
