import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { API_URL, SESSION_KEY, TOKEN_KEY } from '@/lib/api';

export interface Teacher {
  id: string;
  name: string;
  email: string;
  cluster: string;
  employeeId: string;
}

interface AuthContextType {
  teacher: Teacher | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<boolean>;
  logout: () => void;
  hasCompletedOnboarding: boolean;
  completeOnboarding: () => void;
  error: string | null;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);


export function AuthProvider({ children }: { children: ReactNode }) {
  const [teacher, setTeacher] = useState<Teacher | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [hasCompletedOnboarding, setHasCompletedOnboarding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const stored = localStorage.getItem(SESSION_KEY);
    const token = localStorage.getItem(TOKEN_KEY);
    const onboarding = localStorage.getItem('onboarding_complete');

    // Sessions from before JWT auth have no token: make the teacher log in again
    if (stored && !token) {
      localStorage.removeItem(SESSION_KEY);
    } else if (stored) {
      try {
        setTeacher(JSON.parse(stored));
      } catch (e) {
        console.error('Error parsing stored session:', e);
        localStorage.removeItem(SESSION_KEY);
      }
    }
    
    if (onboarding === 'true') {
      setHasCompletedOnboarding(true);
    }
    
    setIsLoading(false);
  }, []);

  const login = async (email: string, password: string): Promise<boolean> => {
    setIsLoading(true);
    setError(null);
    
    try {
      const response = await fetch(`${API_URL}/api/teacher/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email, password }),
      });

      const data = await response.json();

      if (!response.ok) {
        setError(data.error || 'Login failed');
        setIsLoading(false);
        return false;
      }

      if (data.success && data.teacher && data.token) {
        const t: Teacher = {
          id: data.teacher.id,
          name: data.teacher.name,
          email: data.teacher.email,
          cluster: data.teacher.cluster,
          employeeId: data.teacher.employee_id ?? data.teacher.employeeId,
        };
        setTeacher(t);
        localStorage.setItem(TOKEN_KEY, data.token);
        localStorage.setItem(SESSION_KEY, JSON.stringify(t));
        setIsLoading(false);
        return true;
      }

      setError('Invalid response from server');
      setIsLoading(false);
      return false;
    } catch (err) {
      console.error('Login error:', err);
      setError('Network error. Please check your connection.');
      setIsLoading(false);
      return false;
    }
  };

  const logout = () => {
    setTeacher(null);
    localStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(TOKEN_KEY);
    setError(null);
  };

  const completeOnboarding = () => {
    setHasCompletedOnboarding(true);
    localStorage.setItem('onboarding_complete', 'true');
  };

  return (
    <AuthContext.Provider value={{
      teacher,
      isAuthenticated: !!teacher,
      isLoading,
      login,
      logout,
      hasCompletedOnboarding,
      completeOnboarding,
      error,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
