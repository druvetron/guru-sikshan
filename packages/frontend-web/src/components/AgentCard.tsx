import { Download, LifeBuoy, Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PinnedChunk, pagesOf } from '@/lib/assistantApi';

interface AgentCardProps {
  agent: string;
  card: any;
  chunks: PinnedChunk[];
  onCite?: (n: number) => void;
}

/** Card text without inline [n] markers (citations are shown separately). */
function clean(s: unknown): string {
  return String(s ?? '').replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, '').trim();
}

function esc(s: unknown): string {
  return clean(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
}

/** Model output as a list, even when it sent a single value or nothing. */
function list(x: unknown): any[] {
  return Array.isArray(x) ? x : x == null || x === '' ? [] : [x];
}

/** "[1] [3]" from a model-supplied cite list; anything that is not a whole number is dropped. */
function citesHtml(cite: unknown): string {
  return (Array.isArray(cite) ? cite : []).map(Number).filter(Number.isInteger).map((n) => `[${n}]`).join(' ');
}

function sourcesHtml(cite: number[] | undefined, chunks: PinnedChunk[]): string {
  const used = chunks.filter((c) => !Array.isArray(cite) || !cite.length || cite.map(Number).includes(c.n));
  if (!used.length) return '';
  return `<h3>Sources</h3><ol>${used.map((c) =>
    `<li>[${Number(c.n) || ''}] ${esc(c.document)}${pagesOf(c) ? `, ${esc(pagesOf(c))}` : ''}${c.heading ? ` — ${esc(c.heading)}` : ''}</li>`).join('')}</ol>`;
}

/** A self-contained HTML page for printing or saving. */
export function cardHtml(agent: string, card: any, chunks: PinnedChunk[]): string {
  let body = '';
  if (agent === 'lesson_plan') {
    body = `<h1>${esc(card.title || 'Lesson plan')}</h1>
<p class="meta">${[card.grade && `Class: ${esc(card.grade)}`, card.duration_minutes && `${esc(card.duration_minutes)} minutes`].filter(Boolean).join(' · ')}</p>
${list(card.objectives).length ? `<h3>Objectives</h3><ul>${list(card.objectives).map((o: string) => `<li>${esc(o)}</li>`).join('')}</ul>` : ''}
${list(card.materials).length ? `<h3>Materials</h3><ul>${list(card.materials).map((o: string) => `<li>${esc(o)}</li>`).join('')}</ul>` : ''}
<h3>Steps</h3><table><tr><th>Min</th><th>Activity</th><th>Source</th></tr>
${list(card.steps).map((s: any) => `<tr><td>${esc(s.minutes)}</td><td>${esc(s.activity)}</td><td>${citesHtml(s.cite)}</td></tr>`).join('')}</table>
${card.assessment ? `<h3>Assessment</h3><p>${esc(card.assessment)}</p>` : ''}`;
  } else if (agent === 'worksheet') {
    body = `<h1>${esc(card.title || 'Worksheet')}</h1>
<p>Name: ____________________ &nbsp; Class: ________ &nbsp; Date: __________</p>
${card.instructions ? `<p><em>${esc(card.instructions)}</em></p>` : ''}
<ol class="q">${list(card.questions).map((q: any) => `<li><p>${esc(q.question)}</p>${
      list(q.options).length ? `<ul class="opts">${list(q.options).map((o: string) => `<li>☐ ${esc(o)}</li>`).join('')}</ul>` : '<div class="lines"></div>'}</li>`).join('')}</ol>
<div class="answers"><h3>Answer key (for the teacher)</h3><ol>${list(card.questions).map((q: any) =>
      `<li>${esc(q.answer)} ${citesHtml(q.cite)}</li>`).join('')}</ol></div>`;
  } else if (agent === 'translator') {
    body = `<h1>हिंदी अनुवाद</h1><p style="white-space:pre-wrap">${esc(card.text)}</p>`;
  } else {
    body = `<h1>Sent to a mentor</h1><p>${esc(card.summary)}</p>`;
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(card.title || 'Guru Sikshan')}</title>
<style>body{font-family:system-ui,'Noto Sans Devanagari',sans-serif;max-width:760px;margin:32px auto;padding:0 16px;color:#111;line-height:1.5}
h1{font-size:22px;margin:0 0 4px}h3{margin:18px 0 6px;font-size:15px}.meta{color:#555;margin:0 0 12px}
table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px;vertical-align:top;text-align:left;font-size:14px}
.q>li{margin-bottom:14px}.lines{border-bottom:1px solid #999;height:28px;margin-bottom:4px}.opts{list-style:none;padding-left:8px}
.answers{margin-top:28px;border-top:2px dashed #999;padding-top:8px;font-size:13px;color:#333}
footer{margin-top:28px;font-size:12px;color:#666}@media print{.answers{page-break-before:always}}</style></head>
<body>${body}${sourcesHtml(card.cite, chunks)}<footer>Made with Guru Sikshan Assistant from the sources listed above.</footer></body></html>`;
}

export function printCard(agent: string, card: any, chunks: PinnedChunk[]) {
  const w = window.open('', '_blank');
  if (!w) return;
  w.document.write(cardHtml(agent, card, chunks));
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}

export function downloadCard(agent: string, card: any, chunks: PinnedChunk[]) {
  const blob = new Blob([cardHtml(agent, card, chunks)], { type: 'text/html' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const name = String(card.title || agent).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || agent;
  a.href = url;
  a.download = `${name}.html`;
  a.click();
  URL.revokeObjectURL(url);
}

function Cites({ cite: raw, onCite }: { cite?: unknown; onCite?: (n: number) => void }) {
  const cite = [...new Set(list(raw).map(Number).filter(Number.isInteger))];
  if (!cite.length) return null;
  return (
    <span className="ml-1 inline-flex gap-1">
      {cite.map((n) => (
        <button key={n} type="button" onClick={() => onCite?.(n)}
          className="inline-flex h-5 min-w-5 items-center justify-center rounded bg-primary/10 px-1 text-[11px] font-semibold text-primary hover:bg-primary/20">
          {n}
        </button>
      ))}
    </span>
  );
}

/** Lesson plan, worksheet, Hindi translation or mentor escalation, shown in the chat. */
export function AgentCard({ agent, card, chunks, onCite }: AgentCardProps) {
  if (!card) return null;
  const actions = agent !== 'escalation' && (
    <div className="mt-3 flex gap-2 border-t border-border pt-3">
      <Button size="sm" variant="outline" onClick={() => printCard(agent, card, chunks)}><Printer className="mr-1.5 h-4 w-4" />Print</Button>
      <Button size="sm" variant="outline" onClick={() => downloadCard(agent, card, chunks)}><Download className="mr-1.5 h-4 w-4" />Download</Button>
    </div>
  );

  if (agent === 'lesson_plan') {
    return (
      <div className="rounded-xl border border-border bg-background p-4 text-sm">
        <p className="text-xs font-semibold uppercase tracking-wide text-primary">Lesson plan</p>
        <h4 className="mt-1 text-base font-semibold">{clean(card.title)}</h4>
        <p className="text-xs text-muted-foreground">
          {[card.grade && `Class ${card.grade}`, card.duration_minutes && `${card.duration_minutes} min`].filter(Boolean).join(' · ')}
        </p>
        {list(card.objectives).length > 0 && (
          <><p className="mt-3 font-medium">Objectives</p>
            <ul className="list-disc pl-5">{list(card.objectives).map((o: string, i: number) => <li key={i}>{clean(o)}</li>)}</ul></>
        )}
        {list(card.materials).length > 0 && (
          <><p className="mt-3 font-medium">Materials</p>
            <ul className="list-disc pl-5">{list(card.materials).map((o: string, i: number) => <li key={i}>{clean(o)}</li>)}</ul></>
        )}
        <p className="mt-3 font-medium">Steps</p>
        <ol className="space-y-1.5">
          {list(card.steps).map((s: any, i: number) => (
            <li key={i} className="flex gap-3">
              <span className="w-12 shrink-0 text-xs font-medium text-muted-foreground">{clean(s?.minutes)} min</span>
              <span>{clean(s?.activity)}<Cites cite={s?.cite} onCite={onCite} /></span>
            </li>
          ))}
        </ol>
        {card.assessment && (<><p className="mt-3 font-medium">Assessment</p><p>{clean(card.assessment)}</p></>)}
        {actions}
      </div>
    );
  }
  if (agent === 'worksheet') {
    return (
      <div className="rounded-xl border border-border bg-background p-4 text-sm">
        <p className="text-xs font-semibold uppercase tracking-wide text-primary">Worksheet</p>
        <h4 className="mt-1 text-base font-semibold">{clean(card.title)}</h4>
        {card.instructions && <p className="text-muted-foreground">{clean(card.instructions)}</p>}
        <ol className="mt-3 list-decimal space-y-2 pl-5">
          {list(card.questions).map((q: any, i: number) => (
            <li key={i}>
              {clean(q?.question)}<Cites cite={q?.cite} onCite={onCite} />
              {list(q.options).length > 0 && (
                <ul className="mt-1 list-[lower-alpha] pl-5 text-muted-foreground">{list(q.options).map((o: string, j: number) => <li key={j}>{clean(o)}</li>)}</ul>
              )}
              {q?.answer && <p className="mt-0.5 text-xs text-muted-foreground">Answer: {clean(q.answer)}</p>}
            </li>
          ))}
        </ol>
        {actions}
      </div>
    );
  }
  if (agent === 'translator') {
    return (
      <div className="rounded-xl border border-border bg-background p-4 text-sm">
        <p className="text-xs font-semibold uppercase tracking-wide text-primary">हिंदी</p>
        <p className="mt-2 whitespace-pre-wrap leading-relaxed">{clean(card.text)}</p>
        {actions}
      </div>
    );
  }
  return (
    <div className="flex gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm dark:bg-amber-950/30">
      <LifeBuoy className="h-5 w-5 shrink-0 text-amber-600" />
      <div>
        <p className="font-medium">A mentor will look at this</p>
        <p className="mt-1 text-muted-foreground">{clean(card.summary)}</p>
      </div>
    </div>
  );
}

export default AgentCard;
