import { useEffect, useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { DashboardLayout } from '@/layouts/DashboardLayout';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { adminApi } from '@/lib/adminApi';
import { toast } from '@/hooks/use-toast';

const fmt = (v: number | null) => (v == null ? '—' : `${v}%`);

export default function Reports({ onLogout }: { onLogout: () => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const yearAgo = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
  const [from, setFrom] = useState(yearAgo);
  const [to, setTo] = useState(today);
  const [report, setReport] = useState<any>(null);
  const [certs, setCerts] = useState<any[] | null>(null);

  const load = () => {
    setReport(null);
    adminApi.clusterReport(from, to).then(setReport).catch((e) => toast({ title: e.message, variant: 'destructive' }));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); adminApi.certificates().then(setCerts).catch(() => setCerts([])); }, []);

  return (
    <DashboardLayout title="Reports" subtitle="Cluster and DIET summaries for review meetings" onLogout={onLogout}>
      <div className="dashboard-card mb-6">
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <label className="text-sm">From<Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="mt-1 w-40" /></label>
          <label className="text-sm">To<Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="mt-1 w-40" /></label>
          <Button onClick={load}>Show</Button>
          <Button variant="outline" className="ml-auto" onClick={() => adminApi.exportClusterReport(from, to).catch((e) => toast({ title: e.message, variant: 'destructive' }))}>
            <Download className="mr-2 h-4 w-4" />CSV
          </Button>
        </div>
        {!report ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="py-2 pr-4">Cluster</th><th className="pr-4">Teachers</th><th className="pr-4">Active</th><th className="pr-4">Sessions</th>
                  <th className="pr-4">Answered</th><th className="pr-4">Resolved</th><th className="pr-4">Helpful</th>
                  <th className="pr-4">CPD hours</th><th className="pr-4">Avg / teacher</th><th className="pr-4">Escalations</th>
                </tr>
              </thead>
              <tbody>
                {report.clusters.map((c: any) => (
                  <tr key={c.cluster} className="border-b border-border last:border-0">
                    <td className="py-2 pr-4 font-medium">{c.cluster}</td><td className="pr-4">{c.teachers}</td><td className="pr-4">{c.activeTeachers}</td>
                    <td className="pr-4">{c.sessions}</td><td className="pr-4">{fmt(c.answeredPct)}</td><td className="pr-4">{fmt(c.resolvedPct)}</td>
                    <td className="pr-4">{fmt(c.helpfulPct)}</td><td className="pr-4">{c.cpdHours}</td>
                    <td className={`pr-4 ${c.avgCpdHoursPerTeacher >= report.cpdTargetHours ? 'font-semibold text-success' : ''}`}>{c.avgCpdHoursPerTeacher}</td>
                    <td className="pr-4">{c.escalations}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-3 text-xs text-muted-foreground">CPD target: {report.cpdTargetHours} hours per teacher per year (NEP 2020).</p>
          </div>
        )}
      </div>

      <div className="dashboard-card">
        <h3 className="mb-3 font-semibold">Certificates issued</h3>
        {!certs ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : certs.length === 0 ? (
          <p className="text-sm text-muted-foreground">None yet. Teachers download them from their Growth page.</p>
        ) : (
          <table className="w-full text-sm">
            <tbody>
              {certs.map((c) => (
                <tr key={c.id} className="border-b border-border last:border-0">
                  <td className="py-2 pr-4 font-mono text-xs">{c.code}</td>
                  <td className="pr-4">{c.teacherName}<span className="text-muted-foreground"> · {c.cluster}</span></td>
                  <td className="pr-4">{c.hours.toFixed(1)} h</td>
                  <td className="pr-4 text-muted-foreground">{String(c.issuedAt).slice(0, 10)}</td>
                  <td className="text-right">
                    <Button size="sm" variant="ghost" onClick={async () => { await adminApi.revokeCertificate(c.id, !c.revoked); setCerts(await adminApi.certificates()); }}>
                      {c.revoked ? 'Restore' : 'Revoke'}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </DashboardLayout>
  );
}
