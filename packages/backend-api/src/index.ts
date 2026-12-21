import * as Sentry from '@sentry/node';
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { config } from './config.js';
import { requireAuth, requireDashboardUser } from './auth.js';
import { securityHeaders, apiLimiter } from './security.js';
import { supabase } from './supabaseClient.js';
import authRoutes from './auth-routes.js';
import teacherRoutes from './teacher-routes.js';
import dashboardRoutes from './dashboard-routes.js';
import insightsRoutes from './insights-routes.js';
import adminRoutes from './admin-routes.js';
import assistantRoutes from './assistant-routes.js';
import pdRoutes, { verifyCertificate } from './pd-routes.js';

if (config.sentryDsn) {
  Sentry.init({ dsn: config.sentryDsn, environment: process.env.APP_ENV || process.env.NODE_ENV });
}

const app = express();
app.disable('x-powered-by');
// Behind Caddy/nginx: trust the first proxy so req.ip (rate limits, lockout) is the real client
app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1));

app.use(securityHeaders);
app.use(cors({
  origin(origin, callback) {
    // Same-origin requests (production, behind the proxy) send no Origin header
    if (!origin || config.corsOrigins.includes(origin)) return callback(null, true);
    console.error(`[CORS] BLOCKED: ${origin}`);
    return callback(new Error('CORS blocked'), false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
  optionsSuccessStatus: 200,
  maxAge: 86400,
}));

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

app.use((req, _res, next) => {
  if (req.path !== '/health') console.log(`${req.method} ${req.path}`);
  next();
});

async function health(_req: Request, res: Response) {
  // "ok" only when the database answers too, so compose/monitoring see real outages
  const { error } = await supabase.from('admins').select('id', { head: true, count: 'exact' }).limit(1);
  res.status(error ? 503 : 200).json({
    status: error ? 'degraded' : 'ok', service: 'backend-api', database: error ? 'unreachable' : 'ok',
    timestamp: new Date().toISOString(),
  });
}
app.get('/health', health);
app.get('/api/health', health);

app.use('/api', apiLimiter);

// Dashboard-only areas: an admin/super_admin token is required everywhere
// except the admin login endpoint. Teacher tokens are rejected here.
const dashboardGuard = [requireAuth(), requireDashboardUser()];
const adminGuard = (req: Request, res: Response, next: NextFunction) => {
  if (req.path === '/auth/login') return next();
  dashboardGuard[0](req, res, () => dashboardGuard[1](req, res, next));
};

app.use('/api/auth', authRoutes);
app.get('/api/verify/:code', verifyCertificate);
app.use('/api/teacher', teacherRoutes);
app.use('/api/assistant', assistantRoutes);
app.use('/api/pd', pdRoutes);
app.use('/api/dashboard', ...dashboardGuard, insightsRoutes, dashboardRoutes);
app.use('/api/admin', adminGuard, adminRoutes);

app.use((req, res) => {
  res.status(404).json({ error: 'Route not found', path: req.path });
});

if (config.sentryDsn) Sentry.setupExpressErrorHandler(app);

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[Error]:', err);
  const status = err.status || err.statusCode || 500;
  // Never leak internals in production
  res.status(status).json({ error: status < 500 || !config.isProduction ? err.message || 'Error' : 'Internal server error' });
});

// Data retention: once at start and then daily, delete assistant sessions and
// retrieval logs older than RETENTION_DAYS.
async function purgeOldData() {
  const { data, error } = await supabase.rpc('purge_old_sessions', { retention_days: config.retentionDays });
  if (error) console.warn('[Retention] purge failed:', error.message);
  else if (data) console.log(`[Retention] removed ${data} session(s) older than ${config.retentionDays} days`);
}
setTimeout(purgeOldData, 30_000).unref();
setInterval(purgeOldData, 24 * 3600 * 1000).unref();

app.listen(config.port, '0.0.0.0', () => {
  console.log(`\nBackend running on port ${config.port}`);
  console.log(`AI service: ${config.aiServiceUrl}`);
  console.log(`CORS origins: ${config.corsOrigins.join(', ')}\n`);
});
