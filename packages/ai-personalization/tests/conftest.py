"""Tests run without a database or Gemini: set harmless settings first."""
import os
import sys

os.environ.setdefault("SUPABASE_URL", "http://127.0.0.1:54321")
os.environ.setdefault("SUPABASE_SERVICE_ROLE_KEY", "test-service-role-key")
os.environ.setdefault("JWT_SECRET", "t3st-0nly-9f8e7d6c5b4a3210fedcba9876543210abcdef")
os.environ["GEMINI_API_KEY"] = ""
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
