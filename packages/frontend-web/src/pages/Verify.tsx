import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Award, BadgeCheck, Loader2, XCircle } from 'lucide-react';
import { API_URL } from '@/lib/session';

/** Public page: anyone can check a certificate code. */
export default function Verify() {
  const { code = '' } = useParams();
  const [state, setState] = useState<{ loading: boolean; valid?: boolean; revoked?: boolean; cert?: any }>({ loading: true });

  useEffect(() => {
    fetch(`${API_URL}/api/verify/${encodeURIComponent(code)}`)
      .then((r) => r.json())
      .then((b) => setState({ loading: false, valid: b.valid, revoked: b.revoked, cert: b.certificate }))
      .catch(() => setState({ loading: false, valid: false }));
  }, [code]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="dashboard-card w-full max-w-md text-center">
        <Award className="mx-auto h-10 w-10 text-primary" />
        <h1 className="mt-2 text-lg font-semibold">Certificate check</h1>
        <p className="font-mono text-sm text-muted-foreground">{code}</p>
        {state.loading ? (
          <Loader2 className="mx-auto mt-6 h-6 w-6 animate-spin text-muted-foreground" />
        ) : state.valid && state.cert ? (
          <div className="mt-6 space-y-1">
            <p className="flex items-center justify-center gap-2 font-semibold text-success"><BadgeCheck className="h-5 w-5" />Valid</p>
            <p className="text-lg font-semibold">{state.cert.teacherName}</p>
            <p className="text-sm text-muted-foreground">{[state.cert.school, state.cert.cluster].filter(Boolean).join(' · ')}</p>
            <p className="pt-2 text-sm">{state.cert.hours.toFixed(1)} hours of professional development</p>
            <p className="text-sm text-muted-foreground">{state.cert.periodStart} to {state.cert.periodEnd}</p>
            <p className="text-xs text-muted-foreground">Issued {String(state.cert.issuedAt).slice(0, 10)}</p>
          </div>
        ) : (
          <p className="mt-6 flex items-center justify-center gap-2 font-semibold text-destructive">
            <XCircle className="h-5 w-5" />{state.revoked ? 'This certificate was revoked.' : 'No certificate with this code.'}
          </p>
        )}
      </div>
    </div>
  );
}
