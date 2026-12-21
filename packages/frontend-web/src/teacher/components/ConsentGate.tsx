import { ReactNode, useState } from 'react';
import { ShieldCheck, Loader2 } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { toast } from '@/hooks/use-toast';

/**
 * Shown once, before a teacher's first use: what is stored and why
 * (Digital Personal Data Protection Act 2023 — notice and consent).
 */
export function ConsentGate({ children }: { children: ReactNode }) {
  const { teacher, acceptConsent, logout } = useAuth();
  const [agree, setAgree] = useState(false);
  const [saving, setSaving] = useState(false);

  if (!teacher || teacher.consentAt) return <>{children}</>;

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="dashboard-card w-full max-w-lg">
        <ShieldCheck className="h-9 w-9 text-primary" />
        <h1 className="mt-2 text-xl font-semibold">Before you start</h1>
        <p className="mt-1 text-sm text-muted-foreground">Guru Sikshan is run by your DIET. Here is what it keeps about you.</p>
        <ul className="mt-4 list-disc space-y-2 pl-5 text-sm">
          <li>Your name, email, school and cluster, to sign you in and group reports.</li>
          <li>The questions you ask, the answers and sources shown, and whether they helped. DIET staff read these to improve training and to help you.</li>
          <li>Time you spend in the assistant and in trainings, to count your CPD hours.</li>
          <li>Chats are deleted automatically after one year. Reports use totals, not your words.</li>
          <li>Questions are sent to Google's Gemini service to write answers. Do not type students' names or private details.</li>
          <li>You can ask your DIET to see, correct or delete your data at any time.</li>
        </ul>
        <div className="mt-5 flex items-start gap-2">
          <Checkbox id="consent" checked={agree} onCheckedChange={(v) => setAgree(v === true)} />
          <Label htmlFor="consent" className="text-sm leading-snug">I have read this and agree to my data being used this way.</Label>
        </div>
        <div className="mt-5 flex justify-between gap-2">
          <Button variant="ghost" onClick={() => logout()}>Sign out</Button>
          <Button disabled={!agree || saving} onClick={async () => {
            setSaving(true);
            try { await acceptConsent(); } catch (e: any) {
              toast({ title: 'Could not save', description: e.message, variant: 'destructive' });
            } finally { setSaving(false); }
          }}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Continue
          </Button>
        </div>
      </div>
    </div>
  );
}

export default ConsentGate;
