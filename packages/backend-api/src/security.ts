/**
 * Request-level protection: security headers, rate limits, login lockout,
 * body validation and PDF upload checks.
 */
import { Request, Response, NextFunction, RequestHandler } from 'express';
import helmet from 'helmet';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { z, ZodTypeAny } from 'zod';
import { config } from './config.js';
import { getUser, tokenUserId } from './auth.js';

/** Security headers. The API serves JSON only, so the CSP can be strict. */
export const securityHeaders = helmet({
  contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
  crossOriginResourcePolicy: { policy: 'same-site' },
});

/**
 * Broad limit for every API call: per signed-in user, or per IP when signed
 * out (teachers in one school often share one IP address).
 */
export const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: Number(process.env.API_REQUESTS_PER_MINUTE) || 300,
  keyGenerator: (req) => {
    const uid = tokenUserId(req);
    return uid ? `u:${uid}` : ipKeyGenerator(req.ip || '');
  },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests. Please slow down.' },
});

/** Per-teacher limit for assistant questions and follow-ups (each one calls Gemini). */
export const assistantLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: config.assistantMessagesPerHour,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => getUser(req)?.user_id || ipKeyGenerator(req.ip || ''),
  message: { success: false, error: 'You have asked a lot of questions this hour. Please try again a little later.' },
});

// ── Login lockout ────────────────────────────────────────────────────────────
// Wrong passwords are counted per email and per IP. An email is locked after
// loginMaxFailures failures inside the window; an IP only after
// loginMaxFailuresPerIp, because a whole school often shares one IP address.
// Locked attempts get HTTP 429 until the oldest failure leaves the window. In memory: fine for one backend
// instance; use a shared store (Redis) if you run several.

const failures = new Map<string, number[]>();

function recent(key: string, now = Date.now()): number[] {
  const windowMs = config.loginWindowMinutes * 60 * 1000;
  const list = (failures.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length) failures.set(key, list); else failures.delete(key);
  return list;
}

function keysFor(req: Request): string[] {
  const email = String(req.body?.email || '').trim().toLowerCase();
  return [`ip:${req.ip}`, ...(email ? [`email:${email}`] : [])];
}

/** Middleware: refuse the attempt while the email or IP is locked out. */
export function loginLockout(req: Request, res: Response, next: NextFunction) {
  const windowMs = config.loginWindowMinutes * 60 * 1000;
  for (const key of keysFor(req)) {
    const list = recent(key);
    const max = key.startsWith('ip:') ? config.loginMaxFailuresPerIp : config.loginMaxFailures;
    if (list.length >= max) {
      const retryAfter = Math.ceil((list[0] + windowMs - Date.now()) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        success: false,
        error: `Too many wrong attempts. Try again in ${Math.ceil(retryAfter / 60)} minute(s).`,
      });
    }
  }
  next();
}

export function recordLoginFailure(req: Request) {
  const now = Date.now();
  for (const key of keysFor(req)) failures.set(key, [...recent(key, now), now]);
}

export function clearLoginFailures(req: Request) {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (email) failures.delete(`email:${email}`);
}

/** Test helper */
export function resetLoginFailures() {
  failures.clear();
}

// ── Validation ───────────────────────────────────────────────────────────────

/** Validate req.body with a zod schema; 400 with the first problem otherwise. */
export function validateBody(schema: ZodTypeAny): RequestHandler {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
      return res.status(400).json({ success: false, error: `${where}${issue?.message || 'Invalid request'}` });
    }
    req.body = parsed.data;
    next();
  };
}

export const schemas = {
  login: z.object({
    email: z.string().trim().toLowerCase().email('Enter a valid email').max(200),
    password: z.string().min(1, 'Password is required').max(200),
    as: z.enum(['teacher', 'admin']).optional(),
  }),
  refresh: z.object({ refreshToken: z.string().min(20).max(200) }),
  startSession: z.object({
    question: z.string().trim().min(5, 'Please describe the problem in a few words').max(config.assistantMaxMessageChars),
    category: z.enum(['academic', 'infrastructure', 'administrative', 'safety', 'technology', 'other']).optional(),
    parentSessionId: z.string().uuid().optional(),
  }),
  message: z.object({
    message: z.string().trim().min(1).max(config.assistantMaxMessageChars),
  }),
  endSession: z.object({
    helpful: z.boolean().optional(),
    resolved: z.boolean().optional(),
    note: z.string().trim().max(1000).optional(),
    reflection: z.string().trim().max(2000).optional(),
  }),
  agent: z.object({
    instruction: z.string().trim().max(config.assistantMaxMessageChars).optional(),
  }),
};

// ── Uploads ──────────────────────────────────────────────────────────────────

/** True when the file really is a PDF (starts with "%PDF-"), whatever its name says. */
export function isPdfSignature(head: Buffer): boolean {
  return head.length >= 5 && head.subarray(0, 5).toString('latin1') === '%PDF-';
}
