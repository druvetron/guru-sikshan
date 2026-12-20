/**
 * AI answers are written for the admin view: citation markers like [1] and
 * occasional markdown (**bold**, "* " bullets). Teachers see plain text.
 */
export function plainAnswer(text: string): string {
  return (text || '')
    .replace(/\s?\[\d+\]/g, '')
    .replace(/\*\*|__/g, '')
    .replace(/^\s*[*-]\s+/gm, '• ')
    .replace(/^#+\s*/gm, '')
    .trim();
}
