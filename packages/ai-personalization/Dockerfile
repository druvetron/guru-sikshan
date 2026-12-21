FROM python:3.11-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DEFAULT_TIMEOUT=300 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1

# Tesseract OCR (English + Hindi) reads scanned pages and pages whose text
# layer is broken (legacy Hindi fonts).
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    gcc \
    curl \
    tesseract-ocr \
    tesseract-ocr-eng \
    tesseract-ocr-hin \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .

RUN python -m pip install --upgrade pip setuptools wheel && \
    pip install --timeout 300 --retries 10 -r requirements.txt

COPY gunicorn.conf.py ./
COPY src/ ./src/

RUN useradd --system --uid 10001 --create-home --home-dir /home/app app && chown -R app /app
USER app

CMD ["gunicorn", "-c", "/app/gunicorn.conf.py"]
