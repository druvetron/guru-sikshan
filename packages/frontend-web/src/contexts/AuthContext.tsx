import { createContext, useContext, useState, useEffect, ReactNode, useCallback } from 'react';
import {
  API_URL, Role, getAccessToken, getRole, getStoredUser, setSession, logoutEverywhere, authHeaders, updateStoredUser,
} from '@/lib/session';

export interface Teacher {
  id: string;
  name: string;
  email: string;
  cluster: string;
  employeeId: string;
  school?: string;
  subject?: string;
  consentAt?: string | null;
}

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: string;
  permissions: Record<string, boolean>;
}

interface AuthContextType {
  role: Role | null;
  user: AdminUser | Teacher | null;
  /** set when the signed-in account is a teacher */
  teacher: Teacher | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  login: (email: string, password: string, as: 'teacher' | 'admin') => Promise<Role>;
  logout: () => Promise<void>;
  hasCompletedOnboarding: boolean;
  completeOnboarding: () => void;
  acceptConsent: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

function toTeacher(t: any): Teacher {
  return {
    id: t.id, name: t.name, email: t.email, cluster: t.cluster, employeeId: t.employee_id ?? t.employeeId,
    school: t.school, subject: t.subject, consentAt: t.consent_at ?? t.consentAt ?? null,
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [role, setRole] = useState<Role | null>(null);
  const [user, setUser] = useState<AdminUser | Teacher | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [onboarded, setOnboarded] = useState(false);

  useEffect(() => {
    if (getAccessToken()) {
      setRole(getRole());
      setUser(getStoredUser());
    }
    setOnboarded(localStorage.getItem('onboarding_complete') === 'true');
    setIsLoading(false);
  }, []);

  const login = async (email: string, password: string, as: 'teacher' | 'admin'): Promise<Role> => {
    setError(null);
    const res = await fetch(`${API_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, as }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = json.error || 'Login failed';
      setError(message);
      throw new Error(message);
    }
    // The server decides the role from the account
    const signedInAs: Role = json.role;
    const u = signedInAs === 'teacher' ? toTeacher(json.teacher || json.user) : (json.admin || json.user);
    setSession({ accessToken: json.accessToken, refreshToken: json.refreshToken, role: signedInAs, user: u });
    setRole(signedInAs);
    setUser(u);
    return signedInAs;
  };

  const logout = async () => {
    await logoutEverywhere();
    setRole(null);
    setUser(null);
  };

  const completeOnboarding = () => {
    setOnboarded(true);
    localStorage.setItem('onboarding_complete', 'true');
  };

  const acceptConsent = useCallback(async () => {
    const res = await fetch(`${API_URL}/api/teacher/consent`, {
      method: 'POST', headers: authHeaders(), body: JSON.stringify({ accepted: true }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Could not save');
    updateStoredUser({ consentAt: json.consentAt });
    setUser((u) => (u ? { ...(u as Teacher), consentAt: json.consentAt } : u));
  }, []);

  return (
    <AuthContext.Provider value={{
      role, user, teacher: role === 'teacher' ? (user as Teacher) : null,
      isAuthenticated: !!user && !!role, isLoading, error, login, logout,
      hasCompletedOnboarding: onboarded, completeOnboarding, acceptConsent,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
}
