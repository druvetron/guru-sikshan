"""
evaluation.py: golden-question evaluation (admin, Phase 5).

POST /api/eval/run {with_answers?: bool, started_by?: uuid}
  Runs every active golden question through retrieval (and, with_answers,
  through answer synthesis) in the background and stores the results in
  eval_runs. Metrics:

  in-scope questions (expected book + pages)
    hit_at_1, hit_at_3  a returned chunk is from the expected book and its
                        pages overlap the expected pages (PDF or book pages)
    mrr                 mean reciprocal rank of the first such chunk
    answered_rate       with_answers: share that got an answer, not "not enough information"
    groundedness        with_answers: share of answers a Gemini judge found fully
                        supported by the shown chunks
  out-of-scope questions
    out_of_scope_accuracy  share correctly declined (no relevant chunks /
                           not-enough-information answer)
  latency_p50_ms, latency_p95_ms
"""
import json
import statistics
import threading
import time
import traceback
from datetime import datetime, timezone
from typing import Any, Dict, List

from flask import Blueprint, g, jsonify, request

import rag
import settings
from jwt_auth import require_admin_or_higher, require_jwt
from supabase_client import db

eval_bp = Blueprint("evaluation", __name__)


def _overlaps(chunk: Dict[str, Any], q: Dict[str, Any]) -> bool:
    if q.get("expected_module_id") and chunk.get("module_id") != q["expected_module_id"]:
        return False
    lo, hi = q.get("expected_page_start"), q.get("expected_page_end") or q.get("expected_page_start")
    if not lo:
        return True  # book only
    for a, b in ((chunk.get("page_start"), chunk.get("page_end")),
                 (chunk.get("book_page_start"), chunk.get("book_page_end"))):
        if a and (b or a) >= lo and a <= hi:
            return True
    return False


def _judge(question: str, answer: str, sources: List[Dict[str, Any]]) -> bool:
    prompt = f"""You check whether an answer is grounded in the given passages.
Answer "true" only if every factual claim in the answer is supported by the passages.
Return JSON only: {{"grounded": true}} or {{"grounded": false, "unsupported": "..."}}

Passages:
{rag._context_block(sources)}

Question: {question}
Answer: {answer}"""
    try:
        raw = settings.gemini_model(json_output=True, temperature=0).generate_content(prompt).text
        return bool(json.loads(raw).get("grounded"))
    except Exception:
        return False


def _pct(values: List[float], p: float) -> int:
    if not values:
        return 0
    values = sorted(values)
    return int(values[min(len(values) - 1, int(round(p * (len(values) - 1))))])


def run(run_id: str, with_answers: bool) -> None:
    client = db.client
    try:
        questions = client.table("golden_questions").select("*").eq("active", True).execute().data or []
        results, latencies = [], []
        for q in questions:
            t0 = time.time()
            if with_answers:
                out = rag.answer_question(q["question"], k=3)
                chunks = out["candidate_sources"]
                declined = out["status"] != "answered"
            else:
                r = rag.retrieve(q["question"], k=3)
                chunks, out = r["sources"], None
                declined = not r["sufficient"]
            ms = int((time.time() - t0) * 1000)
            latencies.append(ms)
            rank = next((i for i, c in enumerate(chunks, start=1) if _overlaps(c, q)), None)
            row = {
                "question_id": q["id"], "question": q["question"], "kind": q["kind"],
                "rank": rank, "declined": declined, "latency_ms": ms,
                "top_chunks": [{"document": c["document"], "page_start": c.get("page_start"),
                                "book_page_start": c.get("book_page_start"), "heading": c.get("heading"),
                                "relevance": c.get("relevance")} for c in chunks],
            }
            if q["kind"] == "in_scope" and with_answers and out and out["status"] == "answered":
                row["answer"] = out["answer"]
                row["grounded"] = _judge(q["question"], out["answer"], out["sources"])
            elif out:
                row["answer"] = out["answer"]
            results.append(row)

        ins = [r for r in results if r["kind"] == "in_scope"]
        outs = [r for r in results if r["kind"] == "out_of_scope"]
        answered = [r for r in ins if "grounded" in r]
        metrics = {
            "questions": len(results), "in_scope": len(ins), "out_of_scope": len(outs),
            "hit_at_1": round(sum(1 for r in ins if r["rank"] == 1) / len(ins), 3) if ins else None,
            "hit_at_3": round(sum(1 for r in ins if r["rank"] and r["rank"] <= 3) / len(ins), 3) if ins else None,
            "mrr": round(sum(1 / r["rank"] for r in ins if r["rank"]) / len(ins), 3) if ins else None,
            "out_of_scope_accuracy": round(sum(1 for r in outs if r["declined"]) / len(outs), 3) if outs else None,
            "answered_rate": round(sum(1 for r in ins if not r["declined"]) / len(ins), 3) if ins and with_answers else None,
            "groundedness": round(sum(1 for r in answered if r["grounded"]) / len(answered), 3) if answered else None,
            "latency_p50_ms": int(statistics.median(latencies)) if latencies else 0,
            "latency_p95_ms": _pct(latencies, 0.95),
        }
        client.table("eval_runs").update({
            "status": "done", "metrics": metrics, "results": results,
            "finished_at": datetime.now(timezone.utc).isoformat(),
        }).eq("id", run_id).execute()
        print(f"[eval] run {run_id}: {metrics}")
    except Exception as e:
        traceback.print_exc()
        client.table("eval_runs").update({
            "status": "failed", "error": str(e)[:500], "finished_at": datetime.now(timezone.utc).isoformat(),
        }).eq("id", run_id).execute()


@eval_bp.route("/api/eval/run", methods=["POST"])
@require_jwt(auth_required=True)
@require_admin_or_higher()
def start_run():
    body = request.get_json(silent=True) or {}
    with_answers = bool(body.get("with_answers"))
    user = getattr(g, "user", None) or {}
    row = db.client.table("eval_runs").insert({
        "status": "running", "with_answers": with_answers, "started_by": user.get("user_id"),
    }).execute().data[0]
    if body.get("wait"):
        run(row["id"], with_answers)
        row = db.client.table("eval_runs").select("*").eq("id", row["id"]).execute().data[0]
        return jsonify(success=True, run=row)
    threading.Thread(target=run, args=(row["id"], with_answers), daemon=True).start()
    return jsonify(success=True, run=row), 202
