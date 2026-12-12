FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 APP_ENV=production \
    DATABASE_URL=sqlite:////app/data/signal.db UPLOAD_DIR=/app/uploads
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt && pip check
COPY app ./app
COPY migrations ./migrations
COPY alembic.ini ./
RUN install -d -m 0700 -o 10001 -g 10001 /app/data /app/uploads
USER 10001:10001
EXPOSE 8000
CMD ["sh", "-c", "alembic upgrade head && exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 1 --no-proxy-headers --ws-max-size 147456 --no-access-log --no-server-header"]
