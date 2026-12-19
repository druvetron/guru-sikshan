"""
passages.py: pick the parts of a long module text that best match a query.

This is the lightweight replacement for RAGFlow's chunk retrieval. A module's
extracted PDF text (training_modules.full_content) can be a whole book, so
instead of sending its first N characters we split it into overlapping
passages, score each one against the query and return the best few.

Scoring is BM25-like: words that are rare in the module ("truths", "anger")
count for much more than words that appear everywhere ("activity").
"""
import math
import re
from typing import List, Tuple

CHUNK_CHARS = 1200
OVERLAP_CHARS = 200

_STOPWORDS = {
    "about", "after", "also", "been", "best", "could", "does", "doing", "each", "from",
    "give", "have", "help", "into", "just", "know", "like", "make", "many", "more",
    "most", "much", "need", "some", "such", "tell", "than", "that", "their", "them",
    "then", "there", "these", "they", "this", "what", "when", "where", "which", "while",
    "will", "with", "would", "your", "should", "please", "class", "teacher", "teachers",
    "manual", "book", "chapter", "page", "says", "explain", "students", "student",
}


def keywords(text: str, limit: int = 8) -> List[str]:
    """Meaningful words (4+ letters, no stopwords) from free text, in order."""
    seen: List[str] = []
    for w in re.findall(r"[a-z]{4,}", (text or "").lower()):
        if w not in _STOPWORDS and w not in seen:
            seen.append(w)
    return seen[:limit]


def _chunks(text: str) -> List[Tuple[int, str]]:
    text = re.sub(r"[ \t]+", " ", text)
    out, start = [], 0
    while start < len(text):
        end = min(len(text), start + CHUNK_CHARS)
        # end on a line break when one is close, so passages read cleanly
        nl = text.rfind("\n", start + CHUNK_CHARS // 2, end)
        if end < len(text) and nl > 0:
            end = nl
        out.append((start, text[start:end]))
        if end >= len(text):
            break
        start = max(end - OVERLAP_CHARS, start + 1)
    return out


def _looks_like_contents(chunk: str) -> bool:
    """Table-of-contents pages: many 'Activity N :' entries and page numbers."""
    activities = len(re.findall(r"activity\s*\d+\s*:", chunk, re.I))
    numbers = len(re.findall(r"\b\d{2,3}\b", chunk))
    return activities >= 4 or numbers > 25


def _phrases(query: str) -> List[str]:
    """The whole query, plus 2-word phrases from it ("two truths", "peer pressure")."""
    words = re.findall(r"[a-z0-9']+", (query or "").lower())
    out = []
    if 1 < len(words) <= 8:
        out.append(" ".join(words))
    for a, b in zip(words, words[1:]):
        if a in _STOPWORDS or b in _STOPWORDS or len(a) < 3 or len(b) < 3:
            continue
        out.append(f"{a} {b}")
    return out


def best_passages(text: str, query: str, max_chars: int = 3000, max_passages: int = 3) -> List[str]:
    """Return up to max_passages passages (about max_chars in total) that best match query."""
    if not text:
        return []
    kws = keywords(query)
    phrases = _phrases(query)
    if not kws and not phrases:
        return [text[:max_chars]]

    chunks = _chunks(text)
    lows = [c.lower() for _, c in chunks]
    n = len(chunks)
    # inverse document frequency: rare words matter more
    idf = {}
    for kw in kws:
        df = sum(1 for low in lows if kw in low)
        idf[kw] = math.log(1 + (n - df + 0.5) / (df + 0.5)) if df else 0.0

    scored = []
    for (start, chunk), low in zip(chunks, lows):
        score = 0.0
        for kw in kws:
            tf = low.count(kw)
            if tf:
                score += idf[kw] * (tf * 2.2) / (tf + 1.2)
        for ph in phrases:
            if ph in low:
                score += 3.0 if ph.count(" ") == 1 else 6.0
        if score and _looks_like_contents(chunk):
            score *= 0.1
        if score > 0:
            scored.append((score, start, chunk))

    if not scored:
        return []
    scored.sort(key=lambda s: s[0], reverse=True)
    top = scored[0][0]

    flat = re.sub(r"[ \t]+", " ", text)
    flat_low = flat.lower()
    rarest = sorted((kw for kw in kws if idf.get(kw)), key=lambda k: -idf[k])

    def centred(start: int, chunk_low: str) -> int:
        """Move the window so it starts just before the strongest match in the chunk
        (an activity heading at the end of a chunk would otherwise lose its body)."""
        for needle in phrases + rarest:
            i = chunk_low.find(needle)
            if i >= 0:
                return max(0, min(start + i - 150, len(flat) - CHUNK_CHARS))
        return start

    picked, used, total = [], [], 0
    for score, start, chunk in scored:
        if score < top * 0.35:
            break  # much weaker than the best match: leave it out
        begin = centred(start, chunk.lower())
        if any(abs(begin - u) < CHUNK_CHARS for u in used):
            continue  # skip near-duplicates of a passage already picked
        passage = flat[begin:begin + CHUNK_CHARS]
        if total + len(passage) > max_chars and picked:
            break
        picked.append((begin, passage.strip()))
        used.append(begin)
        total += len(passage)
        if len(picked) >= max_passages:
            break
    picked.sort()  # keep book order
    return [c for _, c in picked]
