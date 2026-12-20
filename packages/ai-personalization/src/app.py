"""
app.py: Guru-Sikshan AI Personalization Service (Flask, port 5001)

No RAGFlow. Gemini is the only LLM; Supabase is the only data store.

Blueprints / routes
  /health
  /api/issue-to-training          issue → competency gap → module → personalized message
  /api/analyze-issues/<teacher>   keyword-based gap analysis of a teacher's issues
  /api/analyze-cluster/<cluster>  common issues in a cluster
  /api/analyze-teacher-gaps       assessment-score gap analysis (ml_engine)
  /api/lesson/*                   lesson planner (lesson_planner_routes.py)
  /api/resources*                 curated external resources (resource_routes.py)
  /api/public/auth/token          partner client_credentials → JWT
  /api/public/chat/*              partner chat (Gemini)
"""
import settings  # noqa: F401  (must be first: loads env)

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

app = Flask(__name__)
CORS(app)

app.register_blueprint(lesson_bp)
app.register_blueprint(resource_bp)
app.register_blueprint(public_auth_bp)
app.register_blueprint(public_chat_bp)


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
    Turn a teacher-reported issue into a personalized training assignment.
    Body: { teacher_id, issue_id }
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

        # 1. Gaps from this issue first, then from the teacher's history
        issue_gaps = feedback_analyzer._match_issue_to_gaps((issue.get("description") or "").lower())
        history = feedback_analyzer.analyze_teacher_feedback(teacher_id)
        inferred_gaps = sorted(issue_gaps, key=issue_gaps.get, reverse=True) or history.get("inferred_gaps") or []
        if not inferred_gaps:
            inferred_gaps = ["classroom_management"]
        gap = inferred_gaps[0]

        # 2. Pick a module for that gap
        module = db.get_module_for_competency(gap) or {
            "id": None, "title": gap.replace("_", " ").title() + " Basics", "description": "",
        }

        # 3. Personalized message
        message = _personalized_message(teacher, issue, gap, module)

        # 4. Save and update the issue
        db.save_personalized_training(
            teacher_id=teacher_id, module=module if module.get("id") else {"title": module["title"]},
            personalized_content=message, issue_id=issue_id,
            metadata={"inferred_gaps": inferred_gaps, "source": "issue_to_training"},
        )
        db.set_issue_status(issue_id, "training_assigned")

        return jsonify(
            success=True,
            assigned_module=module["title"],
            module_id=module.get("id"),
            inferred_gaps=inferred_gaps,
            priority=history.get("priority", "low"),
            personalized_message=message,
        )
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


# Seed default keyword mappings once at startup (no-op if present)
db.initialize_default_mappings()

if __name__ == "__main__":
    print(f"\n[AI] Personalization service on {settings.HOST}:{settings.PORT}")
    print(f"[AI] Gemini model: {settings.GEMINI_MODEL} ({'configured' if settings.GEMINI_API_KEY else 'NOT configured'})\n")
    app.run(host=settings.HOST, port=settings.PORT, debug=settings.DEBUG)
