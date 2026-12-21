import { Fragment, ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface AnswerTextProps {
  text: string;
  /** chunk number currently selected in the sources panel */
  selected?: number | null;
  onCite?: (n: number) => void;
  className?: string;
}

/** **bold** inside a run of text */
function inline(text: string, key: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**')
      ? <strong key={`${key}-b${i}`}>{part.slice(2, -2)}</strong>
      : <Fragment key={`${key}-t${i}`}>{part}</Fragment>,
  );
}

/**
 * Renders an assistant answer: paragraphs, bullet lists, **bold**, and [n]
 * citations as small buttons. Sentences that cite the selected chunk are
 * highlighted, so a teacher can see where the answer used that source.
 */
export function AnswerText({ text, selected, onCite, className }: AnswerTextProps) {
  const blocks = (text || '').replace(/\r/g, '').split(/\n{2,}/);

  const sentence = (s: string, key: string) => {
    const cites = [...s.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
    const lit = selected != null && cites.includes(selected);
    const parts = s.split(/(\[\d+\])/g);
    return (
      <span key={key} className={cn(lit && 'rounded bg-amber-100 px-0.5 ring-1 ring-amber-300 dark:bg-amber-900/40')}>
        {parts.map((p, i) => {
          const m = p.match(/^\[(\d+)\]$/);
          if (!m) return <Fragment key={`${key}-${i}`}>{inline(p, `${key}-${i}`)}</Fragment>;
          const n = Number(m[1]);
          return (
            <button
              key={`${key}-${i}`}
              type="button"
              onClick={() => onCite?.(n)}
              className={cn(
                'mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded px-1 align-text-top text-[11px] font-semibold',
                selected === n ? 'bg-primary text-primary-foreground' : 'bg-primary/10 text-primary hover:bg-primary/20',
              )}
              aria-label={`Source ${n}`}
            >
              {n}
            </button>
          );
        })}
      </span>
    );
  };

  // split a line into sentences, keeping trailing citations with their sentence
  const sentences = (line: string, key: string) =>
    (line.match(/[^.!?।]+(?:[.!?।]+(?:\s*\[\d+\])*|$)\s*/g) || [line]).map((s, i) => sentence(s, `${key}-s${i}`));

  return (
    <div className={cn('space-y-3 text-sm leading-relaxed', className)}>
      {blocks.map((block, bi) => {
        const lines = block.split('\n').filter((l) => l.trim());
        const bullets = lines.length > 0 && lines.every((l) => /^\s*([*\-•]|\d+[.)])\s+/.test(l));
        if (bullets) {
          const ordered = /^\s*\d+[.)]/.test(lines[0]);
          const Tag = ordered ? 'ol' : 'ul';
          return (
            <Tag key={bi} className={cn('space-y-1 pl-5', ordered ? 'list-decimal' : 'list-disc')}>
              {lines.map((l, li) => (
                <li key={li}>{sentences(l.replace(/^\s*([*\-•]|\d+[.)])\s+/, ''), `${bi}-${li}`)}</li>
              ))}
            </Tag>
          );
        }
        return (
          <p key={bi}>
            {lines.map((l, li) => (
              <Fragment key={li}>
                {li > 0 && <br />}
                {sentences(l.replace(/^#+\s*/, ''), `${bi}-${li}`)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

export default AnswerText;
