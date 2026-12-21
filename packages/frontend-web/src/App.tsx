import { ReactNode } from "react";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";

import { AuthProvider, useAuth } from '@/contexts/AuthContext';
import { LoginPage } from './pages/LoginPage';
import Verify from './pages/Verify';
import NotFound from "./pages/NotFound";

// Admin
import Dashboard from "./pages/Dashboard";
import Teachers from "./pages/Teachers";
import Feedback from "./pages/Feedback";
import Issues from "./pages/Issues";
import UploadModules from "./pages/UploadModules";
import LessonPlanner from "./pages/LessonPlanner";
import ModuleDetail from "./pages/ModuleDetail";
import IssueDetail from "./pages/IssueDetail";
import { AdminManagement } from '@/pages/AdminManagement';
import Sessions from './pages/Sessions';
import SessionDetail from './pages/SessionDetail';
import Insights from './pages/Insights';
import Evaluation from './pages/Evaluation';
import MentorQueue from './pages/MentorQueue';
import Reports from './pages/Reports';

// Teacher
import { FeedbackProvider } from '@/teacher/contexts/FeedbackContext';
import { TrainingProvider } from '@/teacher/contexts/TrainingContext';
import { ConsentGate } from '@/teacher/components/ConsentGate';
import AssistantHome from '@/teacher/pages/AssistantHome';
import AssistantSession from '@/teacher/pages/AssistantSession';
import Growth from '@/teacher/pages/Growth';
import History from '@/teacher/pages/History';
import Settings from '@/teacher/pages/Settings';
import EditProfile from '@/teacher/pages/EditProfile';
import Onboarding from '@/teacher/pages/Onboarding';
import Tutorial from '@/teacher/pages/Tutorial';
import Training from '@/teacher/pages/Training';
import TrainingDetail from '@/teacher/pages/TrainingDetail';
import FeedbackDetail from '@/teacher/pages/FeedbackDetail';

const queryClient = new QueryClient();

function Loading() {
  return (
    <div className="flex h-screen items-center justify-center bg-background">
      <div className="text-center">
        <div className="inline-block h-12 w-12 animate-spin rounded-full border-b-2 border-primary" />
        <p className="mt-4 text-muted-foreground">Loading…</p>
      </div>
    </div>
  );
}

/** Signed-in users with the right role only; others go to sign in or to their own home. */
function RequireRole({ role, children }: { role: 'teacher' | 'admin'; children: ReactNode }) {
  const { isAuthenticated, isLoading, role: current } = useAuth();
  const location = useLocation();
  if (isLoading) return <Loading />;
  if (!isAuthenticated) return <Navigate to={`/login${role === 'admin' ? '?as=admin' : ''}`} state={{ from: location.pathname }} replace />;
  const isTeacher = current === 'teacher';
  if (role === 'teacher' && !isTeacher) return <Navigate to="/admin" replace />;
  if (role === 'admin' && isTeacher) return <Navigate to="/assistant" replace />;
  return <>{children}</>;
}

function Home() {
  const { isAuthenticated, isLoading, role } = useAuth();
  if (isLoading) return <Loading />;
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  return <Navigate to={role === 'teacher' ? '/assistant' : '/admin'} replace />;
}

function LoginRoute() {
  const { isAuthenticated, isLoading, role } = useAuth();
  if (isLoading) return <Loading />;
  if (isAuthenticated) return <Navigate to={role === 'teacher' ? '/assistant' : '/admin'} replace />;
  return <LoginPage />;
}

function TeacherArea({ children }: { children: ReactNode }) {
  return (
    <RequireRole role="teacher">
      <ConsentGate>
        <FeedbackProvider>
          <TrainingProvider>{children}</TrainingProvider>
        </FeedbackProvider>
      </ConsentGate>
    </RequireRole>
  );
}

function AppRoutes() {
  const { logout } = useAuth();
  const admin = (el: ReactNode) => <RequireRole role="admin">{el}</RequireRole>;
  const teacher = (el: ReactNode) => <TeacherArea>{el}</TeacherArea>;

  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/login" element={<LoginRoute />} />
      <Route path="/verify/:code" element={<Verify />} />

      {/* Teacher */}
      <Route path="/assistant" element={teacher(<AssistantHome />)} />
      <Route path="/assistant/s/:id" element={teacher(<AssistantSession />)} />
      <Route path="/assistant/growth" element={teacher(<Growth />)} />
      <Route path="/assistant/history" element={teacher(<History />)} />
      <Route path="/assistant/issues/:id" element={teacher(<FeedbackDetail />)} />
      <Route path="/assistant/training" element={teacher(<Training />)} />
      <Route path="/assistant/training/:id" element={teacher(<TrainingDetail />)} />
      <Route path="/assistant/settings" element={teacher(<Settings />)} />
      <Route path="/assistant/profile" element={teacher(<EditProfile />)} />
      <Route path="/assistant/tutorial" element={teacher(<Tutorial />)} />
      <Route path="/assistant/onboarding" element={teacher(<Onboarding />)} />

      {/* Admin */}
      <Route path="/admin" element={admin(<Dashboard onLogout={logout} />)} />
      <Route path="/admin/modules" element={admin(<UploadModules onLogout={logout} />)} />
      <Route path="/admin/modules/:id" element={admin(<ModuleDetail onLogout={logout} />)} />
      <Route path="/admin/sessions" element={admin(<Sessions onLogout={logout} />)} />
      <Route path="/admin/sessions/:id" element={admin(<SessionDetail onLogout={logout} />)} />
      <Route path="/admin/insights" element={admin(<Insights onLogout={logout} />)} />
      <Route path="/admin/evaluation" element={admin(<Evaluation onLogout={logout} />)} />
      <Route path="/admin/mentor-queue" element={admin(<MentorQueue onLogout={logout} />)} />
      <Route path="/admin/reports" element={admin(<Reports onLogout={logout} />)} />
      <Route path="/admin/teachers" element={admin(<Teachers onLogout={logout} />)} />
      <Route path="/admin/issues" element={admin(<Issues onLogout={logout} />)} />
      <Route path="/admin/issues/:id" element={admin(<IssueDetail onLogout={logout} />)} />
      <Route path="/admin/feedback" element={admin(<Feedback onLogout={logout} />)} />
      <Route path="/admin/lessons" element={admin(<LessonPlanner onLogout={logout} />)} />
      <Route path="/admin/admins" element={admin(<AdminManagement onLogout={logout} />)} />

      {/* Old teacher-app links */}
      <Route path="/dashboard" element={<Navigate to="/assistant" replace />} />
      <Route path="/report" element={<Navigate to="/assistant" replace />} />
      <Route path="/history" element={<Navigate to="/assistant/history" replace />} />
      <Route path="/training" element={<Navigate to="/assistant/training" replace />} />
      <Route path="/settings" element={<Navigate to="/assistant/settings" replace />} />

      {/* Old dashboard links */}
      {['modules', 'teachers', 'issues', 'feedback', 'lessons', 'admins'].map((p) => (
        <Route key={p} path={`/${p}/*`} element={<ToAdmin />} />
      ))}

      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

/** /issues/123 → /admin/issues/123 */
function ToAdmin() {
  const { pathname, search } = useLocation();
  return <Navigate to={`/admin${pathname}${search}`} replace />;
}

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <BrowserRouter>
        <AuthProvider>
          <AppRoutes />
        </AuthProvider>
      </BrowserRouter>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
