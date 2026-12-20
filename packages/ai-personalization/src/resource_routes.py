"""
resource_routes.py: curated external teacher-training resources (/api/resources).

Serves the static, geo-tagged list in resource_registry.py (NCERT, DSERT,
UNESCO, ...). Nothing here depends on RAGFlow.
"""
import traceback

from flask import Blueprint, jsonify, request

from jwt_auth import require_jwt
from resource_registry import get_exemplary_resources, get_resources_for_cluster
from supabase_client import db

resource_bp = Blueprint("resources", __name__, url_prefix="/api/resources")


@resource_bp.route("", methods=["GET"])
@require_jwt(auth_required=True)
def resources():
    """GET /api/resources?teacher_id=&cluster=&competency_area="""
    try:
        cluster = request.args.get("cluster", "") or ""
        teacher_id = request.args.get("teacher_id", "") or ""
        if not cluster and teacher_id:
            cluster = (db.get_teacher_by_id(teacher_id) or {}).get("cluster", "") or ""
        items = get_resources_for_cluster(cluster, request.args.get("competency_area"))
        cleaned = [{k: v for k, v in item.items() if k != "_geo_score"} for item in items]
        return jsonify(success=True, resources=cleaned, detected_cluster=cluster or None)
    except Exception as e:
        traceback.print_exc()
        return jsonify(error=str(e)), 500


@resource_bp.route("/exemplary", methods=["GET"])
@require_jwt(auth_required=True)
def exemplary():
    try:
        return jsonify(success=True, resources=get_exemplary_resources())
    except Exception as e:
        traceback.print_exc()
        return jsonify(error=str(e)), 500
