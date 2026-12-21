"""
ingest.py: turn an uploaded book into searchable chunks, with a report.

  start(module_id, source)   queue a background ingestion job and return it
  run(job_id, ...)           the job itself:
      1. read the PDF from storage (source="pdf") or the module text ("text")
      2. text page by page (PyMuPDF); pages with no text layer, or a broken
         one (legacy Hindi fonts), are OCR'd with Tesseract when installed
      3. book page numbers (the numbers printed on the pages) and Unit /
         Activity headings
      4. chunks of ~1,000 characters that start at headings, with overlap
      5. the chunks are swapped in one transaction (replace_module_chunks):
         a failed run never leaves a book without chunks
      6. embeddings are added in the background (rag._embed_module)

The job row (ingestion_jobs) is the per-PDF report: pages, chunks, empty
pages, OCR'd pages, garbled pages, duplicate file, warnings.
"""
import hashlib
import io
import os
import re
import threading
import time
import traceback
from collections import Counter
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import settings
from supabase_client import db

STORAGE_BUCKET = os.getenv("SUPABASE_STORAGE_BUCKET", "training-modules")

CHUNK_TARGET_CHARS = 1000
CHUNK_MAX_CHARS = 1400
CHUNK_OVERLAP_CHARS = 150
MIN_CHUNK_AT_HEADING = 300     # a heading starts a new chunk once the current one has this much
EMPTY_PAGE_CHARS = 25          # fewer characters than this = no usable text

_NOISE_LINE = re.compile(r"^\s*([nlqv•▪●◦·\-–_.*]\s*)+$")
_HEADING = re.compile(
    r"^\s*(unit|chapter|lesson|module|section|part|activity|theme)\s*[-–:.]?\s*"
    r"(\d{1,3}|[ivxlc]{1,6})\b[\s.:–-]*(.{0,90})$",
    re.IGNORECASE,
)
_TOP_LEVEL = {"unit", "chapter", "module", "part", "theme"}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ── Page text ────────────────────────────────────────────────────────────────

def clean_page(page: str) -> str:
    """Drop PDF artefacts: lines that are only bullet glyphs ('n n n'), rules or dots."""
    lines = []
    for line in (page or "").splitlines():
        if _NOISE_LINE.match(line):
            continue
        line = re.sub(r"[ \t]+", " ", line).strip()
        if line:
            lines.append(line)
    return "\n".join(lines)


def looks_garbled(text: str) -> bool:
    """
    True when a page's text layer is probably broken: private-use glyphs,
    replacement characters, or mostly "words" without vowels, which is what
    legacy Hindi fonts (Kruti Dev and similar) produce, e.g. "fodkl dh izfØ;k".
    """
    if not text or len(text) < 80:
        return False
    if sum(1 for ch in text if 0xE000 <= ord(ch) <= 0xF8FF or ch == "\ufffd") > 5:
        return True
    words = re.findall(r"[A-Za-z]{3,}", text)
    if len(words) < 15:
        return False
    no_vowel = sum(1 for w in words if not re.search(r"[aeiouyAEIOUY]", w))
    odd = len(re.findall(r"[;Ø¼½¾ÅÄÆ]", text))
    return no_vowel / len(words) > 0.3 or odd > len(text) * 0.02


def _ocr_available() -> bool:
    try:
        import pytesseract
        pytesseract.get_tesseract_version()
        return True
    except Exception:
        return False


def _ocr_langs() -> str:
    try:
        import pytesseract
        have = set(pytesseract.get_languages(config=""))
        return "+".join(l for l in ("eng", "hin") if l in have) or "eng"
    except Exception:
        return "eng"


def _ocr_page(page) -> str:
    import pytesseract
    from PIL import Image
    pix = page.get_pixmap(dpi=200)
    img = Image.open(io.BytesIO(pix.tobytes("png")))
    return pytesseract.image_to_string(img, lang=_ocr_langs())


def extract_pdf_pages(data: bytes, use_ocr: bool = True) -> Tuple[List[str], Dict[str, List[int]], List[str]]:
    """
    Text of every page (1-based page numbers in the report lists), without the
    printed page number. Returns (pages, report {empty, ocr, garbled,
    printed_numbers}, warnings).
    """
    import pymupdf

    unreadable = ("This PDF could not be opened: it may be damaged or password-protected. "
                  "Save or export it again as a PDF and upload the new file.")
    try:
        doc = pymupdf.open(stream=data, filetype="pdf")
    except Exception as e:
        raise ValueError(unreadable) from e
    if doc.needs_pass or doc.page_count == 0:
        raise ValueError(unreadable)
    ocr_ok = use_ocr and _ocr_available()
    pages: List[str] = []
    report: Dict[str, Any] = {"empty": [], "ocr": [], "garbled": [], "printed_numbers": []}
    warnings: List[str] = []
    for i, page in enumerate(doc, start=1):
        text, printed = split_page_number(clean_page(page.get_text("text")))
        report["printed_numbers"].append(printed)
        garbled = looks_garbled(text)
        if garbled:
            report["garbled"].append(i)
        if (len(text) < EMPTY_PAGE_CHARS or garbled) and ocr_ok:
            try:
                ocr_text, printed_ocr = split_page_number(clean_page(_ocr_page(page)))
                if printed is None and printed_ocr is not None:
                    report["printed_numbers"][-1] = printed_ocr
                if len(ocr_text) >= EMPTY_PAGE_CHARS and not looks_garbled(ocr_text):
                    text = ocr_text
                    report["ocr"].append(i)
            except Exception as e:
                warnings.append(f"OCR failed on page {i}: {str(e)[:120]}")
        if garbled and i not in report["ocr"]:
            text = ""  # broken text would only produce nonsense chunks
        if len(text) < EMPTY_PAGE_CHARS:
            report["empty"].append(i)
            text = ""
        pages.append(text)
    if not ocr_ok and (report["empty"] or report["garbled"]):
        warnings.append("OCR is not installed in this environment, so scanned or broken pages were left out. "
                        "The Docker image includes Tesseract.")
    if report["garbled"]:
        warnings.append(f"{len(report['garbled'])} page(s) use a legacy font whose text layer is garbled "
                        f"(pages {_ranges(report['garbled'])}).")
    if pages and len(report["empty"]) == len(pages):
        warnings.append("No text could be read from any page. The PDF may be a scan; check that OCR is installed.")
    return pages, report, warnings


def _ranges(nums: List[int]) -> str:
    out, start, prev = [], None, None
    for n in sorted(nums):
        if start is None:
            start = prev = n
        elif n == prev + 1:
            prev = n
        else:
            out.append(f"{start}-{prev}" if start != prev else str(start))
            start = prev = n
    if start is not None:
        out.append(f"{start}-{prev}" if start != prev else str(start))
    return ", ".join(out)


# ── Book page numbers ────────────────────────────────────────────────────────

def split_page_number(text: str) -> Tuple[str, Optional[int]]:
    """
    The number printed on a page is usually alone at the top or bottom, and
    PDFs often store it one digit per line ("1", "5", "5" = 155). Returns the
    page text without it, and the number (or None).
    """
    lines = text.splitlines()
    nonblank = [i for i, l in enumerate(lines) if l.strip()]
    if not nonblank:
        return text, None

    def digits_run(idxs):
        run = []
        for i in idxs:
            t = lines[i].strip()
            if re.fullmatch(r"\d{1,3}", t) and len("".join(lines[j].strip() for j in run) + t) <= 3:
                run.append(i)
            else:
                break
        return run

    for run in (digits_run(nonblank), digits_run(list(reversed(nonblank)))):
        if run:
            ordered = sorted(run)
            number = int("".join(lines[i].strip() for i in ordered))
            if number > 0:
                keep = [l for i, l in enumerate(lines) if i not in set(run)]
                return "\n".join(keep), number
    return text, None


def book_page_numbers(printed: List[Optional[int]]) -> List[Optional[int]]:
    """
    Fill in and sanity-check the printed numbers: a page's number is trusted
    when it fits the offset of the pages around it; pages without a number get
    the offset of the nearest trusted page. A book with too few numbers gets
    None everywhere (citations then use PDF pages).
    """
    n = len(printed)
    offsets = [p - (i + 1) if p is not None else None for i, p in enumerate(printed)]
    found = [i for i, o in enumerate(offsets) if o is not None]
    if len(found) < max(3, n * 0.2):
        return [None] * n
    trusted: List[Optional[int]] = [None] * n
    for k, i in enumerate(found):
        neighbours = [offsets[found[x]] for x in (k - 2, k - 1, k + 1, k + 2) if 0 <= x < len(found)]
        if offsets[i] in neighbours:
            trusted[i] = offsets[i]
    known = [i for i, o in enumerate(trusted) if o is not None]
    if not known:
        return [None] * n
    out: List[Optional[int]] = []
    for i in range(n):
        if trusted[i] is None:
            prev = max((k for k in known if k < i), default=None)
            nxt = min((k for k in known if k > i), default=None)
            src = prev if prev is not None else nxt
            off = trusted[src]
        else:
            off = trusted[i]
        out.append(i + 1 + off if i + 1 + off > 0 else None)
    return out


def book_page_offset(pages: List[str]) -> Optional[int]:
    """Most common printed-minus-PDF page offset (kept for callers that need one number)."""
    nums = book_page_numbers([split_page_number(p)[1] for p in pages])
    diffs = [b - (i + 1) for i, b in enumerate(nums) if b is not None]
    return Counter(diffs).most_common(1)[0][0] if diffs else None


# ── Headings and chunks ──────────────────────────────────────────────────────

def heading_of(line: str) -> Optional[Tuple[str, str]]:
    """('unit' | 'activity' | ..., normalised heading) when a line is a section heading."""
    m = _HEADING.match(line)
    if not m or len(line) > 110:
        return None
    kind = m.group(1).lower()
    title = m.group(3).strip(" .:-–")
    label = f"{kind.title()} {m.group(2).upper() if not m.group(2).isdigit() else m.group(2)}"
    return kind, f"{label}: {title}" if title else label


def looks_like_contents(text: str) -> bool:
    """Table-of-contents / index chunks: most lines end in a page number."""
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    if len(lines) < 5:
        return False
    numbered = sum(1 for l in lines if re.search(r"\d{1,3}$", l))
    return numbered / len(lines) >= 0.5


def _unit_label_first(page_lines: List[str]) -> List[str]:
    """Some books print a bare side label ("Unit : 7") after the first activity
    heading on the page. Move such a label to just before that heading, so the
    activity is filed under the right unit."""
    first_sub = None
    for li, line in enumerate(page_lines):
        h = heading_of(line)
        if not h:
            continue
        if h[0] not in _TOP_LEVEL:
            if first_sub is None:
                first_sub = li
        elif first_sub is not None and ":" not in h[1]:
            label = page_lines[li]
            return page_lines[:first_sub] + [label] + page_lines[first_sub:li] + page_lines[li + 1:]
    return page_lines


def chunk_pages(pages: List[str], book_pages: Optional[List[Optional[int]]] = None,
                paged: Optional[bool] = None) -> List[Dict[str, Any]]:
    """
    Overlapping chunks of ~CHUNK_TARGET_CHARS. A Unit/Chapter/Activity heading
    starts a new chunk (once the current one has some text) and is recorded as
    the chunk's heading, e.g. "Unit 7 › Activity 5: I-Message".
    """
    # pasted text has no pages; a PDF has, even a one-page one
    has_pages = paged if paged is not None else len(pages) > 1
    book_pages = book_pages or [None] * len(pages)
    lines: List[Tuple[Optional[int], str, Optional[str]]] = []   # (page, line, heading if this line is one)
    for i, page in enumerate(pages, start=1):
        page_lines = _unit_label_first(clean_page(page).splitlines())
        for li, line in enumerate(page_lines):
            h = heading_of(line)
            if h and ":" not in h[1] and li + 1 < len(page_lines):
                # "Activity 5" on its own line: the title is the next short line
                title = page_lines[li + 1].strip()
                if 2 < len(title) <= 80 and not heading_of(title) and not re.fullmatch(r"[\d\W]+", title):
                    h = (h[0], f"{h[1]}: {title.rstrip('.:')}")
            while len(line) > CHUNK_MAX_CHARS:
                cut = line.rfind(". ", 0, CHUNK_MAX_CHARS)
                cut = cut + 1 if cut > CHUNK_TARGET_CHARS // 2 else CHUNK_MAX_CHARS
                lines.append((i if has_pages else None, line[:cut].strip(), None))
                line = line[cut:].strip()
            if line:
                lines.append((i if has_pages else None, line, f"{h[0]}|{h[1]}" if h else None))

    chunks: List[Dict[str, Any]] = []
    current: List[Tuple[Optional[int], str]] = []
    size = 0
    top: Optional[str] = None       # current Unit / Chapter
    sub: Optional[str] = None       # current Activity / Lesson / Section
    chunk_heading: Optional[str] = None
    only_headings = True            # the current chunk has no body text yet

    def heading_now() -> Optional[str]:
        if top and sub:
            return f"{top} › {sub}"
        return sub or top

    def emit():
        text = "\n".join(l for _, l in current).strip()
        if not text:
            return
        page_nos = [p for p, _ in current if p is not None]
        ps, pe = (min(page_nos), max(page_nos)) if page_nos else (None, None)
        chunks.append({
            "chunk_index": len(chunks),
            "content": text,
            "page_start": ps,
            "page_end": pe,
            "char_count": len(text),
            "heading": chunk_heading,
            "book_page_start": book_pages[ps - 1] if ps else None,
            "book_page_end": book_pages[pe - 1] if pe else None,
            "kind": "contents" if looks_like_contents(text) else "content",
        })

    for page_no, line, h in lines:
        if h:
            kind, label = h.split("|", 1)
            if size >= MIN_CHUNK_AT_HEADING:
                emit()
                current, size = [], 0
            if kind in _TOP_LEVEL:
                top, sub = label, None
            else:
                sub = label
            if not current or only_headings:
                # nothing but headings so far: the most specific one names the chunk
                chunk_heading = heading_now()
        if not current:
            chunk_heading = heading_now()
            only_headings = True
        if not h:
            only_headings = False
        current.append((page_no, line))
        size += len(line) + 1
        if size >= CHUNK_TARGET_CHARS:
            emit()
            tail, tail_size = [], 0
            for item in reversed(current):
                if tail_size + len(item[1]) > CHUNK_OVERLAP_CHARS:
                    break
                tail.insert(0, item)
                tail_size += len(item[1]) + 1
            current, size = tail, tail_size
            chunk_heading = heading_now()
            only_headings = False
    if current and (not chunks or size > CHUNK_OVERLAP_CHARS):
        emit()
    return chunks


# ── Jobs ─────────────────────────────────────────────────────────────────────

_running: Dict[str, str] = {}     # module_id -> job_id
_lock = threading.Lock()


def _job(job_id: str, **fields) -> None:
    db.client.table("ingestion_jobs").update(fields).eq("id", job_id).execute()


def _module(module_id: str, **fields) -> None:
    db.client.table("training_modules").update(fields).eq("id", module_id).execute()


def start(module_id: str, source: str = "pdf", wait: bool = False) -> Dict[str, Any]:
    """Create the job row and run it in the background (or now, with wait=True)."""
    rows = (db.client.table("training_modules").select("id, title, pdf_storage_path")
            .eq("id", module_id).execute().data or [])
    if not rows:
        raise ValueError("Module not found")
    if source == "pdf" and not rows[0].get("pdf_storage_path"):
        source = "text"
    job = db.client.table("ingestion_jobs").insert({"module_id": module_id, "status": "queued"}).execute().data[0]
    _module(module_id, ingestion_status="queued")
    with _lock:
        _running[module_id] = job["id"]
    if wait:
        run(job["id"], module_id, source)
        return db.client.table("ingestion_jobs").select("*").eq("id", job["id"]).execute().data[0]
    threading.Thread(target=run, args=(job["id"], module_id, source), daemon=True).start()
    return job


def run(job_id: str, module_id: str, source: str) -> None:
    import rag  # late import: rag imports this module

    t0 = time.time()
    client = db.client
    try:
        _job(job_id, status="processing", stage="reading", started_at=_now())
        _module(module_id, ingestion_status="processing")
        module = client.table("training_modules").select("*").eq("id", module_id).execute().data[0]
        report: Dict[str, Any] = {"empty": [], "ocr": [], "garbled": []}
        warnings: List[str] = []
        printed: List[Optional[int]] = []
        file_hash = module.get("file_hash")
        duplicate_of = None

        if source == "pdf":
            data = client.storage.from_(STORAGE_BUCKET).download(module["pdf_storage_path"])
            file_hash = hashlib.sha256(data).hexdigest()
            dups = (client.table("training_modules").select("id, title").eq("file_hash", file_hash)
                    .neq("id", module_id).limit(1).execute().data or [])
            if dups:
                duplicate_of = dups[0]["id"]
                warnings.append(f"The same file is also in the library as \"{dups[0]['title']}\".")
            _job(job_id, stage="extracting", file_hash=file_hash)
            pages, report, more = extract_pdf_pages(data)
            printed = report.get("printed_numbers") or []
            warnings += more
            full_content = "\f".join(pages)
        else:
            full_content = module.get("full_content") or ""
            pages = full_content.split("\f") if "\f" in full_content else [full_content]
            split = [split_page_number(p) for p in pages]
            pages, printed = [t for t, _ in split], [n for _, n in split]

        if not full_content.strip():
            raise ValueError("No text could be read from this module. " + " ".join(warnings))

        _job(job_id, stage="chunking")
        paged = source == "pdf" or len(pages) > 1
        book_pages = book_page_numbers(printed) if len(pages) > 1 else [None] * len(pages)
        chunks = chunk_pages(pages, book_pages, paged=paged)
        if not chunks:
            raise ValueError("The text produced no chunks.")
        has_book_pages = any(b is not None for b in book_pages)
        if not has_book_pages and len(pages) > 5:
            warnings.append("Printed page numbers were not found, so citations use PDF page numbers.")
        contents = sum(1 for c in chunks if c["kind"] == "contents")

        # one transaction: the old chunks stay if this fails
        client.rpc("replace_module_chunks", {"p_module_id": module_id, "p_chunks": chunks}).execute()

        status = "pending" if settings.GEMINI_API_KEY else "skipped"
        summary = {
            "pages": len(pages), "chunks": len(chunks), "content_chunks": len(chunks) - contents,
            "contents_chunks": contents, "book_page_numbers": has_book_pages,
            "empty_pages": report["empty"], "ocr_pages": report["ocr"], "garbled_pages": report["garbled"],
            "duplicate_of": duplicate_of, "warnings": warnings, "source": source,
            "seconds": round(time.time() - t0, 1),
        }
        _module(module_id, full_content=full_content, file_hash=file_hash, chunk_count=len(chunks),
                page_count=len(pages) if paged else None, embedding_model=None,
                embedding_status=status, embedding_error=None, indexed_at=_now(),
                ingestion_status="ready", ingestion_report=summary)
        _job(job_id, status="ready", stage="embedding" if status == "pending" else "done",
             pages=len(pages), chunks=len(chunks), empty_pages=report["empty"], ocr_pages=report["ocr"],
             garbled_pages=report["garbled"], duplicate_of=duplicate_of, warnings=warnings,
             finished_at=_now())
        print(f"[ingest] {module.get('title')}: {summary}")

        if status == "pending":
            rag.embed_module_async(module_id)
    except Exception as e:
        traceback.print_exc()
        _job(job_id, status="failed", error=str(e)[:500], finished_at=_now())
        # the module keeps its previous chunks; only the status says it failed
        _module(module_id, ingestion_status="failed",
                ingestion_report={"error": str(e)[:500], "failed_at": _now()})
    finally:
        with _lock:
            if _running.get(module_id) == job_id:
                _running.pop(module_id, None)
