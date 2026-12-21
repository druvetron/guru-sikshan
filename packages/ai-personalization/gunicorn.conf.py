# Production server for the AI service (replaces Flask's development server).
# One worker process with threads: background ingestion/embedding threads and
# the per-process answer cache live in that one process.
import os

bind = f"0.0.0.0:{os.getenv('FLASK_PORT', '5001')}"
workers = 1
worker_class = "gthread"
threads = int(os.getenv("AI_THREADS", "16"))
timeout = 180          # long answers and agent runs; streaming keeps the connection busy
graceful_timeout = 30
keepalive = 5
accesslog = "-"
errorlog = "-"
chdir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "src")
wsgi_app = "app:app"
