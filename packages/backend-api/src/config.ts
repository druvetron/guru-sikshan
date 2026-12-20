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

export const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  supabaseUrl: hostReachable(required('SUPABASE_URL')),
  supabaseServiceRoleKey: required('SUPABASE_SERVICE_ROLE_KEY'),
  jwtSecret: required('JWT_SECRET'),
  aiServiceUrl: process.env.AI_SERVICE_URL || 'http://127.0.0.1:5001',
  storageBucket: process.env.SUPABASE_STORAGE_BUCKET || 'training-modules',
  corsOrigins: (process.env.CORS_ORIGINS ||
    'http://localhost:5173,http://127.0.0.1:5173,http://localhost:8080,http://127.0.0.1:8080')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
};
