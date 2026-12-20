"""
supabase_client.py: server-side Supabase access for the AI service.

Schema (see /supabase/migrations): teachers.cluster is text, teacher-reported
problems live in `issues`, and personalized_training links back via issue_id.
"""
from typing import Any, Dict, List, Optional

from supabase import Client, create_client

import settings

DEFAULT_MAPPINGS = [
    ("behavior", "classroom_management", 0.85), ("discipline", "classroom_management", 0.85),
    ("classroom management", "classroom_management", 0.95), ("students talking", "classroom_management", 0.80),
    ("noise", "classroom_management", 0.75), ("disruption", "classroom_management", 0.85),
    ("curriculum", "content_knowledge", 0.80), ("content", "content_knowledge", 0.75),
    ("subject matter", "content_knowledge", 0.85), ("syllabus", "content_knowledge", 0.80),
    ("teaching methods", "pedagogy", 0.85), ("pedagogy", "pedagogy", 0.95),
    ("lesson planning", "pedagogy", 0.85), ("active learning", "pedagogy", 0.85),
    ("assessment", "pedagogy", 0.75), ("technology", "technology_usage", 0.85),
    ("computer", "technology_usage", 0.80), ("digital tools", "technology_usage", 0.90),
    ("projector", "technology_usage", 0.75), ("software", "technology_usage", 0.80),
    ("engagement", "student_engagement", 0.85), ("participation", "student_engagement", 0.80),
    ("motivation", "student_engagement", 0.85), ("attention", "student_engagement", 0.75),
    ("focus", "student_engagement", 0.75), ("interest", "student_engagement", 0.80),
]



class SupabaseDB:
    def __init__(self):
        self.client: Client = create_client(settings.SUPABASE_URL, settings.SUPABASE_SERVICE_ROLE_KEY)

    # ── teachers ─────────────────────────────────────────────
    def get_teacher_by_id(self, teacher_id: str) -> Optional[Dict[str, Any]]:
        try:
            r = self.client.table("teachers").select("*").eq("id", teacher_id).execute()
            return r.data[0] if r.data else None
        except Exception as e:
            print(f"[db] Error fetching teacher: {e}")
            return None

    def get_teachers_by_cluster(self, cluster: str) -> List[Dict[str, Any]]:
        try:
            return self.client.table("teachers").select("*").eq("cluster", cluster).execute().data or []
        except Exception as e:
            print(f"[db] Error fetching cluster teachers: {e}")
            return []

    def get_teacher_assessments(self, teacher_id: str) -> Optional[Dict[str, Any]]:
        try:
            r = (self.client.table("teacher_assessments").select("*")
                 .eq("teacher_id", teacher_id).order("created_at", desc=True).limit(1).execute())
            return r.data[0] if r.data else None
        except Exception as e:
            print(f"[db] Error fetching assessments: {e}")
            return None

    def save_gap_analysis(self, teacher_id: str, gap_data: Dict[str, Any]):
        try:
            return self.client.table("competency_gaps").insert({
                "teacher_id": teacher_id,
                "gap_areas": gap_data["gap_areas"],
                "priority_level": gap_data["priority"],
                "recommended_modules": gap_data["recommended_modules"],
                "cluster_assignment": gap_data.get("cluster_label"),
            }).execute().data
        except Exception as e:
            print(f"[db] Error saving gap analysis: {e}")
            return None

    # ── issues ───────────────────────────────────────────────
    def get_issue_by_id(self, issue_id: str) -> Optional[Dict[str, Any]]:
        try:
            r = self.client.table("issues").select("*").eq("id", issue_id).execute()
            return r.data[0] if r.data else None
        except Exception as e:
            print(f"[db] Error fetching issue: {e}")
            return None

    def get_teacher_issues(self, teacher_id: str) -> List[Dict[str, Any]]:
        try:
            return (self.client.table("issues").select("*").eq("teacher_id", teacher_id)
                    .order("created_at", desc=True).execute().data or [])
        except Exception as e:
            print(f"[db] Error fetching teacher issues: {e}")
            return []

    def get_cluster_issues(self, cluster: str) -> List[Dict[str, Any]]:
        try:
            return self.client.table("issues").select("*").eq("cluster", cluster).execute().data or []
        except Exception as e:
            print(f"[db] Error fetching cluster issues: {e}")
            return []

    def set_issue_status(self, issue_id: str, status: str) -> None:
        try:
            self.client.table("issues").update({"status": status}).eq("id", issue_id).execute()
        except Exception as e:
            print(f"[db] Error updating issue status: {e}")

    # ── competency mappings ──────────────────────────────────
    def get_issue_competency_mappings(self) -> List[Dict[str, Any]]:
        try:
            return self.client.table("issue_competency_mapping").select("*").execute().data or []
        except Exception as e:
            print(f"[db] Error loading mappings: {e}")
            return []

    def initialize_default_mappings(self) -> None:
        """Seed issue_competency_mapping if it is empty."""
        try:
            existing = self.client.table("issue_competency_mapping").select("id", count="exact").limit(1).execute()
            if existing.count:
                return
            self.client.table("issue_competency_mapping").insert([
                {"issue_keyword": k, "competency_area": c, "confidence_score": s} for k, c, s in DEFAULT_MAPPINGS
            ]).execute()
            print(f"[db] Seeded {len(DEFAULT_MAPPINGS)} default issue→competency mappings")
        except Exception as e:
            print(f"[db] Could not seed mappings: {e}")

    # ── modules / training ───────────────────────────────────
    def get_base_training_module(self, module_id: str) -> Optional[Dict[str, Any]]:
        try:
            r = self.client.table("training_modules").select("*").eq("id", module_id).execute()
            return r.data[0] if r.data else None
        except Exception as e:
            print(f"[db] Error fetching module: {e}")
            return None

    def get_module_for_competency(self, competency_area: str) -> Optional[Dict[str, Any]]:
        """Prefer a published module for the competency, fall back to any."""
        try:
            for status in ("published", None):
                q = self.client.table("training_modules").select("*").eq("competency_area", competency_area)
                if status:
                    q = q.eq("status", status)
                r = q.order("created_at", desc=True).limit(1).execute()
                if r.data:
                    return r.data[0]
        except Exception as e:
            print(f"[db] Error fetching module for competency: {e}")
        return None

    def save_personalized_training(self, teacher_id: str, module: Optional[Dict[str, Any]],
                                   personalized_content: str, issue_id: Optional[str] = None,
                                   metadata: Optional[Dict[str, Any]] = None):
        try:
            if issue_id:
                # one training per issue: regenerating the answer updates it instead of adding another
                existing = (self.client.table("personalized_training").select("id")
                            .eq("issue_id", issue_id).eq("teacher_id", teacher_id).limit(1).execute().data)
                if existing:
                    return self.client.table("personalized_training").update({
                        "module_id": module.get("id") if module else None,
                        "training_module": module.get("title") if module else None,
                        "personalized_content": personalized_content,
                        "adaptation_metadata": metadata or {},
                    }).eq("id", existing[0]["id"]).execute().data
            return self.client.table("personalized_training").insert({
                "teacher_id": teacher_id,
                "module_id": module.get("id") if module else None,
                "training_module": module.get("title") if module else None,
                "issue_id": issue_id,
                "personalized_content": personalized_content,
                "adaptation_metadata": metadata or {},
                "status": "assigned",
                "completion_percentage": 0,
            }).execute().data
        except Exception as e:
            print(f"[db] Error saving personalized training: {e}")
            return None

    def save_issue_ai_answer(self, issue_id: str, result: Dict[str, Any]) -> None:
        """Store (or replace) the RAG answer for an issue."""
        try:
            self.client.table("issue_ai_answers").upsert({
                "issue_id": issue_id,
                "question": result.get("question") or "",
                "answer": result.get("answer") or "",
                "status": result.get("status") or "error",
                "confidence": result.get("confidence"),
                "sources": result.get("sources") or [],
                "signals": {**(result.get("signals") or {}),
                            "confidence_label": result.get("confidence_label")},
                "model": result.get("model"),
            }, on_conflict="issue_id").execute()
        except Exception as e:
            print(f"[db] Error saving AI answer: {e}")


db = SupabaseDB()
