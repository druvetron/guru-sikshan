"""
assistant.py: the stateless brain of the Guru Sikshan Assistant.

backend-api owns sessions (who may see what, what is stored); this service
gets everything it needs in each request and remembers nothing.

  POST /api/assistant/answer   first answer for a new question: retrieval over
                               the whole library + grounded answer. The top
                               chunks become the session's pinned context.
  POST /api/assistant/chat     follow-up, answered ONLY from the pinned chunks.
                               Streams Server-Sent Events. If the chunks do not
                               cover it the verdict is out_of_context and the
                               text is the fixed OUT_OF_CONTEXT message.
  POST /api/assistant/agent    run a specialist on the pinned chunks:
                               lesson_plan, worksheet, translator, escalation
  POST /api/assistant/route    pick the specialist for a free-text request
  POST /api/retrieve           admin retrieval test: top chunks (+ answer)

Rules the code enforces (not the model):
  * the out-of-context message is fixed text chosen here
  * specialists see only the pinned chunks, and decline otherwise
  * citations [n] are checked against the pinned chunk numbers
"""
import json
import re
import time
from typing import Any, Dict, Iterator, List, Optional

from flask import Blueprint, Response, g, jsonify, request, stream_with_context

import rag
import settings
from jwt_auth import require_admin_or_higher, require_jwt

assistant_bp = Blueprint("assistant", __name__)

OUT_OF_CONTEXT = "Out of context. This is not covered by the sources above."
SENTINEL = "OUT_OF_CONTEXT"
MAX_HISTORY = 8          # messages of history sent to the model
MAX_MESSAGE_CHARS = 1000


# ── helpers ──────────────────────────────────────────────────────────────────

def _passages(chunks: List[Dict[str, Any]]) -> str:
    return rag._context_block(chunks)


def _history_block(history: List[Dict[str, Any]]) -> str:
    lines = []
    for m in history[-MAX_HISTORY:]:
        who = "Teacher" if m.get("role") == "user" else "Assistant"
        text = re.sub(r"\s+", " ", str(m.get("content") or ""))[:600]
        lines.append(f"{who}: {text}")
    return "\n".join(lines) or "(no earlier messages)"


def _valid_cites(text: str, chunks: List[Dict[str, Any]]) -> List[int]:
    allowed = {int(c.get("n")) for c in chunks if c.get("n") is not None}
    return sorted({int(n) for n in re.findall(r"\[(\d+)\]", text) if int(n) in allowed})


def _strip_bad_cites(text: str, chunks: List[Dict[str, Any]]) -> str:
    allowed = {int(c.get("n")) for c in chunks if c.get("n") is not None}
    return re.sub(r"\[(\d+)\]", lambda m: m.group(0) if int(m.group(1)) in allowed else "", text)


def _caller_ok() -> bool:
    user = getattr(g, "user", None) or {}
    return user.get("role") in ("teacher", "admin", "super_admin")


def _json_from(text: str) -> Optional[Dict[str, Any]]:
    text = (text or "").strip()
    text = re.sub(r"^```(?:json)?|```$", "", text, flags=re.MULTILINE).strip()
    try:
        return json.loads(text)
    except Exception:
        m = re.search(r"\{.*\}", text, re.DOTALL)
        if m:
            try:
                return json.loads(m.group(0))
            except Exception:
                return None
    return None


# ── first answer ─────────────────────────────────────────────────────────────

@assistant_bp.route("/api/assistant/answer", methods=["POST"])
@require_jwt(auth_required=True)
def first_answer():
    if not _caller_ok():
        return jsonify(error="Not allowed"), 403
    body = request.get_json(silent=True) or {}
    question = str(body.get("question") or "").strip()[:MAX_MESSAGE_CHARS]
    if len(question) < 3:
        return jsonify(error="question is required"), 400
    t0 = time.time()
    result = rag.answer_question(question, k=3)
    latency = int((time.time() - t0) * 1000)
    pinned = result["sources"] if result["status"] == "answered" else []
    rag.log_interaction("assistant", question, result, session_id=body.get("session_id"),
                        issue_id=body.get("issue_id"), teacher_id=body.get("teacher_id"), latency_ms=latency)
    return jsonify(success=True, latency_ms=latency, pinned_chunks=pinned, **{
        k: result[k] for k in ("answer", "status", "confidence", "confidence_label", "cited", "source",
                               "signals", "model", "prompt")
    })


# ── follow-up chat ───────────────────────────────────────────────────────────

def _chat_prompt(chunks: List[Dict[str, Any]], history: List[Dict[str, Any]], message: str) -> str:
    return f"""You are the Guru Sikshan Assistant helping a school teacher in India.
You may use ONLY the numbered passages below, which come from the teacher's training books.

Decide first: can the teacher's new message be answered from these passages, using the
conversation so far to understand what "it", "this activity" and similar words refer to?
- If NOT (the passages do not contain the needed information, or the message is about another
  topic), reply with exactly {SENTINEL} and nothing else.
- If YES, reply with "ANSWER:" followed by the answer. Use only facts from the passages, cite them
  like [1] or [2][3], keep it practical and under 150 words, plain text without markdown.

Passages:
{_passages(chunks)}

Conversation so far:
{_history_block(history)}

Teacher's new message: {message}

Reply:"""


def _sse(event: Dict[str, Any]) -> str:
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n"


def _decide(buffer: str) -> Optional[str]:
    """None while the first words could still be either marker."""
    h = re.sub(r"[\s*`\"]+", " ", buffer).strip().upper().replace(" ", "_")
    if not h:
        return None
    if h.startswith(SENTINEL):
        return "out_of_context"
    if SENTINEL.startswith(h):
        return None
    if h.startswith("ANSWER:") or not "ANSWER:".startswith(h):
        return "answered"
    return None


def _chat_events(chunks, history, message) -> Iterator[str]:
    t0 = time.time()
    prompt = _chat_prompt(chunks, history, message)

    def done(verdict, answer, model=settings.GEMINI_MODEL):
        return _sse({"type": "done", "verdict": verdict, "answer": answer,
                     "cited": _valid_cites(answer, chunks) if verdict == "answered" else [],
                     "prompt": prompt, "model": model, "latency_ms": int((time.time() - t0) * 1000)})

    if not chunks:
        yield _sse({"type": "verdict", "verdict": "out_of_context"})
        yield done("out_of_context", OUT_OF_CONTEXT, None)
        return
    try:
        buffer, verdict, answer = "", None, ""
        for part in settings.gemini_model(temperature=0.2).generate_content(prompt, stream=True):
            text = part.text or ""
            if verdict is None:
                buffer += text
                verdict = _decide(buffer)
                if verdict == "out_of_context":
                    break
                if verdict == "answered":
                    yield _sse({"type": "verdict", "verdict": verdict})
                    first = re.sub(r"^\s*\**ANSWER:\**\s*", "", buffer, flags=re.IGNORECASE)
                    answer += first
                    if first:
                        yield _sse({"type": "delta", "text": first})
                continue
            answer += text
            if text:
                yield _sse({"type": "delta", "text": text})
        if verdict is None:   # very short reply
            verdict = "answered" if buffer.strip() and _decide(buffer + " x") == "answered" else "out_of_context"
            if verdict == "answered":
                answer = re.sub(r"^\s*\**ANSWER:\**\s*", "", buffer, flags=re.IGNORECASE)
                yield _sse({"type": "verdict", "verdict": verdict})
                yield _sse({"type": "delta", "text": answer})
        if verdict == "out_of_context":
            yield _sse({"type": "verdict", "verdict": verdict})
            yield done(verdict, OUT_OF_CONTEXT)
            return
        yield done(verdict, _strip_bad_cites(answer.strip(), chunks))
    except settings.BudgetExceeded:
        yield done("error", rag.BUSY_ANSWER, None)
    except Exception as e:
        if settings.is_busy_error(e):
            yield done("error", settings.MODEL_BUSY_MESSAGE, None)
        else:
            yield done("error", f"The assistant could not answer right now ({str(e)[:100]}).")


@assistant_bp.route("/api/assistant/chat", methods=["POST"])
@require_jwt(auth_required=True)
def chat():
    if not _caller_ok():
        return jsonify(error="Not allowed"), 403
    body = request.get_json(silent=True) or {}
    chunks = body.get("pinned_chunks") or []
    history = body.get("history") or []
    message = str(body.get("message") or "").strip()[:MAX_MESSAGE_CHARS]
    if not message:
        return jsonify(error="message is required"), 400
    if body.get("stream", True):
        return Response(stream_with_context(_chat_events(chunks, history, message)),
                        mimetype="text/event-stream",
                        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
    done = None
    for ev in _chat_events(chunks, history, message):
        data = json.loads(ev[len("data: "):])
        if data["type"] == "done":
            done = data
    return jsonify(success=True, **(done or {}))


# ── specialists ──────────────────────────────────────────────────────────────

AGENTS = {
    "lesson_plan": "Lesson plan",
    "worksheet": "Worksheet",
    "translator": "Hindi",
    "escalation": "Ask a mentor",
}

_DECLINE = 'If the passages do not support this, return exactly {"declined": true}.'


def _lesson_prompt(chunks, history, instruction):
    return f"""Write a lesson plan for a school teacher using ONLY the numbered passages below.
Every step must come from the passages and cite them with their numbers.
{_DECLINE}
Teacher's request: {instruction or "A lesson plan for one period based on these passages."}
Conversation so far:
{_history_block(history)}

Passages:
{_passages(chunks)}

Return JSON only, in this shape:
{{"title": "...", "duration_minutes": 40, "grade": "...", "objectives": ["..."],
  "materials": ["..."],
  "steps": [{{"minutes": 5, "activity": "...", "cite": [1]}}],
  "assessment": "...", "cite": [1, 2]}}"""


def _worksheet_prompt(chunks, history, instruction):
    return f"""Write a student worksheet using ONLY the numbered passages below. Every question and
answer must come from the passages and cite them.
{_DECLINE}
Teacher's request: {instruction or "A worksheet of about 6 questions based on these passages."}
Conversation so far:
{_history_block(history)}

Passages:
{_passages(chunks)}

Return JSON only, in this shape:
{{"title": "...", "instructions": "...",
  "questions": [{{"type": "short_answer" | "mcq" | "activity", "question": "...",
                  "options": ["..."], "answer": "...", "cite": [1]}}],
  "cite": [1, 2]}}"""


def _card_text(card: Dict[str, Any]) -> str:
    """Plain text of a lesson-plan or worksheet card, for translation."""
    out = [str(card.get("title") or "")]
    if card.get("objectives"):
        out.append("Objectives: " + "; ".join(map(str, card["objectives"])))
    if card.get("materials"):
        out.append("Materials: " + "; ".join(map(str, card["materials"])))
    for st in card.get("steps") or []:
        out.append(f"({st.get('minutes', '')} min) {st.get('activity', '')}")
    if card.get("assessment"):
        out.append("Assessment: " + str(card["assessment"]))
    if card.get("instructions"):
        out.append(str(card["instructions"]))
    for i, q in enumerate(card.get("questions") or [], 1):
        line = f"{i}. {q.get('question', '')}"
        if q.get("options"):
            line += " Options: " + " / ".join(map(str, q["options"]))
        if q.get("answer"):
            line += f" Answer: {q['answer']}"
        out.append(line)
    return "\n".join(x for x in out if x.strip())


def _translator_prompt(chunks, history, instruction):
    # The latest assistant answer or card; never a translation or a mentor note.
    last = ""
    for m in reversed(history):
        if m.get("role") != "assistant" or m.get("agent") in ("translator", "escalation"):
            continue
        if isinstance(m.get("card"), dict) and (m["card"].get("steps") or m["card"].get("questions")):
            last = _card_text(m["card"])
        elif m.get("content") and m["content"] != OUT_OF_CONTEXT:
            last = m["content"]
        if last:
            break
    text = instruction or last
    return f"""Translate the text below into simple, natural Hindi (Devanagari) for a school teacher.
Keep citation numbers like [1] exactly as they are. Do not add anything that is not in the text.
Return JSON only: {{"text": "..."}}

Text:
{text}"""


def _escalation_prompt(chunks, history, instruction):
    return f"""A teacher wants a human mentor to help. Summarise the problem for the mentor in 2-3
sentences: what the teacher asked, what the assistant suggested (with book pages if given), and
what is still unresolved. Use only the conversation below. Return JSON only: {{"summary": "..."}}

Teacher's note: {instruction or "(none)"}
Conversation:
{_history_block(history)}"""


_PROMPTS = {
    "lesson_plan": _lesson_prompt,
    "worksheet": _worksheet_prompt,
    "translator": _translator_prompt,
    "escalation": _escalation_prompt,
}


def run_agent(agent: str, chunks: List[Dict[str, Any]], history: List[Dict[str, Any]],
              instruction: str = "") -> Dict[str, Any]:
    t0 = time.time()
    prompt = _PROMPTS[agent](chunks, history, instruction)
    base = {"agent": agent, "prompt": prompt, "model": settings.GEMINI_MODEL}
    if agent in ("lesson_plan", "worksheet") and not chunks:
        return {**base, "status": "declined", "card": None, "text": OUT_OF_CONTEXT, "cited": [], "latency_ms": 0}
    try:
        raw = settings.gemini_model(json_output=True, temperature=0.3).generate_content(prompt).text
        data = _json_from(raw) or {}
    except (settings.BudgetExceeded, settings.ModelBusy) as e:
        if agent == "escalation":
            data = {"summary": instruction or "The teacher asked for help from a mentor."}
        else:
            text = rag.BUSY_ANSWER if isinstance(e, settings.BudgetExceeded) else settings.MODEL_BUSY_MESSAGE
            return {**base, "status": "error", "card": None, "text": text, "cited": [],
                    "latency_ms": int((time.time() - t0) * 1000)}
    except Exception as e:
        if agent == "escalation":
            data = {"summary": instruction or "The teacher asked for help from a mentor."}
        else:
            return {**base, "status": "error", "card": None, "cited": [],
                    "text": f"The {AGENTS[agent]} assistant could not run right now ({str(e)[:100]}).",
                    "latency_ms": int((time.time() - t0) * 1000)}
    latency = int((time.time() - t0) * 1000)
    if data.get("declined"):
        return {**base, "status": "declined", "card": None, "text": OUT_OF_CONTEXT, "cited": [], "latency_ms": latency}

    allowed = {int(c["n"]) for c in chunks if c.get("n") is not None}
    cited = set()

    def keep(nums):
        good = [int(n) for n in (nums or []) if str(n).isdigit() and int(n) in allowed]
        cited.update(good)
        return good

    if agent == "lesson_plan":
        steps = [{**st, "cite": keep(st.get("cite"))} for st in data.get("steps") or []]
        if not steps or not any(st["cite"] for st in steps):
            return {**base, "status": "declined", "card": None, "text": OUT_OF_CONTEXT, "cited": [], "latency_ms": latency}
        card = {**data, "steps": steps, "cite": keep(data.get("cite"))}
        text = f"Lesson plan: {card.get('title') or 'Untitled'}"
    elif agent == "worksheet":
        qs = [{**q, "cite": keep(q.get("cite"))} for q in data.get("questions") or []]
        if not qs or not any(q["cite"] for q in qs):
            return {**base, "status": "declined", "card": None, "text": OUT_OF_CONTEXT, "cited": [], "latency_ms": latency}
        card = {**data, "questions": qs, "cite": keep(data.get("cite"))}
        text = f"Worksheet: {card.get('title') or 'Untitled'} ({len(qs)} questions)"
    elif agent == "translator":
        text = str(data.get("text") or "").strip()
        if not text:
            return {**base, "status": "error", "card": None, "text": "Nothing to translate yet.", "cited": [],
                    "latency_ms": latency}
        keep(re.findall(r"\[(\d+)\]", text))
        card = {"language": "Hindi", "text": text}
    else:  # escalation
        summary = re.sub(r"\s*\[\d+(?:\s*,\s*\d+)*\]", "", str(data.get("summary") or instruction or "")).strip()
        card = {"summary": summary}
        text = "Sent to a mentor. They will review this conversation."
    return {**base, "status": "ok", "card": card, "text": text, "cited": sorted(cited), "latency_ms": latency}


@assistant_bp.route("/api/assistant/agent", methods=["POST"])
@require_jwt(auth_required=True)
def agent_route():
    if not _caller_ok():
        return jsonify(error="Not allowed"), 403
    body = request.get_json(silent=True) or {}
    agent = body.get("agent")
    if agent not in _PROMPTS:
        return jsonify(error=f"Unknown agent. Use one of: {', '.join(_PROMPTS)}"), 400
    result = run_agent(agent, body.get("pinned_chunks") or [], body.get("history") or [],
                       str(body.get("instruction") or "")[:MAX_MESSAGE_CHARS])
    return jsonify(success=True, **result)


_ROUTES = [
    ("lesson_plan", r"\blesson ?plans?\b|\bplan (a|the|my) (lesson|class|period)\b"),
    ("worksheet", r"\bworksheets?\b|\bquiz\b|\bquestions? for (my )?(students|class)\b|\btest paper\b"),
    ("translator", r"\bhindi\b|\btranslat|\banuvad\b|\bअनुवाद\b"),
    ("escalation", r"\bmentor\b|\bescalat|\btalk to (a |someone|a person|a human)|\bhuman\b|\bdiet officer\b"),
]


def route(message: str) -> str:
    low = (message or "").lower()
    for agent, pattern in _ROUTES:
        if re.search(pattern, low):
            return agent
    return "coach"


@assistant_bp.route("/api/assistant/route", methods=["POST"])
@require_jwt(auth_required=True)
def route_endpoint():
    body = request.get_json(silent=True) or {}
    return jsonify(success=True, agent=route(str(body.get("message") or "")))


# ── admin retrieval test ─────────────────────────────────────────────────────

@assistant_bp.route("/api/retrieve", methods=["POST"])
@require_jwt(auth_required=True)
@require_admin_or_higher()
def retrieve_test():
    body = request.get_json(silent=True) or {}
    question = str(body.get("question") or "").strip()[:MAX_MESSAGE_CHARS]
    if not question:
        return jsonify(error="question is required"), 400
    k = max(1, min(int(body.get("k") or 3), 10))
    if body.get("answer"):
        result = rag.answer_question(question, k=k)
        rag.log_interaction("admin_test", question, result)
        return jsonify(success=True, chunks=result["candidate_sources"], **{
            x: result[x] for x in ("answer", "status", "confidence", "confidence_label", "source", "signals")})
    r = rag.retrieve(question, k=k)
    rag.log_interaction("admin_test", question, {**r, "answer": None, "status": "answered" if r["sufficient"]
                                                  else "insufficient_context"}, chunks=r["sources"])
    return jsonify(success=True, chunks=r["sources"], status="answered" if r["sufficient"] else "insufficient_context",
                   confidence=r["confidence"], confidence_label=r["confidence_label"],
                   source=rag.source_line(r["sources"]), signals=r["signals"])
