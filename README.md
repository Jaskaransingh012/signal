# Signal Messenger College Demo

A browser chat demo with text, attachments, voice notes, Stories, and WebRTC calls. FastAPI stores chat content and authorizes access. The browser connects over WebSocket for live messages, presence, and call signaling. Turso shares that state across Vercel instances.

## Run locally

```bash
cd backend
python3.12 -m venv .venv
.venv/bin/pip install -r requirements.txt
cp .env.example .env
.venv/bin/python -m app.core.migrate
.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
```

In a separate terminal:

```bash
cd frontend
npm ci
cp .env.example .env.local
npm run dev
```

For demo sign-in, set `OTP_PROVIDER=demo` in the backend and `NEXT_PUBLIC_DEMO_OTP=1` in the frontend. Use a demo phone and the on-screen code. Create a private PIN on first sign-in. Use the same PIN to return to that account.

## Vercel deployment

Use the existing `vercel.json` to route `/api/*` and `/ws` to FastAPI. In Production, configure the existing `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, `SECRET_KEY`, the frontend origin in `ALLOWED_ORIGINS`, and an HTTPS `NEXT_PUBLIC_API_URL`. Use `MEDIA_STORAGE=s3` and private bucket credentials for persistent media. The backend build runs migrations. `/ready` checks database and storage health.

Chat content is server-readable. HTTPS and WSS protect traffic in transit, and browsers apply WebRTC's built-in media encryption to calls. Earlier encrypted chat rows are excluded from the demo history.
