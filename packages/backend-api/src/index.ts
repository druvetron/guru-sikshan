import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { config } from './config.js';
import { requireAuth, requireDashboardUser } from './auth.js';
import teacherRoutes from './teacher-routes.js';
import dashboardRoutes from './dashboard-routes.js';
import adminRoutes from './admin-routes.js';

const app = express();

app.use(cors({
  origin(origin, callback) {
    // Allow same-origin / curl (no Origin header) and the configured frontends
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
app.use(express.urlencoded({ extended: true }));

app.use((req, _res, next) => {
  console.log(`${req.method} ${req.path}`);
  next();
});

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'backend-api', timestamp: new Date().toISOString() });
});

// Dashboard-only areas: an admin/super_admin token is required everywhere
// except the admin login endpoint. Teacher tokens are rejected here.
const dashboardGuard = [requireAuth(), requireDashboardUser()];
const adminGuard = (req: Request, res: Response, next: NextFunction) => {
  if (req.path === '/auth/login') return next();
  dashboardGuard[0](req, res, () => dashboardGuard[1](req, res, next));
};

app.use('/api/teacher', teacherRoutes);
app.use('/api/dashboard', ...dashboardGuard, dashboardRoutes);
app.use('/api/admin', adminGuard, adminRoutes);

app.use((req, res) => {
  res.status(404).json({ error: 'Route not found', path: req.path });
});

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[Error]:', err);
  res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
});

app.listen(config.port, '0.0.0.0', () => {
  console.log(`\nBackend running on port ${config.port}`);
  console.log(`AI service: ${config.aiServiceUrl}`);
  console.log(`CORS origins: ${config.corsOrigins.join(', ')}\n`);
});
