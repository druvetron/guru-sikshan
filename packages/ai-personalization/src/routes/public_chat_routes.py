"""
public_chat_routes.py: partner chat API (/api/public/chat/*), Gemini-backed.

Auth: partners get a scoped JWT from /api/public/auth/token (client_credentials).
Sessions live in `api_sessions`, the conversation in `api_chat_messages`.
Answers are grounded on matching training-module text from Supabase (no RAGFlow).
"""
import json
import os
import time
import traceback
import uuid
from datetime import datetime, timedelta, timezone

from flask import Blueprint, Response, g, jsonify, request, stream_with_context

import settings
import rag
from middleware.audit_logger import log_request
from middleware.auth_middleware import require_token
from middleware.rate_limiter import rate_limit
from supabase_client import db

public_chat_bp = Blueprint("public_chat", __name__, url_prefix="/api/public/chat")

SESSION_TTL_SECONDS = int(os.getenv("SESSION_TTL_SECONDS", "86400"))  # 24h
HISTORY_TURNS = 10
MAX_MESSAGE_CHARS = 4000


def _make_session_id() -> str:
    return "sess_" + uuid.uuid4().hex


def _get_valid_session(session_id: str, client_id: str):
    """Fetch a session row, enforcing ownership and expiry."""
    result = (db.client.table("api_sessions").select("*")
              .eq("internal_session_id", session_id).eq("client_id", client_id).execute())
    if not result.data:
        return None, "session_not_found"
    row = result.data[0]
    if datetime.fromisoformat(row["expires_at"]) < datetime.now(timezone.utc):
        return None, "session_expired"
    return row, None


def _history(session_id: str) -> list:
    r = (db.client.table("api_chat_messages").select("role, content")
         .eq("session_id", session_id).order("created_at", desc=True)
         .limit(HISTORY_TURNS * 2).execute())
    return list(reversed(r.data or []))


def _save_message(session_id: str, role: str, content: str, sources=None) -> None:
    try:
        db.client.table("api_chat_messages").insert({
            "session_id": session_id, "role": role, "content": content, "sources": sources or [],
        }).execute()
    except Exception as e:
        print(f"[public_chat] could not store message: {e}")


def _build_prompt(context: dict, history: list, message: str):
    """
    Return (prompt, sources, sufficient). Sources are the stored module chunks
    that passed the relevance threshold (RAG). When none did, sufficient is
    False and the caller answers with rag.INSUFFICIENT_ANSWER without the LLM.
    """
    r = rag.retrieve(message, k=3)
    sources = [{
        "id": s["module_id"], "document_name": s["document"], "chunk_id": s["chunk_id"],
        "chunk_index": s["chunk_index"], "page_start": s.get("page_start"), "page_end": s.get("page_end"),
        "similarity": s.get("similarity"), "content": (s.get("content") or "")[:300],
    } for s in r["sources"]]
    if not r["sufficient"]:
        return "", [], False

    profile = ", ".join(f"{k}: {v}" for k, v in context.items()
                        if k in ("role", "grade", "subject", "language", "state", "board") and v)
    convo = "\n".join(f"{h['role'].upper()}: {h['content']}" for h in history)

    prompt = f"""You are Guru-Sikshan, an assistant for Indian school teachers and teacher educators.
Answer ONLY from the numbered context passages below and cite them like [1] or [2][3].
Give practical, classroom-ready answers. Reply in the user's language when it is clear from their
message{f' (profile: {profile})' if profile else ''}.
The question may word things differently from the context; if the context covers the same idea,
answer from it. Only if nothing in the context helps, reply with exactly this sentence and nothing else:
{rag.INSUFFICIENT_ANSWER}

Context:
{rag._context_block(r["sources"])}

Conversation so far:
{convo}

USER: {message}
ASSISTANT:"""
    return prompt, sources, True


def _normalise(answer: str, sources: list):
    """If the model said the context is not enough, return the fixed sentence and no sources."""
    if not answer or ("enough information" in answer.lower() and len(answer) < 220):
        return rag.INSUFFICIENT_ANSWER, []
    return answer, sources


def _read_message_body():
    body = request.get_json(silent=True) or {}
    return body.get("sessionId", "").strip(), body.get("message", "").strip()


# ── health ───────────────────────────────────────────────────
@public_chat_bp.route("/health", methods=["GET"])
def health():
    return jsonify({"ok": True, "service": "guru-sikshan-chat-api", "version": "v1",
                    "llm": settings.GEMINI_MODEL, "llm_configured": bool(settings.GEMINI_API_KEY)}), 200


# ── create session ───────────────────────────────────────────
@public_chat_bp.route("/session", methods=["POST"])
@require_token("chat:session:create")
@rate_limit("session")
def create_session():
    """
    POST /api/public/chat/session
    Body: { externalUserId?, context?: { role, grade, subject, language, state, board } }
    Returns: { sessionId, expiresIn }
    """
    start = time.time()
    body = request.get_json(silent=True) or {}
    session_id = _make_session_id()
    expires_at = datetime.now(timezone.utc) + timedelta(seconds=SESSION_TTL_SECONDS)

    try:
        db.client.table("api_sessions").insert({
            "client_id": g.client_id,
            "external_user_id": body.get("externalUserId", ""),
            "internal_session_id": session_id,
            "context_json": body.get("context", {}) or {},
            "expires_at": expires_at.isoformat(),
        }).execute()
    except Exception as e:
        log_request("/chat/session", 500, start, str(e))
        return jsonify({"error": "server_error", "message": "Could not create session"}), 500

    log_request("/chat/session", 201, start)
    return jsonify({"sessionId": session_id, "expiresIn": SESSION_TTL_SECONDS}), 201


# ── send message ─────────────────────────────────────────────
@public_chat_bp.route("/message", methods=["POST"])
@require_token("chat:message:send")
@rate_limit("message")
def send_message():
    """
    POST /api/public/chat/message
    Body: { sessionId, message }
    Returns: { answer, sources, sessionId }
    """
    start = time.time()
    session_id, message = _read_message_body()
    if not session_id or not message:
        log_request("/chat/message", 400, start, "missing_fields")
        return jsonify({"error": "invalid_request", "message": "sessionId and message are required"}), 400
    if len(message) > MAX_MESSAGE_CHARS:
        return jsonify({"error": "invalid_request", "message": f"message too long (max {MAX_MESSAGE_CHARS} chars)"}), 400

    session_row, err = _get_valid_session(session_id, g.client_id)
    if err:
        log_request("/chat/message", 401, start, err)
        return jsonify({"error": err}), 401

    try:
        prompt, sources, sufficient = _build_prompt(session_row.get("context_json") or {}, _history(session_id), message)
        if sufficient:
            answer = settings.gemini_model(temperature=0.3).generate_content(prompt).text.strip()
            answer, sources = _normalise(answer, sources)
        else:
            answer = rag.INSUFFICIENT_ANSWER
    except Exception as e:
        traceback.print_exc()
        if settings.is_busy_error(e):
            log_request("/chat/message", 503, start, "model_busy")
            return jsonify({"error": "model_busy", "message": settings.MODEL_BUSY_MESSAGE}), 503
        log_request("/chat/message", 502, start, str(e)[:300])
        return jsonify({"error": "upstream_error", "message": "The answer could not be produced. Please try again."}), 502

    _save_message(session_id, "user", message)
    _save_message(session_id, "assistant", answer, sources)
    log_request("/chat/message", 200, start)
    return jsonify({"answer": answer, "sources": sources, "sessionId": session_id}), 200


# ── streaming message ────────────────────────────────────────
@public_chat_bp.route("/message/stream", methods=["POST"])
@require_token("chat:message:send")
@rate_limit("message")
def send_message_stream():
    """Same body as /message; returns Server-Sent Events: {"delta": "..."} … [DONE]."""
    start = time.time()
    session_id, message = _read_message_body()
    if not session_id or not message:
        return jsonify({"error": "invalid_request"}), 400
    if len(message) > MAX_MESSAGE_CHARS:
        return jsonify({"error": "invalid_request", "message": f"message too long (max {MAX_MESSAGE_CHARS} chars)"}), 400

    session_row, err = _get_valid_session(session_id, g.client_id)
    if err:
        return jsonify({"error": err}), 401

    prompt, sources, sufficient = _build_prompt(session_row.get("context_json") or {}, _history(session_id), message)

    def generate():
        nonlocal sources
        parts = []
        try:
            if not sufficient:
                parts.append(rag.INSUFFICIENT_ANSWER)
                yield f"data: {json.dumps({'delta': rag.INSUFFICIENT_ANSWER})}\n\n"
                yield f"data: {json.dumps({'sources': []})}\n\n"
                return
            for chunk in settings.gemini_model(temperature=0.3).generate_content(prompt, stream=True):
                text = getattr(chunk, "text", "") or ""
                if text:
                    parts.append(text)
                    yield f"data: {json.dumps({'delta': text})}\n\n"
            _, sources = _normalise("".join(parts), sources)
            yield f"data: {json.dumps({'sources': sources})}\n\n"
        except Exception as e:
            traceback.print_exc()
            msg = settings.MODEL_BUSY_MESSAGE if settings.is_busy_error(e) else "The answer could not be produced. Please try again."
            yield f"data: {json.dumps({'error': msg})}\n\n"
        finally:
            if parts:
                _save_message(session_id, "user", message)
                _save_message(session_id, "assistant", "".join(parts), sources)
            yield "data: [DONE]\n\n"

    log_request("/chat/message/stream", 200, start)
    return Response(stream_with_context(generate()), mimetype="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
