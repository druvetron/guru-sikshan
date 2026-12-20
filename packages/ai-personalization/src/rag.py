"""
rag.py: retrieval-augmented answers over uploaded training modules.

  index_module(module_id)   split a module's text into chunks (with page numbers),
                            embed them with Gemini and store them in module_chunks
  retrieve(query, k)        hybrid search: Postgres full-text (IDF-weighted) +
                            embedding similarity, fused with reciprocal rank fusion.
                            Chunks below the relevance threshold are dropped, so an
                            unrelated question returns no sources at all.
  synthesize(question, r)   Gemini answer that uses only the retrieved chunks and
                            cites them as [1], [2]; or the fixed "not enough
                            information" sentence when nothing relevant was found.

Every result carries the signals the admin dashboard shows: similarity, keyword
coverage, matched terms, ranks, thresholds, timings and a confidence score.
"""
import math
import re
import threading
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

import settings
from supabase_client import db

INSUFFICIENT_ANSWER = (
    "I don't have enough information in the provided context to answer this question."
)

EMBEDDING_MODEL = "gemini-embedding-001"
EMBEDDING_DIMS = 768

CHUNK_TARGET_CHARS = 1000   # a chunk is closed once it passes this size
CHUNK_MAX_CHARS = 1400
CHUNK_OVERLAP_CHARS = 150   # carried into the next chunk so ideas are not cut in half

# Relevance gate, calibrated on gemini-embedding-001 (768 dims) with the Life
# Skills Class VIII manual: questions the book answers scored 0.64-0.77 on
# their best chunk, unrelated ones (photosynthesis, fractions, a broken
# projector, general knowledge) 0.52-0.68. A chunk counts as relevant when
#   similarity >= SIM_STRONG, or
#   similarity >= SIM_MIN and it contains >= COVERAGE_WITH_MIN of the
#   question's key terms (IDF-weighted).
SIM_STRONG = 0.70
SIM_MIN = 0.63
COVERAGE_WITH_MIN = 0.45
KEYWORD_ONLY_COVERAGE = 0.6  # used for modules whose embeddings are not ready
CANDIDATES = 40

_STOPWORDS = {
    "a", "about", "after", "also", "an", "and", "any", "are", "as", "at", "be", "been", "best",
    "book", "but", "by", "can", "chapter", "class", "could", "did", "do", "does", "doing", "each",
    "explain", "for", "from", "get", "give", "has", "have", "help", "how", "i", "in", "into", "is",
    "it", "its", "just", "know", "like", "make", "manual", "many", "me", "more", "most", "much",
    "my", "need", "not", "of", "on", "or", "our", "page", "please", "says", "should", "so", "some",
    "such", "teacher", "teachers", "tell", "than", "that", "the", "their", "them", "then",
    "there", "these", "they", "this", "to", "was", "we", "what", "when", "where", "which",
    "while", "who", "why", "will", "with", "would", "you", "your",
}


# ── Text helpers ────────────────────────────────────────────────────────────

def keywords(text: str, limit: int = 10) -> List[str]:
    """Meaningful query words (3+ characters, no stopwords), in order, de-duplicated."""
    out: List[str] = []
    for w in re.findall(r"[a-z0-9]{3,}", (text or "").lower()):
        if w not in _STOPWORDS and not w.isdigit() and w not in out:
            out.append(w)
    return out[:limit]


_NOISE_LINE = re.compile(r"^\s*([nlqv•▪●◦·\-–_.*]\s*)+$")


def _clean(page: str) -> str:
    """Drop PDF artefacts: lines that are only bullet glyphs ('n n n'), rules or dots."""
    lines = []
    for line in page.splitlines():
        if _NOISE_LINE.match(line):
            continue
        line = re.sub(r"[ \t]+", " ", line).strip()
        if line:
            lines.append(line)
    return "\n".join(lines)


def chunk_text(full_content: str) -> List[Dict[str, Any]]:
    """
    Split module text into overlapping chunks. Pages are separated by form feeds
    (\\f) when the backend extracted them page by page; then each chunk records
    the pages it spans. Without page breaks page_start/page_end are None.
    """
    has_pages = "\f" in full_content
    pages = full_content.split("\f") if has_pages else [full_content]

    # (page_no, line) for every non-empty line; long lines are split on sentences
    lines: List[tuple] = []
    for i, page in enumerate(pages, start=1):
        for line in _clean(page).splitlines():
            while len(line) > CHUNK_MAX_CHARS:
                cut = line.rfind(". ", 0, CHUNK_MAX_CHARS)
                cut = cut + 1 if cut > CHUNK_TARGET_CHARS // 2 else CHUNK_MAX_CHARS
                lines.append((i if has_pages else None, line[:cut].strip()))
                line = line[cut:].strip()
            if line:
                lines.append((i if has_pages else None, line))

    chunks: List[Dict[str, Any]] = []
    current: List[tuple] = []
    size = 0

    def emit():
        text = "\n".join(l for _, l in current).strip()
        if not text:
            return
        page_nos = [p for p, _ in current if p is not None]
        chunks.append({
            "chunk_index": len(chunks),
            "content": text,
            "page_start": min(page_nos) if page_nos else None,
            "page_end": max(page_nos) if page_nos else None,
            "char_count": len(text),
        })

    for page_no, line in lines:
        current.append((page_no, line))
        size += len(line) + 1
        if size >= CHUNK_TARGET_CHARS:
            emit()
            # keep the last lines (up to the overlap size) as the start of the next chunk
            tail, tail_size = [], 0
            for item in reversed(current):
                if tail_size + len(item[1]) > CHUNK_OVERLAP_CHARS:
                    break
                tail.insert(0, item)
                tail_size += len(item[1]) + 1
            current, size = tail, tail_size
    if current and (not chunks or size > CHUNK_OVERLAP_CHARS):
        emit()
    return chunks


# ── Embeddings ──────────────────────────────────────────────────────────────

EMBED_BATCH = 25          # chunks per request
EMBED_MAX_WAITS = 10      # free-tier keys allow ~100 chunks a minute; we wait and retry


class EmbeddingQuota(Exception):
    pass


def _is_busy(e: Exception) -> bool:
    return any(c in str(e) for c in ("503", "429", "UNAVAILABLE", "RESOURCE_EXHAUSTED"))


def _retry_delay(e: Exception) -> float:
    m = re.search(r"retryDelay'?\"?:\s*'?\"?(\d+(?:\.\d+)?)s", str(e))
    return float(m.group(1)) + 1 if m else 61.0


def _embed(texts: List[str], task_type: str, patient: bool = False) -> Optional[List[List[float]]]:
    """
    Gemini embeddings. None when no API key is configured. With patient=True
    (background indexing) a rate limit waits for the quota window and retries;
    otherwise it retries twice quickly and then raises.
    """
    if not settings.GEMINI_API_KEY:
        return None
    from google.genai import types
    out: List[List[float]] = []
    for start in range(0, len(texts), EMBED_BATCH):
        batch = texts[start:start + EMBED_BATCH]
        waits = 0
        while True:
            try:
                resp = settings._client.models.embed_content(
                    model=EMBEDDING_MODEL, contents=batch,
                    config=types.EmbedContentConfig(task_type=task_type,
                                                    output_dimensionality=EMBEDDING_DIMS),
                )
                out.extend(e.values for e in resp.embeddings)
                break
            except Exception as e:
                waits += 1
                if not _is_busy(e) or waits > (EMBED_MAX_WAITS if patient else 2):
                    raise
                time.sleep(_retry_delay(e) if patient else 2 * waits)
    return out


def _vec(values: List[float]) -> str:
    """pgvector text format."""
    return "[" + ",".join(f"{v:.6f}" for v in values) + "]"


# ── Indexing ────────────────────────────────────────────────────────────────

_generation: Dict[str, int] = {}   # module_id -> latest indexing run (stops stale threads)
_lock = threading.Lock()


def _set_module(module_id: str, **fields) -> None:
    db.client.table("training_modules").update(fields).eq("id", module_id).execute()


def index_module(module_id: str, wait_for_embeddings: bool = False) -> Dict[str, Any]:
    """
    (Re)build the chunks of one module. Chunks are stored at once; embeddings
    are added by a background thread (a 280-page book takes ~5 minutes on a
    free-tier Gemini key) unless wait_for_embeddings is True.
    """
    t0 = time.time()
    client = db.client
    rows = client.table("training_modules").select("id, title, full_content").eq("id", module_id).execute().data
    if not rows:
        raise ValueError("Module not found")
    module = rows[0]
    chunks = chunk_text(module.get("full_content") or "")

    with _lock:
        _generation[module_id] = _generation.get(module_id, 0) + 1
        gen = _generation[module_id]

    client.table("module_chunks").delete().eq("module_id", module_id).execute()
    records = [{"module_id": module_id, **c} for c in chunks]
    for start in range(0, len(records), 200):
        client.table("module_chunks").insert(records[start:start + 200]).execute()

    pages = [c["page_end"] for c in chunks if c.get("page_end")]
    status = "pending" if (chunks and settings.GEMINI_API_KEY) else "skipped"
    _set_module(module_id, chunk_count=len(chunks), page_count=max(pages) if pages else None,
                embedding_model=None, embedding_status=status, embedding_error=None,
                indexed_at=datetime.now(timezone.utc).isoformat())

    if status == "pending":
        if wait_for_embeddings:
            _embed_module(module_id, gen)
        else:
            threading.Thread(target=_embed_module, args=(module_id, gen), daemon=True).start()

    result = {
        "module_id": module_id,
        "title": module.get("title"),
        "chunks": len(chunks),
        "pages": max(pages) if pages else None,
        "embedding_status": "done" if wait_for_embeddings and status == "pending" else status,
        "embedding_model": EMBEDDING_MODEL if status == "pending" else None,
        "seconds": round(time.time() - t0, 2),
    }
    print(f"[rag] Indexed '{module.get('title')}': {result}")
    return result


def _embed_module(module_id: str, gen: int) -> None:
    """Embed every chunk of a module that has no embedding yet, in order."""
    client = db.client
    done = 0
    try:
        _set_module(module_id, embedding_status="in_progress")
        while True:
            if _generation.get(module_id) != gen:
                return  # the module was re-indexed; a newer thread owns it
            rows = (client.table("module_chunks").select("id, content")
                    .eq("module_id", module_id).is_("embedding", "null")
                    .order("chunk_index").limit(EMBED_BATCH).execute().data or [])
            if not rows:
                break
            vectors = _embed([r["content"] for r in rows], "RETRIEVAL_DOCUMENT", patient=True)
            for r, v in zip(rows, vectors):
                client.table("module_chunks").update({"embedding": _vec(v)}).eq("id", r["id"]).execute()
            done += len(rows)
        _set_module(module_id, embedding_status="done", embedding_model=EMBEDDING_MODEL)
        print(f"[rag] Embedded {done} chunks of module {module_id}")
    except Exception as e:
        print(f"[rag] Embedding stopped for module {module_id} after {done} chunks: {e}")
        if _generation.get(module_id) == gen:
            _set_module(module_id, embedding_status="failed", embedding_error=str(e)[:300])


def index_unindexed_modules() -> None:
    """Startup helper: chunk modules that have text but no chunks, and finish
    embeddings that were interrupted (e.g. by a restart)."""
    try:
        rows = (db.client.table("training_modules")
                .select("id, full_content, chunk_count, embedding_status").execute().data or [])
        for row in rows:
            if not (row.get("full_content") or "").strip():
                continue
            if not row.get("chunk_count"):
                index_module(row["id"])
            elif row.get("embedding_status") in ("pending", "in_progress", "failed") and settings.GEMINI_API_KEY:
                with _lock:
                    _generation[row["id"]] = _generation.get(row["id"], 0) + 1
                    gen = _generation[row["id"]]
                threading.Thread(target=_embed_module, args=(row["id"], gen), daemon=True).start()
    except Exception as e:
        print(f"[rag] Startup indexing skipped: {e}")


# ── Retrieval ───────────────────────────────────────────────────────────────

_SUFFIXES = ("ations", "ation", "ions", "ion", "ings", "ing", "ment", "ness", "ies", "es", "ed", "ly", "s")


def _stem(term: str) -> str:
    for suf in _SUFFIXES:
        if term.endswith(suf) and len(term) - len(suf) >= 4:
            return term[: -len(suf)]
    return term


def _term_present(term: str, text_low: str) -> bool:
    """Word-prefix match on a light stem: "defines" finds "definition",
    "skills" finds "skill", but "projector" does not find "project"."""
    return re.search(r"\b" + re.escape(_stem(term)), text_low) is not None


def _looks_like_contents(text: str) -> bool:
    """Table-of-contents / index chunks: most lines end in a page number."""
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    if len(lines) < 5:
        return False
    numbered = sum(1 for l in lines if re.search(r"\d{1,3}$", l))
    return numbered / len(lines) >= 0.5


def retrieve(query: str, k: int = 3) -> Dict[str, Any]:
    t0 = time.time()
    client = db.client
    terms = keywords(query)
    candidates: Dict[str, Dict[str, Any]] = {}
    timings: Dict[str, int] = {}

    # 1. Full-text candidates (OR of the query terms, Postgres stemming)
    idf: Dict[str, float] = {}
    if terms:
        t = time.time()
        tsq = " | ".join(terms)
        for pos, row in enumerate(client.rpc("search_chunks_text",
                                             {"q": tsq, "match_count": CANDIDATES}).execute().data or []):
            c = candidates.setdefault(row["id"], dict(row))
            c["text_rank"] = pos + 1
            c["text_score"] = round(float(row.get("rank") or 0), 4)
        stats = client.rpc("chunk_term_stats", {"terms": terms}).execute().data or []
        for s in stats:
            n, df = max(int(s.get("total") or 0), 1), int(s.get("df") or 0)
            # a term found nowhere gets the highest weight: a question about it is not covered
            idf[s["term"]] = math.log(1 + (n - df + 0.5) / (df + 0.5))
        timings["text_search_ms"] = int((time.time() - t) * 1000)

    # 2. Embedding candidates
    method = "keyword"
    if settings.GEMINI_API_KEY:
        try:
            t = time.time()
            qvec = _embed([query], "RETRIEVAL_QUERY")[0]
            rows = client.rpc("match_chunks_vector",
                              {"query_embedding": _vec(qvec), "match_count": CANDIDATES}).execute().data or []
            for pos, row in enumerate(rows):
                c = candidates.setdefault(row["id"], dict(row))
                c["vector_rank"] = pos + 1
                c["similarity"] = round(float(row.get("similarity") or 0), 4)
            if rows:
                method = "hybrid"
            timings["vector_search_ms"] = int((time.time() - t) * 1000)
        except Exception as e:
            print(f"[rag] Vector search unavailable, using keywords only: {e}")

    # 3. Score every candidate. Chunks of modules whose embeddings are not
    #    finished yet are judged on keywords alone.
    not_embedded = set()
    module_ids = list({c["module_id"] for c in candidates.values()})
    if module_ids:
        for m in (client.table("training_modules").select("id, embedding_status")
                  .in_("id", module_ids).execute().data or []):
            if m.get("embedding_status") != "done":
                not_embedded.add(m["id"])
    idf_total = sum(idf.values()) or 0.0
    for c in candidates.values():
        low = (c.get("content") or "").lower()
        matched = [t for t in terms if _term_present(t, low)]
        c["matched_terms"] = matched
        c["keyword_coverage"] = round(sum(idf.get(t, 0) for t in matched) / idf_total, 3) if idf_total else 0.0
        c["rrf_score"] = round(sum(1.0 / (60 + c[key]) for key in ("text_rank", "vector_rank") if c.get(key)), 5)
        c.setdefault("similarity", None)
        c["is_contents"] = _looks_like_contents(c.get("content") or "")
        if c["is_contents"]:
            c["relevant"], c["judged_by"] = False, "contents_page"
        elif method == "hybrid" and c["module_id"] not in not_embedded:
            # a chunk that only matched on words still needs an embedding score to be judged
            sim = c["similarity"]
            c["relevant"] = sim is not None and (
                sim >= SIM_STRONG or (sim >= SIM_MIN and c["keyword_coverage"] >= COVERAGE_WITH_MIN))
            c["judged_by"] = "similarity"
        else:
            c["relevant"] = c["keyword_coverage"] >= KEYWORD_ONLY_COVERAGE
            c["judged_by"] = "keywords"

    ranked = sorted(candidates.values(), key=lambda c: (c["relevant"], c["rrf_score"]), reverse=True)
    chosen = [c for c in ranked if c["relevant"]][:k]

    # 4. Document names for the chosen chunks
    chosen_ids = list({c["module_id"] for c in chosen})
    titles: Dict[str, Dict[str, Any]] = {}
    if chosen_ids:
        for m in client.table("training_modules").select("id, title, file_name").in_("id", chosen_ids).execute().data or []:
            titles[m["id"]] = m

    sources = []
    for i, c in enumerate(chosen, start=1):
        m = titles.get(c["module_id"], {})
        sources.append({
            "n": i,
            "chunk_id": c["id"],
            "module_id": c["module_id"],
            "document": m.get("title") or "Module",
            "file_name": m.get("file_name"),
            "chunk_index": c.get("chunk_index"),
            "page_start": c.get("page_start"),
            "page_end": c.get("page_end"),
            "content": c.get("content"),
            "similarity": c.get("similarity"),
            "keyword_coverage": c.get("keyword_coverage"),
            "matched_terms": c.get("matched_terms"),
            "text_rank": c.get("text_rank"),
            "vector_rank": c.get("vector_rank"),
            "rrf_score": c.get("rrf_score"),
            "judged_by": c.get("judged_by"),
        })

    confidence = _confidence(sources, method)
    rejected = [c for c in ranked if not c["relevant"] and not c.get("is_contents")]
    best_rejected = max(rejected, key=lambda c: c.get("similarity") or 0, default=None)
    signals = {
        "method": method,
        "query_terms": terms,
        "term_idf": {t: round(v, 3) for t, v in idf.items()},
        "candidates_considered": len(candidates),
        "chunks_passed_threshold": sum(1 for c in candidates.values() if c["relevant"]),
        "top_k": k,
        "similarity_threshold": SIM_STRONG if method == "hybrid" else None,
        "similarity_min_with_keywords": SIM_MIN if method == "hybrid" else None,
        "keyword_coverage_with_min": COVERAGE_WITH_MIN,
        "contents_pages_skipped": sum(1 for c in candidates.values() if c.get("is_contents")),
        "keyword_coverage_threshold": KEYWORD_ONLY_COVERAGE,
        "modules_without_embeddings": len(not_embedded),
        "top_similarity": sources[0]["similarity"] if sources else None,
        "best_rejected_similarity": best_rejected.get("similarity") if best_rejected else None,
        "embedding_model": EMBEDDING_MODEL if method == "hybrid" else None,
        "timings_ms": {**timings, "total_ms": int((time.time() - t0) * 1000)},
    }
    return {
        "sufficient": bool(sources),
        "sources": sources,
        "confidence": confidence,
        "confidence_label": _label(confidence),
        "signals": signals,
    }


def _confidence(sources: List[Dict[str, Any]], method: str) -> float:
    if not sources:
        return 0.0
    top = sources[0]
    coverage = top.get("keyword_coverage") or 0.0
    if top.get("judged_by") == "similarity" and top.get("similarity") is not None:
        sim_norm = min(max((top["similarity"] - 0.60) / (0.80 - 0.60), 0.0), 1.0)
        return round(0.75 * sim_norm + 0.25 * coverage, 3)
    return round(0.8 * coverage, 3)


def _label(confidence: float) -> str:
    if confidence >= 0.7:
        return "high"
    if confidence >= 0.45:
        return "medium"
    if confidence > 0:
        return "low"
    return "none"


# ── Answer synthesis ────────────────────────────────────────────────────────

def _context_block(sources: List[Dict[str, Any]]) -> str:
    parts = []
    for s in sources:
        pages = ""
        if s.get("page_start"):
            pages = f", page {s['page_start']}" if s["page_start"] == s.get("page_end") \
                else f", pages {s['page_start']}-{s['page_end']}"
        parts.append(f"[{s['n']}] ({s['document']}{pages})\n{s['content']}")
    return "\n\n".join(parts)


def synthesize(question: str, retrieval: Dict[str, Any], audience: str = "a school teacher") -> Dict[str, Any]:
    """Grounded answer, or the fixed insufficient-information sentence."""
    t0 = time.time()
    base = {"model": settings.GEMINI_MODEL, "cited": []}
    if not retrieval["sufficient"]:
        return {**base, "answer": INSUFFICIENT_ANSWER, "status": "insufficient_context", "model": None,
                "synthesis_ms": 0}
    if not settings.GEMINI_API_KEY:
        return {**base, "answer": "Relevant passages were found, but no AI model is configured to write an answer.",
                "status": "error", "model": None, "synthesis_ms": 0}

    prompt = f"""You answer questions from {audience} using ONLY the numbered context passages below.

Rules:
- Use only facts stated in the context. Do not add outside knowledge.
- The question may word things a little differently from the context (for example "life skills
  education" vs "life skills"). If the context covers the same idea, answer from it, and say briefly
  if something the question asks for is not in the context.
- Cite the passages you use with their numbers, like [1] or [2][3].
- Keep it practical and under 180 words. Plain text only: no markdown, no ** or #.
  Use short paragraphs, or a short list with one item per line starting with "- ".
- Only if nothing in the context helps answer the question, reply with exactly this sentence and
  nothing else:
{INSUFFICIENT_ANSWER}

Context:
{_context_block(retrieval["sources"])}

Question: {question}

Answer:"""
    try:
        text = settings.gemini_model(temperature=0.2).generate_content(prompt).text.strip()
    except Exception as e:
        return {**base, "answer": f"The AI model could not answer right now ({str(e)[:120]}).",
                "status": "error", "synthesis_ms": int((time.time() - t0) * 1000)}

    if not text or ("enough information" in text.lower() and len(text) < 220):
        return {**base, "answer": INSUFFICIENT_ANSWER, "status": "insufficient_context",
                "synthesis_ms": int((time.time() - t0) * 1000)}

    cited = sorted({int(n) for n in re.findall(r"\[(\d+)\]", text)
                    if 1 <= int(n) <= len(retrieval["sources"])})
    return {**base, "answer": text, "status": "answered", "cited": cited,
            "synthesis_ms": int((time.time() - t0) * 1000)}


def answer_question(question: str, k: int = 3, audience: str = "a school teacher") -> Dict[str, Any]:
    """retrieve + synthesize, in the shape stored in issue_ai_answers."""
    r = retrieve(question, k=k)
    s = synthesize(question, r, audience=audience)
    sufficient = s["status"] == "answered"
    signals = {**r["signals"], "synthesis_ms": s.get("synthesis_ms"), "cited_sources": s.get("cited", [])}
    if not sufficient and r["sources"]:
        # the model judged the retrieved chunks as not answering the question
        signals["rejected_by_model"] = [
            {"document": x["document"], "chunk_index": x["chunk_index"], "similarity": x["similarity"]}
            for x in r["sources"]
        ]
    return {
        "question": question,
        "answer": s["answer"],
        "status": s["status"],
        "confidence": r["confidence"] if sufficient else 0.0,
        "confidence_label": r["confidence_label"] if sufficient else "none",
        # Per the product rule: no top-k sources when the context cannot answer
        "sources": r["sources"] if sufficient else [],
        "signals": signals,
        "model": s.get("model"),
    }
