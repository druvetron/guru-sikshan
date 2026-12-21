/**
 * One login for both roles  (/api/auth/*)
 *
 *   POST /api/auth/login    { email, password, as? }  → access + refresh token
 *   POST /api/auth/refresh  { refreshToken }          → new pair (old one revoked)
 *   POST /api/auth/logout   { refreshToken }          → revokes it
 *
 * `as` only says which account table to look in first (the Teacher/Admin
 * choice on the login page). The role in the token always comes from the
 * account row, never from the browser.
 */
import { Router, Request, Response } from 'express';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import { supabase } from './supabaseClient.js';
import { config } from './config.js';
import { signToken, AuthUser, Role } from './auth.js';
import { loginLockout, recordLoginFailure, clearLoginFailures, validateBody, schemas } from './security.js';

const router = Router();

// A real bcrypt hash of a random string: comparing against it when the email
// is unknown keeps the response time the same, so emails cannot be probed.
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);

type Account =
  | { kind: 'teacher'; row: any }
  | { kind: 'admin'; row: any };

async function findAccount(email: string, prefer?: 'teacher' | 'admin'): Promise<Account | null> {
  const order: Array<'teacher' | 'admin'> = prefer === 'admin' ? ['admin', 'teacher'] : ['teacher', 'admin'];
  for (const kind of order) {
    const table = kind === 'admin' ? 'admins' : 'teachers';
    const { data } = await supabase.from(table).select('*').eq('email', email).maybeSingle();
    if (data) return { kind, row: data } as Account;
  }
  return null;
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** Create a refresh token for a user; only its hash is stored. */
export async function issueRefreshToken(req: Request, userId: string, role: Role): Promise<string> {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + config.refreshTokenDays * 24 * 3600 * 1000);
  const { error } = await supabase.from('auth_refresh_tokens').insert({
    user_id: userId, role, token_hash: sha256(token), expires_at: expires.toISOString(),
    user_agent: String(req.headers['user-agent'] || '').slice(0, 300), ip: req.ip,
  });
  if (error) throw error;
  return token;
}

/** Sign a user out everywhere (password change, deactivation, "log out all"). */
export async function revokeAllRefreshTokens(userId: string): Promise<void> {
  await supabase.from('auth_refresh_tokens').update({ revoked_at: new Date().toISOString() })
    .eq('user_id', userId).is('revoked_at', null);
}

function publicTeacher(row: any) {
  const { password_hash, ...rest } = row;
  return rest;
}

function publicAdmin(row: any) {
  return { id: row.id, name: row.name, email: row.email, role: row.role, permissions: row.permissions };
}

/** Shared by /api/auth/login and the old per-role login URLs. */
export async function handleLogin(req: Request, res: Response, prefer?: 'teacher' | 'admin') {
  const { email, password } = req.body as { email: string; password: string; as?: 'teacher' | 'admin' };
  try {
    const account = await findAccount(email, prefer ?? req.body.as);
    const hash = account?.row?.password_hash || DUMMY_HASH;
    const ok = await bcrypt.compare(password, hash);
    const active = account ? account.row.is_active !== false : false;

    if (!account || !ok || !account.row.password_hash) {
      recordLoginFailure(req);
      return res.status(401).json({ success: false, error: 'Invalid email or password' });
    }
    if (!active) {
      return res.status(403).json({ success: false, error: 'This account is disabled. Please contact your DIET admin.' });
    }
    clearLoginFailures(req);

    const role: Role = account.kind === 'teacher' ? 'teacher' : account.row.role;
    const user: AuthUser = {
      user_id: account.row.id, email: account.row.email, role,
      ...(account.kind === 'admin' ? { permissions: account.row.permissions } : {}),
    };
    const accessToken = signToken(user);
    const refreshToken = await issueRefreshToken(req, account.row.id, role);
    const now = new Date().toISOString();

    if (account.kind === 'admin') {
      await supabase.from('admins').update({ last_login: now }).eq('id', account.row.id);
      await supabase.from('admin_activity_logs').insert({ admin_id: account.row.id, action: 'login', ip_address: req.ip });
    } else {
      await supabase.from('teachers').update({ last_login: now }).eq('id', account.row.id);
    }

    return res.json({
      success: true,
      role,
      accessToken,
      refreshToken,
      expiresIn: config.accessTokenTtl,
      // older clients read these names
      token: accessToken,
      accToken: accessToken,
      ...(account.kind === 'admin' ? { admin: publicAdmin(account.row) } : { teacher: publicTeacher(account.row) }),
      user: account.kind === 'admin' ? publicAdmin(account.row) : publicTeacher(account.row),
    });
  } catch (error) {
    console.error('[Auth] Login error:', error);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
}

router.post('/login', loginLockout, validateBody(schemas.login), (req, res) => handleLogin(req, res));

router.post('/refresh', validateBody(schemas.refresh), async (req: Request, res: Response) => {
  try {
    const { data: row } = await supabase.from('auth_refresh_tokens').select('*')
      .eq('token_hash', sha256(req.body.refreshToken)).maybeSingle();
    if (!row || row.revoked_at || new Date(row.expires_at) < new Date()) {
      // A revoked token being reused may mean it was stolen: sign that user out everywhere.
      if (row?.revoked_at && row.replaced_by) await revokeAllRefreshTokens(row.user_id);
      return res.status(401).json({ success: false, error: 'Session expired. Please sign in again.' });
    }

    const table = row.role === 'teacher' ? 'teachers' : 'admins';
    const { data: account } = await supabase.from(table).select('*').eq('id', row.user_id).maybeSingle();
    if (!account || account.is_active === false) {
      await revokeAllRefreshTokens(row.user_id);
      return res.status(401).json({ success: false, error: 'Account not available. Please sign in again.' });
    }

    const role: Role = row.role === 'teacher' ? 'teacher' : account.role;
    const accessToken = signToken({
      user_id: account.id, email: account.email, role,
      ...(role !== 'teacher' ? { permissions: account.permissions } : {}),
    });
    const refreshToken = await issueRefreshToken(req, account.id, role);
    const { data: next } = await supabase.from('auth_refresh_tokens').select('id')
      .eq('token_hash', sha256(refreshToken)).maybeSingle();
    await supabase.from('auth_refresh_tokens')
      .update({ revoked_at: new Date().toISOString(), replaced_by: next?.id || null }).eq('id', row.id);

    res.json({ success: true, role, accessToken, refreshToken, expiresIn: config.accessTokenTtl });
  } catch (error) {
    console.error('[Auth] Refresh error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

router.post('/logout', async (req: Request, res: Response) => {
  const token = String(req.body?.refreshToken || '');
  if (token) {
    await supabase.from('auth_refresh_tokens').update({ revoked_at: new Date().toISOString() })
      .eq('token_hash', sha256(token)).is('revoked_at', null);
  }
  res.json({ success: true });
});

export default router;
