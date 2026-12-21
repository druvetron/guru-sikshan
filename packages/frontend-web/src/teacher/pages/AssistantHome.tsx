import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import { ArrowRight, BookOpen, CheckCircle2, Loader2, MessageCircleQuestion, SearchX } from 'lucide-react';
import { MobileLayout } from '@/teacher/components/TeacherLayout';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { assistantApi, AssistantSession } from '@/lib/assistantApi';
import { toast } from '@/hooks/use-toast';

const EXAMPLES = [
  'Students do not listen when I explain. How do I get their attention?',
  'How can I teach decision making to Class 8 students?',
  'Some children are very shy and never speak in class. What can I do?',
];

export default function AssistantHome() {
  const { teacher } = useAuth();
  const navigate = useNavigate();
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [sessions, setSessions] = useState<AssistantSession[] | null>(null);

  useEffect(() => {
    assistantApi.list(20).then(setSessions).catch(() => setSessions([]));
  }, []);

  const ask = async (q = question) => {
    const text = q.trim();
    if (text.length < 5) {
      toast({ title: 'Please write a little more', description: 'Describe the problem in a sentence or two.' });
      return;
    }
    setAsking(true);
    try {
      const session = await assistantApi.start(text);
      navigate(`/assistant/s/${session.id}`, { state: { session } });
    } catch (err: any) {
      toast({ title: 'Could not ask', description: err.message, variant: 'destructive' });
      setAsking(false);
    }
  };

  const firstName = (teacher?.name || '').split(' ')[0];

  return (
    <MobileLayout>
      <div className="mx-auto max-w-3xl px-4 py-6 md:py-10">
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-foreground md:text-3xl">
            {firstName ? `Namaste, ${firstName}` : 'Namaste'}
          </h1>
          <p className="mt-1 text-muted-foreground">
            Ask about a classroom problem. Answers come only from your DIET's books, with the page they are on.
          </p>
        </div>

        <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
          <Textarea
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) ask();
            }}
            placeholder="What is happening in your classroom?"
            maxLength={1000}
            rows={4}
            disabled={asking}
            className="resize-none border-0 bg-transparent p-1 text-base shadow-none focus-visible:ring-0"
          />
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="text-xs text-muted-foreground">{question.length}/1000</span>
            <Button onClick={() => ask()} disabled={asking || question.trim().length < 5} size="lg">
              {asking ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Searching the library…</> : <>Ask <ArrowRight className="ml-2 h-4 w-4" /></>}
            </Button>
          </div>
        </div>

        {!asking && question.length === 0 && (
          <div className="mt-4 flex flex-wrap gap-2">
            {EXAMPLES.map((ex) => (
              <button
                key={ex}
                onClick={() => setQuestion(ex)}
                className="rounded-full border border-border bg-background px-3 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:border-primary hover:text-foreground"
              >
                {ex}
              </button>
            ))}
          </div>
        )}

        <section className="mt-10">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">Recent sessions</h2>
          {sessions === null ? (
            <div className="space-y-2">
              {[0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-muted" />)}
            </div>
          ) : sessions.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
              <MessageCircleQuestion className="mx-auto mb-2 h-8 w-8 opacity-50" />
              Your questions and answers will appear here.
            </div>
          ) : (
            <ul className="space-y-2">
              {sessions.map((s) => (
                <li key={s.id}>
                  <button
                    onClick={() => navigate(`/assistant/s/${s.id}`)}
                    className="flex w-full items-start gap-3 rounded-xl border border-border bg-card p-3 text-left transition-colors hover:border-primary/50"
                  >
                    <span className="mt-0.5">
                      {s.verdict === 'answered'
                        ? <BookOpen className="h-5 w-5 text-primary" />
                        : <SearchX className="h-5 w-5 text-muted-foreground" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 text-sm font-medium text-foreground">{s.question}</span>
                      <span className="mt-1 block truncate text-xs text-muted-foreground">
                        {s.verdict === 'answered' && s.source?.document
                          ? `${s.source.document}${s.source.pages ? ` · ${s.source.pages}` : ''}`
                          : 'Not covered by the library'}
                        {' · '}
                        {formatDistanceToNow(new Date(s.startedAt), { addSuffix: true })}
                      </span>
                    </span>
                    {s.resolved ? (
                      <span className="flex items-center gap-1 whitespace-nowrap text-xs font-medium text-success">
                        <CheckCircle2 className="h-4 w-4" />Resolved
                      </span>
                    ) : s.status === 'open' ? (
                      <span className="whitespace-nowrap rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">Open</span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </MobileLayout>
  );
}
