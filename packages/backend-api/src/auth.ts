/**
 * JWT auth + role middleware shared by all route files.
 *
 * Roles:
 *   super_admin > admin   (dashboard users, from the `admins` table)
 *   teacher               (teacher app users, from the `teachers` table)
 */
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from './config.js';

export type Role = 'super_admin' | 'admin' | 'teacher';

export interface AuthUser {
  user_id: string;
  email: string;
  role: Role;
  permissions?: unknown;
}

/** Short-lived access token (ACCESS_TOKEN_TTL, default 15 minutes). */
export function signToken(payload: AuthUser, expiresIn: string | number = config.accessTokenTtl): string {
  const { user_id, email, role, permissions } = payload;
  return jwt.sign({ user_id, email, role, permissions }, config.jwtSecret, { expiresIn, algorithm: 'HS256' } as jwt.SignOptions);
}

/** The user id in a valid bearer token, without requiring one (for rate-limit keys). */
export function tokenUserId(req: Request): string | null {
  const h = req.headers.authorization;
  if (!h || !h.startsWith('Bearer ')) return null;
  try {
    return (jwt.verify(h.slice(7), config.jwtSecret, { algorithms: ['HS256'] }) as any).user_id || null;
  } catch {
    return null;
  }
}

export function getUser(req: Request): AuthUser | undefined {
  return (req as any).user;
}

export function requireAuth() {
  return (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, error: 'Missing or invalid authorization token' });
    }
    try {
      (req as any).user = jwt.verify(authHeader.split(' ')[1], config.jwtSecret, { algorithms: ['HS256'] });
      next();
    } catch {
      return res.status(401).json({ success: false, error: 'Invalid or expired token' });
    }
  };
}

function requireRole(roles: Role[], message: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = getUser(req);
    if (!user || !roles.includes(user.role)) {
      return res.status(403).json({ success: false, error: message });
    }
    next();
  };
}

export const requireSuperAdmin = () => requireRole(['super_admin'], 'Super admin access required');
export const requireAdminOrHigher = () => requireRole(['admin', 'super_admin'], 'Admin access required');
export const requireDashboardUser = () => requireRole(['admin', 'super_admin'], 'Dashboard access required');
export const requireTeacher = () => requireRole(['teacher'], 'Teacher access required');
