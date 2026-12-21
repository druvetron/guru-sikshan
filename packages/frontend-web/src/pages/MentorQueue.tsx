import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, Loader2, LifeBuoy } from 'lucide-react';
import { DashboardLayout } from '@/layouts/DashboardLayout';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { adminApi } from '@/lib/adminApi';
import { toast } from '@/hooks/use-toast';

const STATUS_CLS: Record<string, string> = {
  open: 'bg-warning/15 text-warning', in_progress: 'bg-primary/10 text-primary', resolved: 'bg-success/10 text-success',
};

export default function MentorQueue({ onLogout }: { onLogout: () => void }) {
  const [status, setStatus] = useState('active');
  const [tickets, setTickets] = useState<any[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const load = () => adminApi.tickets(status === 'all' ? undefined : status).then(setTickets)
    .catch((e) => toast({ title: e.message, variant: 'destructive' }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setTickets(null); load(); }, [status]);

  const update = async (id: string, body: any, msg: string) => {
    try { await adminApi.updateTicket(id, body); toast({ title: msg }); load(); }
    catch (e: any) { toast({ title: 'Could not update', description: e.message, variant: 'destructive' }); }
  };

  return (
    <DashboardLayout title="Mentor queue" subtitle="Teachers who asked for a person to help" onLogout={onLogout}>
      <div className="mb-4 flex justify-end">
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="active">Open + in progress</SelectItem>
            <SelectItem value="open">Not taken yet</SelectItem>
            <SelectItem value="in_progress">In progress</SelectItem>
            <SelectItem value="resolved">Resolved</SelectItem>
            <SelectItem value="all">All</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {!tickets ? <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /> : tickets.length === 0 ? (
        <div className="dashboard-card text-center text-muted-foreground"><LifeBuoy className="mx-auto mb-2 h-8 w-8 opacity-50" />Nothing here.</div>
      ) : (
        <ul className="space-y-3">
          {tickets.map((t) => (
            <li key={t.id} className="dashboard-card">
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{t.teacherName} <span className="text-sm font-normal text-muted-foreground">· {t.cluster} · {t.teacherEmail}</span></p>
                  <p className="mt-1 text-sm">{t.reason}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Raised {new Date(t.createdAt).toLocaleString()}
                    {t.dueAt && ` · due ${new Date(t.dueAt).toLocaleDateString()}`}
                    {t.overdue && <span className="font-semibold text-destructive"> · overdue</span>}
                    {t.assigneeName && ` · with ${t.assigneeName}`}
                  </p>
                </div>
                <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_CLS[t.status]}`}>{t.status.replace('_', ' ')}</span>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {t.status === 'open' && <Button size="sm" onClick={() => update(t.id, { status: 'in_progress', assignToMe: true }, 'Assigned to you')}>Take it</Button>}
                <Button size="sm" variant="outline" onClick={() => setOpen(open === t.id ? null : t.id)}>
                  <ChevronDown className={`mr-1 h-4 w-4 transition-transform ${open === t.id ? 'rotate-180' : ''}`} />Conversation
                </Button>
                {t.sessionId && <Button size="sm" variant="ghost" asChild><Link to={`/admin/sessions/${t.sessionId}`}>Full session</Link></Button>}
              </div>
              {open === t.id && (
                <div className="mt-3 space-y-3 border-t border-border pt-3">
                  <ul className="max-h-80 space-y-2 overflow-y-auto text-sm">
                    {(t.transcript || []).map((m: any, i: number) => (
                      <li key={i} className={m.role === 'user' ? 'text-foreground' : 'text-muted-foreground'}>
                        <b>{m.role === 'user' ? 'Teacher' : 'Assistant'}:</b> <span className="whitespace-pre-wrap">{m.content}</span>
                      </li>
                    ))}
                  </ul>
                  <Textarea rows={3} placeholder="Your advice or what you did (the teacher's DIET record)"
                    value={notes[t.id] ?? t.adminNote ?? ''} onChange={(e) => setNotes({ ...notes, [t.id]: e.target.value })} />
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => update(t.id, { adminNote: notes[t.id] ?? t.adminNote ?? '' }, 'Note saved')}>Save note</Button>
                    {t.status !== 'resolved' && (
                      <Button size="sm" onClick={() => update(t.id, { status: 'resolved', adminNote: notes[t.id] ?? t.adminNote ?? '' }, 'Marked resolved')}>Mark resolved</Button>
                    )}
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </DashboardLayout>
  );
}
