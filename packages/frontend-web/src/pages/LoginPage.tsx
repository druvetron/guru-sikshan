import React, { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { BookOpen, Eye, EyeOff, Loader2, AlertCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * One sign-in page for everyone. The Teacher / Admin switch only picks which
 * form label to show and which account table to try first; the server
 * decides the role from the account itself.
 */
export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [as, setAs] = useState<'teacher' | 'admin'>(() =>
    new URLSearchParams(location.search).get('as') === 'admin' ? 'admin' : 'teacher');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email || !password) {
      setError('Email and password are required.');
      return;
    }
    setBusy(true);
    try {
      const role = await login(email.trim(), password, as);
      const from = (location.state as any)?.from as string | undefined;
      const home = role === 'teacher' ? '/assistant' : '/admin';
      navigate(from && from.startsWith(home) ? from : home, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed. Check your details and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <div className="mb-4 inline-flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/10">
            <BookOpen className="h-8 w-8 text-primary" />
          </div>
          <h1 className="text-xl font-bold text-foreground">Guru Sikshan</h1>
          <p className="mt-1 text-sm text-muted-foreground">District Institute of Education and Training</p>
        </div>

        <div className="dashboard-card">
          <div role="tablist" aria-label="Sign in as" className="mb-6 grid grid-cols-2 rounded-xl bg-muted p-1">
            {(['teacher', 'admin'] as const).map((r) => (
              <button
                key={r}
                role="tab"
                type="button"
                aria-selected={as === r}
                onClick={() => setAs(r)}
                className={cn('rounded-lg py-2 text-sm font-medium transition-colors',
                  as === r ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
              >
                {r === 'teacher' ? 'Teacher' : 'DIET admin'}
              </button>
            ))}
          </div>

          {error && (
            <div className="mb-5 flex items-start gap-2 rounded-lg bg-destructive/10 p-3 text-sm text-destructive" role="alert">
              <AlertCircle size={16} className="mt-0.5 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="mb-1 block text-sm font-medium" htmlFor="email">
                {as === 'teacher' ? 'Your school email' : 'Admin email'}
              </label>
              <input id="email" type="email" autoComplete="email" required value={email}
                onChange={(e) => setEmail(e.target.value)} className="input-field w-full" disabled={busy} />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium" htmlFor="password">Password</label>
              <div className="relative">
                <input id="password" type={showPass ? 'text' : 'password'} autoComplete="current-password" required
                  value={password} onChange={(e) => setPassword(e.target.value)} className="input-field w-full pr-10" disabled={busy} />
                <button type="button" onClick={() => setShowPass((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  aria-label={showPass ? 'Hide password' : 'Show password'}>
                  {showPass ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>
            <button type="submit" disabled={busy} className="btn-primary flex w-full items-center justify-center gap-2">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              Sign in
            </button>
          </form>
          <p className="mt-4 text-center text-xs text-muted-foreground">
            {as === 'teacher' ? 'Your DIET gives you your login. Ask them if you have forgotten it.' : 'Admin accounts are created by a super admin.'}
          </p>
        </div>
      </div>
    </div>
  );
}

export default LoginPage;
