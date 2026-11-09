FROM nvidia/cuda:12.2.2-cudnn8-runtime-ubuntu22.04@sha256:131e238d724ee145317f10d6c8eba0d301439c6c8764b02473510e7035756e81

ENV DEBIAN_FRONTEND=noninteractive \
    HF_HOME=/home/whisper/.cache/huggingface \
    HF_HUB_OFFLINE=1 \
    PATH=/opt/venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app
COPY requirements.lock /tmp/requirements.lock
RUN rm -f /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources \
    && printf '%s\n' \
      'deb [check-valid-until=no] https://snapshot.ubuntu.com/ubuntu/20260910T000000Z/ jammy main universe' \
      'deb [check-valid-until=no] https://snapshot.ubuntu.com/ubuntu/20260910T000000Z/ jammy-updates main universe' \
      'deb [check-valid-until=no] https://snapshot.ubuntu.com/ubuntu/20260910T000000Z/ jammy-security main universe' \
      > /etc/apt/sources.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
      ca-certificates \
      python3.10=3.10.12-1~22.04.18 \
      python3.10-venv=3.10.12-1~22.04.18 \
    && rm -rf /var/lib/apt/lists/* \
    && python3.10 -m venv /opt/venv \
    && python -m pip install --no-cache-dir --require-hashes --only-binary=:all: -r /tmp/requirements.lock \
    && groupadd --system --gid 10001 whisper \
    && useradd --system --uid 10001 --gid whisper --home-dir /home/whisper --create-home whisper \
    && install -d -o whisper -g whisper "$HF_HOME"

COPY --chown=whisper:whisper app.py /app/app.py
COPY test_lifecycle.py /tmp/test_lifecycle.py
RUN PYTHONPATH=/app python -m unittest discover -s /tmp -p 'test_lifecycle.py' \
    && rm /tmp/test_lifecycle.py
USER whisper
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=10s --start-period=120s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=5).read()"]
CMD ["python", "-m", "uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--timeout-keep-alive", "10"]
