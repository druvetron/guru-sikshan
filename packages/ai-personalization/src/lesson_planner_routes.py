"""
lesson_planner_routes.py: Flask Blueprint: /api/lesson/*

Lesson Planner for Guru-Sikshan (Gemini only, no RAGFlow).

Context for Gemini comes from the text of matching training modules stored in
Supabase (training_modules.full_content, filled from uploaded PDFs by
backend-api), found with a plain-text search.

Routes:
  POST /api/lesson/generate                     lesson plan + worksheet (admin+)
  POST /api/lesson/context                      preview the module text that would be used
  POST /api/lesson/plans/<plan_id>/assignment   regenerate the worksheet for a saved plan (admin+)
"""
import json
import time
import traceback
from typing import Any, Dict, List, Optional

from flask import Blueprint, jsonify, request

import settings
import rag
from jwt_auth import require_admin_or_higher, require_jwt
from supabase_client import db

lesson_bp = Blueprint("lesson", __name__, url_prefix="/api/lesson")


# ─────────────────────────────────────────────────────────────────────────────
# Internal helpers
# ─────────────────────────────────────────────────────────────────────────────

def _clean_gemini_json(text: str) -> Dict[str, Any]:
    """Strip markdown fences and parse JSON from Gemini output."""
    raw = (text or "").strip()
    if raw.startswith("```"):
        parts = raw.split("```")
        if len(parts) >= 2:
            raw = parts[1]
            if raw.startswith("json"):
                raw = raw[4:].strip()
    return json.loads(raw)

def _module_context(class_name: str, subject: str, topic: str, board: str, limit: int = 3):
    """
    Return (context_text, chunks_used) from the stored module chunks (RAG).
    Only chunks that pass the relevance threshold are used; an unrelated topic
    gets no context and the plan is written from general knowledge.
    """
    query = " ".join(x for x in (topic, subject, class_name) if x)
    r = rag.retrieve(query, k=limit)
    if not r["sufficient"]:
        return "", []
    pieces, used = [], []
    for src in r["sources"]:
        pages = f" (p. {src['page_start']})" if src.get("page_start") else ""
        pieces.append(f"[{src['document']}{pages}]\n{src['content']}")
        used.append({"id": src["module_id"], "title": src["document"], "chunk_id": src["chunk_id"],
                     "chunk_index": src["chunk_index"], "page_start": src.get("page_start"),
                     "similarity": src.get("similarity")})
    return "\n\nReference material from uploaded training modules:\n" + "\n---\n".join(pieces), used


def _build_lesson_prompt(
    class_name: str,
    subject: str,
    topic: str,
    duration_minutes: int,
    chunk_context: str,
    language: str = "English",
    board: str = "CBSE",
    learning_objectives: Optional[List[str]] = None,
) -> str:
    objectives_hint = ""
    if learning_objectives:
        objectives_hint = (
            "\nUse these teacher-provided learning objectives as a starting guide:\n"
            + "\n".join(f"- {o}" for o in learning_objectives)
        )

    return f"""You are an expert curriculum designer for Indian school teachers ({board} board).
Create a detailed, practical lesson plan.

Class: {class_name}
Subject: {subject}
Topic: {topic}
Duration: {duration_minutes} minutes
Language of instruction: {language}
{objectives_hint}
{chunk_context}

Return ONLY valid JSON (no markdown fences) with this exact structure:
{{
  "lesson": {{
    "title": "...",
    "class_name": "{class_name}",
    "subject": "{subject}",
    "topic": "{topic}",
    "board": "{board}",
    "language": "{language}",
    "duration_minutes": {duration_minutes},
    "learning_objectives": ["...", "..."],
    "materials_needed": ["...", "..."],
    "sections": [
      {{"name": "Introduction",  "duration_minutes": 5,  "content": "...", "activities": ["..."]}},
      {{"name": "Main Content",  "duration_minutes": 25, "content": "...", "activities": ["..."]}},
      {{"name": "Practice",      "duration_minutes": 10, "content": "...", "activities": ["..."]}},
      {{"name": "Summary",       "duration_minutes": 5,  "content": "...", "activities": ["..."]}}
    ],
    "differentiation": {{
      "struggling": "...",
      "advanced": "..."
    }},
    "zero_resource_tips": ["...", "..."],
    "homework": "..."
  }},
  "assignment": {{
    "title": "...",
    "type": "worksheet",
    "estimated_minutes": 20,
    "questions": [
      {{"type": "mcq",          "question": "...", "options": ["A", "B", "C", "D"], "answer": "A"}},
      {{"type": "short_answer", "question": "..."}},
      {{"type": "activity",     "question": "..."}}
    ]
  }},
  "context_used": {"true" if chunk_context else "false"}
}}"""


# ─────────────────────────────────────────────────────────────────────────────
# Routes
# ─────────────────────────────────────────────────────────────────────────────

@lesson_bp.route("/generate", methods=["POST"])
@require_jwt(auth_required=True)
@require_admin_or_higher()
def generate_lesson():
    """
    Generate a lesson plan + worksheet for a class/subject/topic.
    Body:
      class_name, subject, topic        str   required
      teacher_id                        str   optional (needed to save)
      duration_minutes                  int   default 45
      language                          str   default "English"
      board                             str   default "CBSE"
      learning_objectives               list  optional
      use_module_context                bool  default True
      save                              bool  default False
    """
    try:
        data = request.json or {}
        class_name = (data.get("class_name") or "").strip()
        subject = (data.get("subject") or "").strip()
        topic = (data.get("topic") or "").strip()
        if not all([class_name, subject, topic]):
            return jsonify(error="class_name, subject, and topic are required"), 400

        teacher_id = data.get("teacher_id") or ""
        duration_minutes = int(data.get("duration_minutes", 45))
        language = (data.get("language") or "English").strip()
        board = (data.get("board") or "CBSE").strip()
        learning_objectives: List[str] = data.get("learning_objectives") or []
        auto_save = bool(data.get("save", False))

        chunk_context, modules_used = "", []
        if data.get("use_module_context", True):
            chunk_context, modules_used = _module_context(class_name, subject, topic, board)

        prompt = _build_lesson_prompt(
            class_name=class_name, subject=subject, topic=topic,
            duration_minutes=duration_minutes, chunk_context=chunk_context,
            language=language, board=board, learning_objectives=learning_objectives,
        )
        response = settings.gemini_model(json_output=True).generate_content(prompt)
        result = _clean_gemini_json(response.text)
        lesson = result.get("lesson")
        assignment = result.get("assignment")

        saved_id = None
        if auto_save and teacher_id and lesson:
            try:
                ins = db.client.table("lesson_plans").insert({
                    "teacher_id": teacher_id,
                    "class_name": class_name,
                    "subject": subject,
                    "topic": topic,
                    "board": board,
                    "language": language,
                    "duration_minutes": duration_minutes,
                    "lesson_json": json.dumps(lesson),
                    "assignment_json": json.dumps(assignment) if assignment else None,
                    "context_chunks_used": len(modules_used),
                    "status": "generated",
                }).execute()
                if ins.data:
                    saved_id = (ins.data[0] if isinstance(ins.data, list) else ins.data).get("id")
            except Exception as save_err:
                print(f"[WARN] Auto-save to lesson_plans failed: {save_err}")

        return jsonify(
            success=True,
            lesson=lesson,
            assignment=assignment,
            context_modules=modules_used,
            context_chunks_used=len(modules_used),
            saved_id=saved_id,
        )
    except (settings.LLMNotConfigured, settings.ModelBusy, settings.BudgetExceeded) as e:
        return jsonify(error=str(e) or "The AI model is not available right now."), 503
    except json.JSONDecodeError as e:
        traceback.print_exc()
        return jsonify(error=f"Gemini JSON parse error: {e}"), 500
    except Exception as e:
        traceback.print_exc()
        return jsonify(error=str(e)), 500


@lesson_bp.route("/context", methods=["POST"])
@require_jwt(auth_required=True)
def get_topic_context():
    """
    Preview the module text the planner would send to Gemini (no LLM call).
    Body: class_name?, subject?, topic (or question), board?, limit?
    """
    try:
        data = request.json or {}
        topic = (data.get("topic") or data.get("question") or "").strip()
        if not topic:
            return jsonify(error="topic required"), 400
        context, modules_used = _module_context(
            class_name=(data.get("class_name") or "").strip(),
            subject=(data.get("subject") or "").strip(),
            topic=topic,
            board=(data.get("board") or "CBSE").strip(),
            limit=int(data.get("limit", 3)),
        )
        return jsonify(success=True, context=context, modules=modules_used, count=len(modules_used))
    except Exception as e:
        traceback.print_exc()
        return jsonify(error=str(e)), 500


@lesson_bp.route("/plans/<plan_id>/assignment", methods=["POST"])
@require_jwt(auth_required=True)
@require_admin_or_higher()
def regenerate_assignment(plan_id: str):
    """
    Regenerate the worksheet for a saved plan and persist it.
    Body (optional): num_mcq=3, num_short_answer=2, num_activity=1
    """
    try:
        result = (db.client.table("lesson_plans")
                  .select("class_name, subject, topic, board, language, lesson_json")
                  .eq("id", plan_id).execute())
        if not result.data:
            return jsonify(error="Plan not found"), 404
        plan = result.data[0]

        data = request.json or {}
        num_mcq = int(data.get("num_mcq", 3))
        num_short_answer = int(data.get("num_short_answer", 2))
        num_activity = int(data.get("num_activity", 1))

        prompt = f"""Create a student assignment for this lesson.

Class: {plan['class_name']}
Subject: {plan['subject']}
Topic: {plan['topic']}
Board: {plan.get('board') or 'CBSE'}
Language: {plan.get('language') or 'English'}

Return ONLY valid JSON:
{{
  "title": "...",
  "type": "worksheet",
  "estimated_minutes": 20,
  "questions": [
    {{"type": "mcq",          "question": "...", "options": ["A","B","C","D"], "answer": "A"}},
    {{"type": "short_answer", "question": "..."}},
    {{"type": "activity",     "question": "..."}}
  ]
}}
Generate {num_mcq} MCQs, {num_short_answer} short-answer, {num_activity} activity questions."""

        response = settings.gemini_model(json_output=True).generate_content(prompt)
        assignment = _clean_gemini_json(response.text)

        db.client.table("lesson_plans").update({
            "assignment_json": json.dumps(assignment),
            "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }).eq("id", plan_id).execute()

        return jsonify(success=True, assignment=assignment, plan_id=plan_id)
    except (settings.LLMNotConfigured, settings.ModelBusy, settings.BudgetExceeded) as e:
        return jsonify(error=str(e) or "The AI model is not available right now."), 503
    except json.JSONDecodeError as e:
        traceback.print_exc()
        return jsonify(error=f"Gemini JSON parse error: {e}"), 500
    except Exception as e:
        traceback.print_exc()
        return jsonify(error=str(e)), 500
