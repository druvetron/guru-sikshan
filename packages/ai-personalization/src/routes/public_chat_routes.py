"""
public_chat_routes.py: partner chat API (/api/public/chat/*), Gemini-backed.

Auth: partners get a scoped JWT from /api/public/auth/token (client_credentials).
Sessions live in `api_sessions`, the conversation in `api_chat_messages`.
Answers are grounded on matching training-module text from Supabase (no RAGFlow).
"""
import json
import os
import time
import uuid
from datetime import datetime, timedelta, timezone

from flask import Blueprint, Response, g, jsonify, request, stream_with_context

import settings
from passages import best_passages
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
    """Return (prompt, sources) for Gemini."""
    modules = db.search_modules_for_context(
        board=context.get("board", ""), subject=context.get("subject", ""),
        class_name=str(context.get("grade", "")), topic=message[:120], limit=3,
    )
    sources, refs = [], []
    for m in modules:
        body = (m.get("full_content") or m.get("description") or "").strip()
        passages = best_passages(body, message, max_chars=2500)
        if passages:
            refs.append(f"[{m.get('title')}]\n" + "\n...\n".join(passages))
            sources.append({"id": m.get("id"), "document_name": m.get("title"), "content": passages[0][:300]})

    profile = ", ".join(f"{k}: {v}" for k, v in context.items()
                        if k in ("role", "grade", "subject", "language", "state", "board") and v)
    convo = "\n".join(f"{h['role'].upper()}: {h['content']}" for h in history)
    reference_block = ("Reference material from Guru-Sikshan training modules:\n" + "\n---\n".join(refs)) if refs else ""

    prompt = f"""You are Guru-Sikshan, a helpful assistant for Indian school teachers and teacher educators.
Give practical, classroom-ready answers. Prefer low-resource activities. If you are unsure, say so.
Reply in the user's language when it is clear from their message{f' (profile: {profile})' if profile else ''}.

{reference_block}

Conversation so far:
{convo}

USER: {message}
ASSISTANT:"""
    return prompt, sources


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
        prompt, sources = _build_prompt(session_row.get("context_json") or {}, _history(session_id), message)
        answer = settings.gemini_model(temperature=0.4).generate_content(prompt).text.strip()
    except Exception as e:
        log_request("/chat/message", 502, start, str(e))
        return jsonify({"error": "upstream_error", "message": "LLM call failed", "details": str(e)}), 502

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

    prompt, sources = _build_prompt(session_row.get("context_json") or {}, _history(session_id), message)

    def generate():
        parts = []
        try:
            for chunk in settings.gemini_model(temperature=0.4).generate_content(prompt, stream=True):
                text = getattr(chunk, "text", "") or ""
                if text:
                    parts.append(text)
                    yield f"data: {json.dumps({'delta': text})}\n\n"
            yield f"data: {json.dumps({'sources': sources})}\n\n"
        except Exception as e:
            yield f"data: {json.dumps({'error': str(e)})}\n\n"
        finally:
            if parts:
                _save_message(session_id, "user", message)
                _save_message(session_id, "assistant", "".join(parts), sources)
            yield "data: [DONE]\n\n"

    log_request("/chat/message/stream", 200, start)
    return Response(stream_with_context(generate()), mimetype="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
