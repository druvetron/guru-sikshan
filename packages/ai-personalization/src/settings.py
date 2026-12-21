"""
settings.py: one place that loads env vars and configures Gemini.

Import this module before anything else (app.py does), so every other module
can read os.environ safely. Loads the repo-root .env, then a package-local .env.
"""
import os
import time
from pathlib import Path
from dotenv import load_dotenv

_SRC = Path(__file__).resolve().parent
load_dotenv(_SRC.parent.parent.parent / ".env")   # repo root (local dev)
load_dotenv(_SRC.parent / ".env")                 # packages/ai-personalization/.env
load_dotenv()                                     # cwd / real env (Docker)


def _required(name: str) -> str:
    value = os.getenv(name)
    if not value:
        raise RuntimeError(f"[settings] Missing required environment variable: {name}")
    return value


SUPABASE_URL = _required("SUPABASE_URL")
# host.docker.internal only resolves inside a container; outside Docker use 127.0.0.1
if not Path("/.dockerenv").exists():
    SUPABASE_URL = SUPABASE_URL.replace("://host.docker.internal", "://127.0.0.1")
# SUPABASE_KEY_PYTHON is the old name used by this service; keep it as a fallback.
SUPABASE_SERVICE_ROLE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or _required("SUPABASE_KEY_PYTHON")
os.environ.setdefault("SUPABASE_SERVICE_ROLE_KEY", SUPABASE_SERVICE_ROLE_KEY)

# Same secret as backend-api: dashboard tokens are verified here too.
JWT_SECRET = _required("JWT_SECRET")
if len(JWT_SECRET) < 32 or "change-me" in JWT_SECRET.lower():
    raise RuntimeError("[settings] JWT_SECRET is too weak (use at least 32 random characters: openssl rand -hex 32). "
                       "The service will not start with a weak secret.")

# Browsers that may call this service directly (normally only backend-api does).
CORS_ORIGINS = [o.strip() for o in (os.getenv("CORS_ORIGINS") or
                "http://localhost:5173,http://127.0.0.1:5173").split(",") if o.strip()]

# Daily cap on Gemini calls (answers, chats, agents; embeddings counted apart).
# 0 = no cap. When reached, the assistant says it is busy until tomorrow.
GEMINI_DAILY_LIMIT = int(os.getenv("GEMINI_DAILY_LIMIT") or 0)
GEMINI_DAILY_EMBED_LIMIT = int(os.getenv("GEMINI_DAILY_EMBED_LIMIT") or 0)

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
GEMINI_MODEL = os.getenv("GEMINI_MODEL") or "gemini-3.5-flash-lite"

PORT = int(os.getenv("FLASK_PORT") or os.getenv("PORT") or 5001)
HOST = os.getenv("FLASK_HOST") or os.getenv("HOST") or "0.0.0.0"
DEBUG = os.getenv("FLASK_DEBUG", "false").lower() == "true"

from google import genai  # noqa: E402  (google-genai SDK)
from google.genai import types  # noqa: E402

_client = genai.Client(api_key=GEMINI_API_KEY) if GEMINI_API_KEY else None


class _Chunk:
    def __init__(self, text: str):
        self.text = text


class GeminiModel:
    """Small wrapper so callers can do model.generate_content(prompt[, stream=True]).text"""

    def __init__(self, json_output: bool, temperature: float):
        self._config = types.GenerateContentConfig(
            temperature=temperature,
            response_mime_type="application/json" if json_output else None,
        )

    def generate_content(self, prompt: str, stream: bool = False):
        count_llm_call()
        if stream:
            return (_Chunk(c.text or "") for c in _client.models.generate_content_stream(
                model=GEMINI_MODEL, contents=prompt, config=self._config))
        # Gemini sometimes answers 503 "high demand" or 429; those pass quickly, so retry twice
        for attempt in range(3):
            try:
                resp = _client.models.generate_content(model=GEMINI_MODEL, contents=prompt, config=self._config)
                return _Chunk(resp.text or "")
            except Exception as e:
                if not is_busy_error(e):
                    raise
                if attempt == 2:
                    raise ModelBusy(MODEL_BUSY_MESSAGE) from e
                time.sleep(2 * (attempt + 1))


class LLMNotConfigured(RuntimeError):
    pass


class BudgetExceeded(RuntimeError):
    pass


MODEL_BUSY_MESSAGE = "The AI model is busy right now. Please try again in a minute."


class ModelBusy(RuntimeError):
    """Gemini kept answering 503/429 after the retries."""


def is_busy_error(e: Exception) -> bool:
    return isinstance(e, ModelBusy) or any(
        code in str(e) for code in ("503", "429", "UNAVAILABLE", "RESOURCE_EXHAUSTED"))


def count_llm_call(kind: str = "calls") -> None:
    """Count one Gemini call for today; raise BudgetExceeded past the daily cap."""
    limit = GEMINI_DAILY_EMBED_LIMIT if kind == "embed" else GEMINI_DAILY_LIMIT
    try:
        from supabase_client import db  # late import: supabase_client imports settings
        total = db.client.rpc("bump_llm_usage", {"p_kind": "embed" if kind == "embed" else "calls"}).execute().data
    except Exception:
        return  # counting must never break a request (e.g. table not migrated yet)
    if limit and isinstance(total, int) and total > limit:
        raise BudgetExceeded(f"Daily Gemini limit of {limit} {kind} reached")


def gemini_model(json_output: bool = False, temperature: float = 0.7) -> GeminiModel:
    """Return a configured Gemini model. Raises LLMNotConfigured if no API key is set."""
    if not _client:
        raise LLMNotConfigured("GEMINI_API_KEY is not configured")
    return GeminiModel(json_output=json_output, temperature=temperature)
