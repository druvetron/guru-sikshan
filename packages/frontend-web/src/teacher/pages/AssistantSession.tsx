import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft, BookOpen, CheckCircle2, ClipboardList, FileText, Languages, LifeBuoy, Loader2, Lock, Search,
  SearchX, Send, ThumbsDown, ThumbsUp,
} from 'lucide-react';
import { MobileLayout } from '@/teacher/components/TeacherLayout';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { AnswerText } from '@/components/AnswerText';
import { AgentCard } from '@/components/AgentCard';
import { assistantApi, AssistantSession as Session, ChatMessage, PinnedChunk, pagesOf, OUT_OF_CONTEXT } from '@/lib/assistantApi';
import { cn } from '@/lib/utils';
import { toast } from '@/hooks/use-toast';

const CHIPS = [
  { agent: 'lesson_plan', label: 'Lesson plan', icon: ClipboardList },
  { agent: 'worksheet', label: 'Worksheet', icon: FileText },
  { agent: 'translator', label: 'Hindi', icon: Languages },
  { agent: 'escalation', label: 'Ask a mentor', icon: LifeBuoy },
] as const;

const AGENT_LABEL: Record<string, string> = {
  lesson_plan: 'Making a lesson plan…', worksheet: 'Making a worksheet…', translator: 'Translating into Hindi…',
  escalation: 'Sending to a mentor…', coach: 'Writing…',
};

function SourceBar({ session }: { session: Session }) {
  const s = session.source || {};
  if (session.verdict !== 'answered' || !s.document) {
    return (
      <div className="flex items-start gap-3 rounded-xl border border-border bg-muted/50 p-3 text-sm">
        <SearchX className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
        <div>
          <p className="font-medium">No book in the library covers this.</p>
          <p className="text-muted-foreground">You can ask a mentor, or ask the question in different words.</p>
        </div>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-3 rounded-xl border border-primary/20 bg-primary/5 p-3 text-sm">
      <BookOpen className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
      <div className="min-w-0">
        <p className="font-medium text-foreground">
          From <span className="text-primary">{s.document}</span>{s.pages ? `, ${s.pages}` : ''}
        </p>
        {s.heading && <p className="truncate text-muted-foreground">{s.heading}</p>}
        {s.other_books && s.other_books.length > 0 && (
          <p className="text-xs text-muted-foreground">Also from: {s.other_books.join(', ')}</p>
        )}
      </div>
    </div>
  );
}

function ChunkCard({ chunk, selected, onSelect }: { chunk: PinnedChunk; selected: boolean; onSelect: () => void }) {
  const pct = chunk.relevance != null ? Math.round(chunk.relevance * 100) : null;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        'w-full rounded-xl border p-3 text-left transition-colors',
        selected ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'border-border bg-card hover:border-primary/50',
      )}
    >
      <div className="flex items-center gap-2">
        <span className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded text-xs font-bold',
          selected ? 'bg-primary text-primary-foreground' : 'bg-primary/10 text-primary')}>{chunk.n}</span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{chunk.document}</span>
        {pct != null && (
          <span className="shrink-0 rounded-full bg-success/10 px-2 py-0.5 text-xs font-semibold text-success" title="How closely this passage matches the question">
            {pct}%
          </span>
        )}
      </div>
      <p className="mt-1 truncate text-xs text-muted-foreground">
        {[pagesOf(chunk), chunk.heading].filter(Boolean).join(' · ')}
      </p>
      <p className={cn('mt-2 whitespace-pre-line text-xs leading-relaxed text-foreground/80', !selected && 'line-clamp-3')}>
        {chunk.content}
      </p>
    </button>
  );
}

function Bubble({ m, chunks, selected, onCite, onSearchLibrary, searching }: {
  m: ChatMessage; chunks: PinnedChunk[]; selected: number | null; onCite: (n: number) => void;
  onSearchLibrary: (q: string) => void; searching: boolean;
}) {
  if (m.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-sm text-primary-foreground">
          {m.content}
        </div>
      </div>
    );
  }
  const ooc = m.verdict === 'out_of_context';
  return (
    <div className="flex justify-start">
      <div className={cn('max-w-[92%] space-y-3 rounded-2xl rounded-bl-md border px-4 py-3',
        ooc ? 'border-dashed border-border bg-muted/40' : 'border-border bg-card')}>
        {m.card && m.agent ? (
          <AgentCard agent={m.agent} card={m.card} chunks={chunks} onCite={onCite} />
        ) : ooc ? (
          <p className="text-sm font-medium text-muted-foreground">{OUT_OF_CONTEXT}</p>
        ) : (
          <AnswerText text={m.content} selected={selected} onCite={onCite} />
        )}
        {ooc && (m as any).question && (
          <Button size="sm" variant="outline" disabled={searching} onClick={() => onSearchLibrary((m as any).question)}>
            {searching ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Search className="mr-1.5 h-4 w-4" />}
            Search the library for this
          </Button>
        )}
      </div>
    </div>
  );
}

export default function AssistantSession() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [session, setSession] = useState<Session | null>((location.state as any)?.session ?? null);
  const [messages, setMessages] = useState<ChatMessage[]>((location.state as any)?.session?.messages ?? []);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<string | null>(null);     // agent name or 'coach' while waiting
  const [streaming, setStreaming] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [endOpen, setEndOpen] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const s = await assistantApi.get(id);
      setSession(s);
      setMessages(s.messages || []);
    } catch (err: any) {
      setLoadError(err.status === 404 ? 'This session was not found.' : err.message);
    }
  }, [id]);

  useEffect(() => {
    if (!session || session.id !== id) { setSession(null); setMessages([]); }
    load();
    window.history.replaceState({}, '');   // do not reuse the start-page state on reload
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, streaming, busy]);

  const closed = session?.status === 'closed';
  const chunks = session?.pinnedChunks || [];

  // attach the teacher's question to each out-of-context reply, for "Search the library for this"
  const shown: ChatMessage[] = messages.map((m, i) =>
    m.verdict === 'out_of_context' && i > 0 && messages[i - 1].role === 'user' && !messages[i - 1].agent
      ? ({ ...m, question: messages[i - 1].content } as any)
      : m);

  const cite = (n: number) => {
    setSelected((cur) => (cur === n ? null : n));
    document.getElementById(`chunk-${n}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || busy || closed) return;
    setDraft('');
    setBusy('coach');
    setStreaming('');
    try {
      await assistantApi.send(id, text, (ev) => {
        if (ev.type === 'user') setMessages((ms) => [...ms, ev.message]);
        else if (ev.type === 'agent') setBusy(ev.agent);
        else if (ev.type === 'delta') setStreaming((s) => (s ?? '') + ev.text);
        else if (ev.type === 'done') { setMessages((ms) => [...ms, ev.message]); setStreaming(null); }
        else if (ev.type === 'error') toast({ title: 'No answer', description: ev.error, variant: 'destructive' });
      });
    } catch (err: any) {
      toast({ title: 'Could not send', description: err.message, variant: 'destructive' });
      setDraft(text);
    } finally {
      setBusy(null);
      setStreaming(null);
    }
  };

  const runAgent = async (agent: string) => {
    if (busy) return;
    setBusy(agent);
    try {
      const { userMessage, message } = await assistantApi.agent(id, agent);
      setMessages((ms) => [...ms, userMessage, message]);
    } catch (err: any) {
      toast({ title: 'Could not do that', description: err.message, variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  };

  const searchLibrary = async (question: string) => {
    setSearching(true);
    try {
      const s = await assistantApi.start(question, id);
      navigate(`/assistant/s/${s.id}`, { state: { session: s } });
    } catch (err: any) {
      toast({ title: 'Could not search', description: err.message, variant: 'destructive' });
    } finally {
      setSearching(false);
    }
  };

  if (loadError) {
    return (
      <MobileLayout>
        <div className="mx-auto max-w-md px-4 py-16 text-center">
          <p className="text-muted-foreground">{loadError}</p>
          <Button className="mt-4" onClick={() => navigate('/assistant')}>Back</Button>
        </div>
      </MobileLayout>
    );
  }
  if (!session) {
    return (
      <MobileLayout>
        <div className="flex h-[60vh] items-center justify-center text-muted-foreground">
          <Loader2 className="mr-2 h-5 w-5 animate-spin" />Loading…
        </div>
      </MobileLayout>
    );
  }

  const noSources = chunks.length === 0;

  return (
    <MobileLayout>
      <div className="mx-auto max-w-6xl px-4 py-4 md:py-6">
        {/* header */}
        <div className="mb-3 flex items-start gap-2">
          <Button variant="ghost" size="icon" onClick={() => navigate('/assistant')} aria-label="Back">
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <div className="min-w-0 flex-1">
            <h1 className="line-clamp-2 text-lg font-semibold leading-snug">{session.question}</h1>
            <p className="text-xs text-muted-foreground">
              {new Date(session.startedAt).toLocaleString()}
              {closed && ' · Ended'}
              {session.resolved && ' · Resolved'}
            </p>
          </div>
          {!closed ? (
            <Button variant="outline" size="sm" onClick={() => setEndOpen(true)}>End chat</Button>
          ) : (
            <span className="flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground"><Lock className="h-3 w-3" />Read-only</span>
          )}
        </div>

        <SourceBar session={session} />

        <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
          {/* sources */}
          <aside className="min-w-0 space-y-2 lg:sticky lg:top-20 lg:max-h-[calc(100vh-7rem)] lg:overflow-y-auto">
            <p className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Sources {chunks.length > 0 && <span className="font-normal normal-case">· tap to see where the answer used it</span>}
            </p>
            {noSources ? (
              <p className="rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">
                No passage matched closely enough, so nothing is pinned to this chat.
              </p>
            ) : (
              chunks.map((c) => (
                <div id={`chunk-${c.n}`} key={c.n}>
                  <ChunkCard chunk={c} selected={selected === c.n} onSelect={() => setSelected((cur) => (cur === c.n ? null : c.n))} />
                </div>
              ))
            )}
          </aside>

          {/* chat */}
          <section className="flex min-h-[50vh] min-w-0 flex-col rounded-2xl border border-border bg-background">
            <div className="flex-1 space-y-4 p-4">
              {shown.map((m) => (
                <Bubble key={m.id} m={m} chunks={chunks} selected={selected} onCite={cite}
                  onSearchLibrary={searchLibrary} searching={searching} />
              ))}
              {busy && (
                <div className="flex justify-start">
                  <div className="max-w-[92%] rounded-2xl rounded-bl-md border border-border bg-card px-4 py-3">
                    {streaming ? (
                      streaming.startsWith('OUT_OF') ? <p className="text-sm text-muted-foreground">…</p> : <AnswerText text={streaming} selected={selected} onCite={cite} />
                    ) : (
                      <p className="flex items-center text-sm text-muted-foreground">
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />{AGENT_LABEL[busy] || 'Working…'}
                      </p>
                    )}
                  </div>
                </div>
              )}
              {closed && (
                <div className="rounded-xl border border-border bg-muted/40 p-3 text-sm">
                  <p className="font-medium">This chat has ended.</p>
                  <p className="text-muted-foreground">
                    {session.helpful === true ? 'You said it helped. ' : session.helpful === false ? 'You said it did not help. ' : ''}
                    {session.resolved ? 'Marked resolved.' : ''}
                    {session.note ? ` Note: ${session.note}` : ''}
                  </p>
                  {!session.resolved && (
                    <Button size="sm" variant="outline" className="mt-2"
                      onClick={async () => setSession(await assistantApi.end(id, { resolved: true }))}>
                      <CheckCircle2 className="mr-1.5 h-4 w-4" />Mark resolved
                    </Button>
                  )}
                </div>
              )}
              <div ref={bottomRef} />
            </div>

            {!closed && (
              <div className="border-t border-border p-3">
                <div className="mb-2 flex flex-wrap gap-2">
                  {CHIPS.map(({ agent, label, icon: Icon }) => (
                    <Button key={agent} size="sm" variant="secondary" className="h-8 rounded-full"
                      disabled={!!busy || (noSources && agent !== 'escalation')}
                      title={noSources && agent !== 'escalation' ? 'Needs a source from the library' : undefined}
                      onClick={() => runAgent(agent)}>
                      <Icon className="mr-1.5 h-4 w-4" />{label}
                    </Button>
                  ))}
                </div>
                <div className="flex items-end gap-2">
                  <Textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
                    }}
                    placeholder={noSources ? 'Nothing is pinned. Try asking a new question from Home.' : 'Ask a follow-up about these sources…'}
                    rows={1}
                    maxLength={1000}
                    disabled={!!busy}
                    className="min-h-[44px] resize-none"
                  />
                  <Button size="icon" className="h-11 w-11 shrink-0" onClick={send} disabled={!!busy || !draft.trim()} aria-label="Send">
                    <Send className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>

      <EndChatDialog
        open={endOpen}
        onOpenChange={setEndOpen}
        onEnd={async (body) => {
          const s = await assistantApi.end(id, body);
          setSession(s);
          setMessages(s.messages || messages);
          setEndOpen(false);
          toast({ title: 'Chat ended', description: body.resolved ? 'Marked resolved. Well done!' : 'Saved to your history.' });
        }}
      />
    </MobileLayout>
  );
}

function EndChatDialog({ open, onOpenChange, onEnd }: {
  open: boolean; onOpenChange: (o: boolean) => void;
  onEnd: (b: { helpful?: boolean; resolved?: boolean; note?: string; reflection?: string }) => Promise<void>;
}) {
  const [helpful, setHelpful] = useState<boolean | null>(null);
  const [resolved, setResolved] = useState(false);
  const [note, setNote] = useState('');
  const [reflection, setReflection] = useState('');
  const [saving, setSaving] = useState(false);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>End this chat?</DialogTitle>
          <DialogDescription>The chat becomes read-only. You can still open it from History.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <p className="mb-2 text-sm font-medium">Did this help?</p>
            <div className="flex gap-2">
              <Button type="button" variant={helpful === true ? 'default' : 'outline'} onClick={() => setHelpful(true)}>
                <ThumbsUp className="mr-1.5 h-4 w-4" />Yes
              </Button>
              <Button type="button" variant={helpful === false ? 'default' : 'outline'} onClick={() => setHelpful(false)}>
                <ThumbsDown className="mr-1.5 h-4 w-4" />No
              </Button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox id="resolved" checked={resolved} onCheckedChange={(v) => setResolved(v === true)} />
            <Label htmlFor="resolved">Mark resolved — the problem is sorted</Label>
          </div>
          <div>
            <Label htmlFor="note" className="text-sm">Note (optional)</Label>
            <Textarea id="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} rows={2}
              placeholder="Anything the DIET should know" className="mt-1" />
          </div>
          <div>
            <Label htmlFor="reflection" className="text-sm">What will you try in class? (optional)</Label>
            <Textarea id="reflection" value={reflection} onChange={(e) => setReflection(e.target.value)} maxLength={2000} rows={2}
              placeholder="A short reflection for your growth log" className="mt-1" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={saving} onClick={async () => {
            setSaving(true);
            try {
              await onEnd({ ...(helpful !== null ? { helpful } : {}), resolved, note: note.trim() || undefined, reflection: reflection.trim() || undefined });
            } catch (err: any) {
              toast({ title: 'Could not end the chat', description: err.message, variant: 'destructive' });
            } finally {
              setSaving(false);
            }
          }}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}End chat
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
