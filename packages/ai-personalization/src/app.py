"""
app.py: Guru-Sikshan AI Personalization Service (Flask, port 5001)

using Gemini  LLM; Supabase is the only data store.

Blueprints / routes
  /health
  /api/issue-to-training          issue → RAG answer from module chunks (sources, confidence)
                                  → training assignment
  /api/modules/<id>/index         re-chunk a module's text now (+ embeddings)
  /api/modules/<id>/ingest        background ingestion: PDF pages, OCR, chunks, report
  /api/assistant/*                teacher assistant: first answer, pinned-chunk chat, agents
  /api/retrieve                   admin retrieval test
  /api/eval/run                   golden-question evaluation
  /api/analyze-issues/<teacher>   keyword-based gap analysis of a teacher's issues
  /api/analyze-cluster/<cluster>  common issues in a cluster
  /api/analyze-teacher-gaps       assessment-score gap analysis (ml_engine)
  /api/lesson/*                   lesson planner (lesson_planner_routes.py)
  /api/resources*                 curated external resources (resource_routes.py)
  /api/public/auth/token          partner client_credentials → JWT
  /api/public/chat/*              partner chat (Gemini)
"""
import settings  # noqa: F401  (must be first: loads env)

import os

if os.getenv("SENTRY_DSN"):
    import sentry_sdk  # error tracking, only when a DSN is configured
    sentry_sdk.init(dsn=os.getenv("SENTRY_DSN"), environment=os.getenv("APP_ENV", "production"),
                    traces_sample_rate=0.0, send_default_pii=False)

import threading
import traceback

from flask import Flask, g, jsonify, request
from flask_cors import CORS

from feedback_analyzer import feedback_analyzer
from jwt_auth import require_admin_or_higher, require_jwt
from lesson_planner_routes import lesson_bp
from ml_engine import analyzer
from resource_routes import resource_bp
from routes.public_auth_routes import public_auth_bp
from routes.public_chat_routes import public_chat_bp
from supabase_client import db
from assistant import assistant_bp
from evaluation import eval_bp
import ingest
import rag

app = Flask(__name__)
# Only the configured frontends may call this service from a browser; in
# production it is not published at all (backend-api calls it on the private
# Docker network, and Caddy exposes only /api/public/* for partners).
CORS(app, origins=settings.CORS_ORIGINS)

app.register_blueprint(lesson_bp)
app.register_blueprint(resource_bp)
app.register_blueprint(public_auth_bp)
app.register_blueprint(public_chat_bp)
app.register_blueprint(assistant_bp)
app.register_blueprint(eval_bp)


def _caller_may_act_for(teacher_id: str) -> bool:
    """Teachers may only act for themselves; admins for anyone."""
    user = getattr(g, "user", None) or {}
    if user.get("role") in ("admin", "super_admin"):
        return True
    return user.get("role") == "teacher" and user.get("user_id") == teacher_id


@app.route("/health", methods=["GET"])
def health_check():
    return jsonify({
        "status": "healthy",
        "service": "ai-personalization",
        "llm": settings.GEMINI_MODEL,
        "llm_configured": bool(settings.GEMINI_API_KEY),
    })


@app.route("/api/analyze-issues/<teacher_id>", methods=["POST", "GET"])
@require_jwt(auth_required=True)
def analyze_teacher_issues(teacher_id):
    if not _caller_may_act_for(teacher_id):
        return jsonify(error="Not allowed"), 403
    try:
        return jsonify(feedback_analyzer.analyze_teacher_feedback(teacher_id))
    except Exception as e:
        traceback.print_exc()
        return jsonify(error=str(e)), 500


@app.route("/api/analyze-cluster/<cluster>", methods=["GET"])
@require_jwt(auth_required=True)
@require_admin_or_higher()
def analyze_cluster(cluster):
    try:
        return jsonify(feedback_analyzer.analyze_cluster_feedback(cluster))
    except Exception as e:
        traceback.print_exc()
        return jsonify(error=str(e)), 500


@app.route("/api/analyze-teacher-gaps", methods=["POST"])
@require_jwt(auth_required=True)
@require_admin_or_higher()
def analyze_teacher_gaps():
    try:
        return jsonify(analyzer.analyze_teacher_gap((request.json or {}).get("teacher_id")))
    except Exception as e:
        traceback.print_exc()
        return jsonify(error=str(e)), 500


def _personalized_message(teacher: dict, issue: dict, gap: str, module: dict) -> str:
    fallback = f"We have assigned \"{module['title']}\" to help you with the issue you reported."
    if not settings.GEMINI_API_KEY:
        return fallback
    try:
        prompt = f"""You are an expert teacher trainer in India.
Teacher: {teacher.get('name', 'Teacher')} (cluster: {teacher.get('cluster') or 'unknown'})
Reported issue ({issue.get('category')}): {issue.get('description')}
Competency gap identified: {gap.replace('_', ' ')}
Assigned module: {module['title']}{(' - ' + module['description']) if module.get('description') else ''}

Write a short, warm message (2-3 sentences) to the teacher: acknowledge the issue, say why this
module helps, and give one practical tip they can try in class tomorrow. No headings or lists."""
        return settings.gemini_model(temperature=0.6).generate_content(prompt).text.strip() or fallback
    except Exception as e:
        print(f"[AI] Gemini failed, using fallback message: {e}")
        return fallback


@app.route("/api/issue-to-training", methods=["POST"])
@require_jwt(auth_required=True)
def issue_to_training():
    """
    Answer a teacher's issue from the uploaded modules and assign a training.
    Body: { teacher_id, issue_id }

    1. RAG: retrieve the most relevant chunks; if none pass the relevance
       threshold the answer is the fixed "not enough information" sentence and
       no sources are returned.
    2. The answer, sources, confidence and retrieval signals are stored in
       issue_ai_answers (shown on the admin dashboard).
    3. Training: the module the answer came from; otherwise a module mapped
       from the issue's keywords; otherwise none (the issue stays pending).
    """
    try:
        data = request.json or {}
        teacher_id = data.get("teacher_id")
        issue_id = data.get("issue_id")
        if not teacher_id or not issue_id:
            return jsonify(error="teacher_id and issue_id required"), 400
        if not _caller_may_act_for(teacher_id):
            return jsonify(error="Not allowed"), 403

        teacher = db.get_teacher_by_id(teacher_id)
        issue = db.get_issue_by_id(issue_id)
        if not teacher:
            return jsonify(error="Teacher not found"), 404
        if not issue or issue.get("teacher_id") != teacher_id:
            return jsonify(error="Issue not found"), 404

        question = (issue.get("description") or "").strip()

        # 1-2. Grounded answer from module chunks
        try:
            result = rag.answer_question(question, k=3)
        except Exception as e:
            traceback.print_exc()
            result = {"question": question, "answer": rag.INSUFFICIENT_ANSWER, "status": "error",
                      "confidence": 0.0, "confidence_label": "none", "sources": [],
                      "signals": {"error": str(e)[:300]}, "model": None}
        db.save_issue_ai_answer(issue_id, result)
        rag.log_interaction("issue", question, result, issue_id=issue_id, teacher_id=teacher_id)

        # 3. Training assignment
        module, message, gaps = None, None, []
        if result["status"] == "answered" and result["sources"]:
            cited = result["signals"].get("cited_sources") or [1]
            top = result["sources"][cited[0] - 1]
            module = db.get_base_training_module(top["module_id"])
            message = result["answer"]
        else:
            issue_gaps = feedback_analyzer._match_issue_to_gaps(question.lower())
            gaps = sorted(issue_gaps, key=issue_gaps.get, reverse=True)
            if gaps:
                module = db.get_module_for_competency(gaps[0])
                if module:
                    message = _personalized_message(teacher, issue, gaps[0], module)

        if module:
            db.save_personalized_training(
                teacher_id=teacher_id, module=module, personalized_content=message, issue_id=issue_id,
                metadata={"inferred_gaps": gaps, "source": "rag" if not gaps else "keyword_mapping",
                          "ai_status": result["status"]},
            )
            db.set_issue_status(issue_id, "training_assigned")

        return jsonify(
            success=True,
            answer=result["answer"],
            answer_status=result["status"],
            confidence=result["confidence"],
            confidence_label=result["confidence_label"],
            sources=[{k: s[k] for k in ("n", "document", "page_start", "page_end", "chunk_index", "similarity")}
                     for s in result["sources"]],
            cited_sources=result["signals"].get("cited_sources") or [],
            assigned_module=module["title"] if module else None,
            module_id=module.get("id") if module else None,
            inferred_gaps=gaps,
            personalized_message=message,
        )
    except Exception as e:
        traceback.print_exc()
        return jsonify(error=str(e)), 500


@app.route("/api/modules/<module_id>/index", methods=["POST"])
@require_jwt(auth_required=True)
@require_admin_or_higher()
def index_module_route(module_id):
    """(Re)build chunks + embeddings for one module."""
    try:
        return jsonify(success=True, **rag.index_module(module_id))
    except ValueError as e:
        return jsonify(error=str(e)), 404
    except Exception as e:
        traceback.print_exc()
        return jsonify(error=str(e)), 500


@app.route("/api/modules/<module_id>/ingest", methods=["POST"])
@require_jwt(auth_required=True)
@require_admin_or_higher()
def ingest_module_route(module_id):
    """Queue ingestion: source "pdf" re-reads the stored PDF, "text" re-chunks the text."""
    body = request.get_json(silent=True) or {}
    source = "text" if body.get("source") == "text" else "pdf"
    try:
        job = ingest.start(module_id, source=source, wait=bool(body.get("wait")))
        return jsonify(success=True, job=job), 202
    except ValueError as e:
        return jsonify(error=str(e)), 404
    except Exception as e:
        traceback.print_exc()
        return jsonify(error=str(e)), 500


@app.errorhandler(404)
def not_found(_error):
    return jsonify(error="Route not found"), 404


@app.errorhandler(500)
def internal_error(error):
    print(f"[ERROR] Internal server error: {error}")
    return jsonify(error="Internal server error"), 500


def _startup() -> None:
    """Seed keyword mappings and resume interrupted indexing. Runs once per
    process (gunicorn runs a single worker; see gunicorn.conf.py)."""
    try:
        db.initialize_default_mappings()
    except Exception as e:
        print(f"[AI] Could not seed keyword mappings: {e}")
    threading.Thread(target=rag.index_unindexed_modules, daemon=True).start()


_startup()

if __name__ == "__main__":
    print(f"\n[AI] Personalization service on {settings.HOST}:{settings.PORT}")
    print(f"[AI] Gemini model: {settings.GEMINI_MODEL} ({'configured' if settings.GEMINI_API_KEY else 'NOT configured'})\n")
    app.run(host=settings.HOST, port=settings.PORT, debug=settings.DEBUG)
