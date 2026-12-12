FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 ENVIRONMENT=production
WORKDIR /srv
COPY requirements.txt constraints.txt ./
RUN pip install --no-cache-dir -r requirements.txt && pip check
COPY app ./app
COPY migrations ./migrations
COPY alembic.ini ./
USER 10001:10001
CMD ["uvicorn","app.main:app","--host","0.0.0.0","--workers","1","--ws-max-size","32768","--no-access-log","--no-server-header"]
