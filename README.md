# Signal Clone

A desktop-style messenger built with Next.js, React, Zustand, FastAPI, SQLAlchemy and Alembic. It supports direct and group chats, contacts, typing indicators, presence and receipts.

**Demo mode is on by default.** The public code `123456` is for evaluation only. Anyone who knows an unlocked demo identifier can access that account. Use a separate database for real users. This application stores server-readable messages and does not implement Signal Protocol or end-to-end encryption. New group members can read earlier messages.

## Run locally

Use Python 3.12, SQLite 3.35 or later and Node.js 24 or later. In one terminal run

```sh
cd backend
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
alembic upgrade head
uvicorn app.main:app --host 127.0.0.1 --port 8000 --ws-max-size 65536 --reload
```

In another terminal run

```sh
cd frontend
npm ci
npm run dev
```

1. Open [localhost](http://localhost:3000) in two separate browser profiles. Tabs in one profile share a device session.
2. Expand **Quick Demo Accounts**. Select Alice Chen in one profile and Bob Rivera in the other. Enter or paste **123456** in each, then select **Verify code**. Their direct chat is already available.
3. For a fresh account, enter an unused username or phone number. Verify the code and choose a display name, color and optional PIN. Add contacts by phone number or username. Password accounts can still use **Use a password instead**.
4. Use **Settings → Privacy** to set, change or remove the PIN. A PIN on a shared demo account affects other evaluators. Prefer a new account for PIN tests. **Settings → Active Sessions** shows devices and supports individual or global sign-out.

The backend reads [backend/.env](backend/.env.example) with shell variables taking precedence. The development web client defaults to http://localhost:8000. For a different API set NEXT_PUBLIC_API_URL in frontend/.env.local before starting Next.js.

### Database upgrades and fresh local databases

Run `alembic upgrade head` from backend before starting the API. Migration `0cd5e0fd0793` preserves existing users, password hashes, chats and messages, adds auth fields and tables, and retires login_sessions. Old cookies stop working. Sign in again using the original password. Fixed codes cannot sign into password accounts. The seed runs in demo mode only and creates the five evaluation accounts and 26 sample messages in a single transaction. It skips an already seeded database and chooses a different demo username if a password user owns the name.

For an unversioned legacy signal.db, keep a backup and use a fresh database. An unverified legacy identity cannot safely be assigned to a new account by name. To start a clean evaluation without deleting existing files, run the following in backend with the virtual environment active.

```sh
export DATABASE_URL="sqlite:///./evaluation-$(date +%s).db"
export DEMO_MODE=true
alembic upgrade head
uvicorn app.main:app --port 8000 --ws-max-size 65536
```

## Authentication & Security Architecture

All HTTP paths in this section are relative to `/api/auth`. The browser sends JSON and Bearer authorization without cookies. An explicit CORS allowlist permits the Authorization and Content-Type headers and exposes Retry-After. The API checks supplied write origins and requires an allowed browser origin for WebSockets.

### Account verification

- `GET /demo-users` lists only seeded profiles in demo mode. In real mode the list is empty.
- `POST /request-otp` accepts `identifier`. After trimming and lowercasing, usernames allow 3–30 ASCII letters, digits or underscores. Phone numbers start with + and have 8–15 digits with no leading zero. A new challenge replaces the previous one. Each row stores an HMAC-SHA256 proof bound to the mode and random challenge ID. Codes expire after five minutes. The UI offers resend after 30 seconds.
- Demo responses include `mock_otp`. With DEMO_MODE=false, the backend generates six digits with secrets.randbelow, including leading zeroes. It calls the configured delivery service over HTTPS with a Bearer credential and a JSON body containing `identifier` and `code`. The provider must deliver to the verified owner of the identifier, including a trusted username-to-destination mapping for username logins. An absent or failing provider invalidates the challenge and returns 503. No SMS provider is bundled.
- `POST /verify-otp` accepts `identifier` and `code`. Verification uses constant-time comparison under a database write lock. A successful challenge is consumed once. Five incorrect attempts lock it. Expired and consumed codes return 400. A locked challenge returns 429. New users may submit display_name, avatar_color and an optional pin with verification, or redeem a short-lived profile_token at `POST /complete-profile`.
- `POST /register` and `POST /login` retain password accounts. Passwords and 4–6 digit PINs use salted Argon2id through argon2-cffi. For accounts with Registration Lock, valid primary credentials issue a five-minute PIN-only JWT. `POST /verify-pin` takes pin_challenge_token and pin. Its stored proof is single-use with a five-attempt cap. Neither PIN nor profile tokens authorize API calls. A PIN has limited entropy and serves as an additional online check. There is no PIN recovery.
- Authenticated `POST /pin` accepts pin and, for changes, current_pin. `DELETE /pin` requires current_pin. Hashes are excluded from user responses. `GET /me` and `PATCH /me` return the user's profile and pin_enabled flag.

### Access, rotation and devices

Successful sign-in returns access_token, refresh_token, token_type, expires_in and user. The API accepts only HS256 access JWTs signed with SECRET_KEY. Each carries sub, iat, exp, jti, type, tv, sid and demo. The 15-minute expiration bounds access-token lifetime. Every protected request checks the account, token version, deployment mode and active device family. Revoking a family also invalidates its outstanding access tokens.

`POST /refresh` receives refresh_token in the JSON body. Each opaque token uses 48 random bytes. The database stores its SHA-256 digest, device metadata and seven-day expiry. Under an account lock, the server revokes the old row, records its successor, and returns a fresh pair in the same family with a new seven-day expiry. Replaying a revoked token revokes the whole family and disconnects its sockets. Other devices remain signed in. Keep the history of rotated tokens while their family is active. A lost refresh response can require a new sign-in.

`GET /sessions` lists active rows and flags the current device. `DELETE /sessions/{session_id}` checks ownership and revokes that family. `POST /logout` revokes the caller's family. `POST /logout-all` revokes all families, increments token_version and disconnects every socket for that account. The user goes offline when the last connection leaves.

### Browser and WebSocket behavior

The Zustand store keeps the access JWT in memory. Only the rotating refresh credential and a random client session identifier persist in origin-local localStorage. Boot waits for silent rotation before rendering protected UI. Concurrent 401s share one promise. A late 401 uses the already refreshed token. Web Locks serialize rotations across tabs in supporting browsers. Each protected request retries once. Failed refresh clears auth and chat state and returns to /login.

**Browser storage tradeoff** — This works across vercel.app and onrender.com without third-party cookies. Same-origin JavaScript can read the refresh token. Production pages use a per-request script nonce and restrict connections to the configured API and socket origins. Keep dependencies patched, review any third-party scripts and avoid untrusted HTML. Browsers without Web Locks can still race across tabs.

`POST /ws-ticket` returns a random ticket tied to the account and device family. The client requests a new ticket for each connection and reconnect. The only allowed socket URL is `/ws?ticket=…`. The server atomically consumes its digest within 30 seconds before accepting the socket. Invalid, expired or repeated tickets are denied with code 1008 at the ASGI layer. Browsers may report a failed HTTP upgrade instead of that code. The server rechecks session state on events and idle intervals. Uvicorn logs redact socket query strings. Configure external proxies and monitoring to redact them too.

### Abuse limits and response protection

| Sliding window of 60 seconds | Limit | Key |
| --- | ---: | --- |
| Request OTP | 5 | IP and normalized identifier |
| Verify OTP | 10 | IP and normalized identifier |
| Verify PIN | 10 | IP and account ID |
| PIN management | 10 | IP and account ID |
| Refresh | 20 | IP |
| Password registration and login combined | 12 | IP |
| API requests | 300 | IP |
| Socket connections | 60 | IP |
| Socket events | 240 | Account |

HTTP limits return 429 and Retry-After. The limiter is thread-safe, bounded and process-local. The server allows eight sockets per account. Responses use no-store, nosniff, DENY framing and strict-origin-when-cross-origin. Validation and database errors avoid echoing secrets and SQL. Apply request-size limits at the edge and trust forwarded client IPs only from the known reverse proxy.

## Vercel and Render

Use separate databases and secrets for evaluation and live deployments. Set these variables in the hosting dashboards. Do not commit real values.

| Service | Variable | Value |
| --- | --- | --- |
| Render | ENVIRONMENT | production |
| Render | SECRET_KEY | A stable random secret generated with `openssl rand -hex 48`. Required in production and real OTP mode. Local demo mode generates an ephemeral key if omitted. |
| Render | DEMO_MODE | true for evaluation, false for live use. Defaults to true. |
| Render | ALLOWED_ORIGINS | Exact HTTPS web origins separated by commas, e.g. `https://your-app.vercel.app`. No wildcard, path or trailing slash. Add trusted previews individually. |
| Render | DATABASE_URL | Persistent PostgreSQL connection using `postgresql+psycopg://`. Replace a provider's postgres:// or postgresql:// prefix with postgresql+psycopg://. Configure verified TLS. |
| Render | OTP_DELIVERY_URL and OTP_DELIVERY_TOKEN | HTTPS delivery endpoint and its private Bearer credential for real OTPs. |
| Vercel | NEXT_PUBLIC_API_URL | Public backend origin, e.g. `https://your-api.onrender.com`. Set before building and redeploy after changes. |

Use backend as the Render web service root and Python 3.12. Build with `pip install -r requirements.txt`. Run `alembic upgrade head` as a pre-deploy command or chain it before the start command. Set the readiness path to /ready.

```sh
uvicorn app.main:app --host 0.0.0.0 --port "$PORT" --workers 1 --ws-max-size 65536 --no-access-log
```

Use frontend as the Vercel root and the Next.js preset. Build with `npm run build`. Leave server secrets on Render. After deployment, test two distinct browser profiles over HTTPS and WSS, including reload, sign-out and device revocation. Confirm client IP attribution through the hosting proxy. For same-origin deployments omit NEXT_PUBLIC_API_URL and forward /api/* and /ws to FastAPI.

## Code map

| Directory | Responsibility |
| --- | --- |
| backend/app/core | Settings, database, signing, password hashing, demo seeding and limits |
| backend/app/models and schemas | Relational constraints and request validation |
| backend/app/routers | Auth, contacts, conversations, messages and WebSocket endpoints |
| backend/app/services | Challenges, sessions, sockets, presence, receipts and chat authorization |
| backend/migrations | Versioned Alembic schema |
| frontend/src/lib and hooks | API transport, refresh coordination and ticket handshakes |
| frontend/src/store and components | Auth state, onboarding, settings and chat UI |
| backend/tests, backend/checks and frontend/e2e | API, PostgreSQL and browser regression checks |

## Messaging behavior

- The server checks membership on history, reads, typing and sends. Group changes require an admin. Groups support up to 51 participants including the creator.
- Reusing client_temp_id in the same conversation as the same sender returns the stored message. Check unconfirmed messages before resending.
- History loads 200 messages per page. Search covers loaded messages. Opening a conversation marks pending receipts read. Delivered indicates an online connection without device acknowledgment.

## Verification

In backend with the virtual environment active run

```sh
python -m pip check
ruff check app migrations tests checks
ruff format --check app migrations tests checks
alembic check
pytest -q
```

In frontend run

```sh
npm audit
npx tsc --noEmit
npm run build
npx playwright install chromium
npm test
```

For installed Chrome use `CHROME_CHANNEL=chrome npm test`. Add `E2E_PRODUCTION=1` to exercise the optimized Next.js build. Browser tests use separate loopback origins on ports 3137 and 8137 and a temporary SQLite database. [CI](.github/workflows/checks.yml) also checks migrations and production-mode auth on disposable PostgreSQL with a mocked delivery service. The smoke test creates accounts and messages. Run it only on an empty test database.

## Optional single-host deployment

[Compose](compose.yaml) runs migrations, one API worker, Next.js and a [Caddy HTTPS proxy](Caddyfile). Supply an external PostgreSQL database. Only Caddy publishes ports. Point DNS at the host and open ports 80 and 443. Check that 172.30.42.0/24 does not overlap the host network. Only the proxy IP is trusted for forwarded addresses.

Set CHAT_HOST to the bare DNS name and provide DATABASE_URL, SECRET_KEY, DEMO_MODE and delivery settings as described above. Use a narrowly scoped database role, encrypted storage and verified TLS. Make the CA file available to both backend containers if required. In staging run

```sh
docker compose config --quiet
docker compose up --build -d
docker compose ps -a
```

Check the migration exit status, API readiness, certificates, cross-browser chat and socket behavior. Snapshot the database and record image digests before upgrades. Restore compatible images and schema together if rollback is necessary. Downgrading the initial migration drops tables.

### Release considerations

- Keep one API process and one replica. Rate limits, presence, socket routing and disconnect notifications are process-local. Load-test database latency, reconnect bursts and large groups before sizing the service. Some async routes perform synchronous database work.
- Confirm real delivery, identity verification, account recovery, abuse reporting and data retention before opening registration to the public. Do not use the shared evaluator environment for private data.
- Monitor failed sign-ins, HTTP 429/5xx responses, socket disconnects, storage growth and backup freshness. Exclude authorization headers, tokens, PINs, codes and message bodies from logs. Test restoration on an isolated instance.
- Obtain independent security and privacy review before handling sensitive messages. End-to-end confidentiality requires changes to the messaging and key architecture.

## Contacts and group administration

Use **Add contact** to search by display name, phone number, or username. Submit an exact phone number or username to save the contact immediately, with an optional nickname. Phone lookup accepts formatting such as `+1 (555) 010-2`, digits-only forms, and the demo's local form `555-0102`. The lookup ignores username case and one leading `@`. Directory results mark saved contacts and include phone numbers for saved contacts and matching phone lookups.

| Endpoint | Behavior |
| --- | --- |
| `GET /api/users/search?q=...` | Authenticated directory search with `is_contact` on each result. |
| `POST /api/contacts` | Accepts `identifier`, `phone_number`, `username`, or `user_id`, plus optional `nickname`. Returns `409` for a duplicate, `400` for self, and `404` for an unknown account. |
| `POST /api/conversations/{id}/members` | Admin-only. Accepts `user_ids`, `identifiers`, or either singular field. Set `save_to_contacts` to also save resolved users to the admin's contacts. Batch responses include `added_members`, `skipped_already_in_group`, and `not_found_identifiers` alongside the conversation. |
| `PATCH /api/conversations/{id}/members/{user_id}/role` | Admin-only. Accepts `{"role":"admin"}` or `{"role":"member"}`. Repeating the current role leaves the timeline unchanged. |
| `DELETE /api/conversations/{id}/members/{user_id}` | Admin-only. Removes an existing member. |

In **Chat info**, admins can add several saved contacts together, look up someone by phone or username, and manage roles from each member's action menu. The server locks the group before checking permissions and blocks demotion or removal of the last admin. Group mutations record a system message and push the updated roster to members, including new additions. Removed members receive a dedicated event so their clients close the group immediately.

## Attachments & Voice Notes

The composer supports image and document uploads, image paste, drag and drop, and voice recording. A selected file appears above the composer with an optional caption. The mic button appears when the composer is empty. Voice notes record with the browser microphone, display live audio levels, and stop at five minutes. Playback supports seeking, one active player, and 1×, 1.5×, and 2× speeds. Images open in a keyboard dismissible viewer. The sidebar summarizes photos, files, and voice notes.

The `message_attachments` table stores one attachment per media message with a generated storage key, safe display name, verified MIME, size, duration, and optional 36 bar waveform. `Message` retains text messages and empty captions. API message objects include attachment metadata and `/api/attachments/{id}` URLs. The browser fetches file bytes with its Bearer token and creates a local blob URL. It never puts an access token in an attachment URL. Logging out revokes cached blob URLs. The media endpoint broadcasts JSON metadata through WebSockets. It never sends file bytes over the socket.

`POST /api/conversations/{conversation_id}/messages/media` accepts multipart `file`, `attachment_type`, optional `content`, `duration_ms`, `waveform`, and `client_temp_id`. A repeated client ID returns the stored message. `GET /api/attachments/{id}` checks the current user's conversation membership before streaming the file. Documents always download. Verified images and audio can render inline. Download links use authenticated blob downloads.

Upload validation reads in 64 KB chunks, checks magic bytes, rejects SVG, HTML and script extensions, sanitizes filenames, and creates a random storage key within `UPLOAD_DIR`. Images and documents have a 10 MB limit. Voice notes have a 5 MB and five minute limit. The HTTP body limit allows 11 MB for multipart overhead. Waveforms require 10–64 finite values and are clamped to 0.05–1.0. If the database transaction fails, the new file is removed. Files are never exposed through a public static route. Browser access is further limited by `nosniff`, a restrictive CSP and download dispositions for documents.

`UPLOAD_DIR` defaults to `backend/uploads` and is created at startup. Set it to an absolute directory with durable storage for Render. The default Render filesystem may lose files on deploy or restart, leaving message metadata with an unavailable attachment. Mount a persistent disk before relying on uploads. A disk is local to one instance, so use one API instance with this storage design. The two seeded media examples are restored if ephemeral bytes disappear. User uploads are not reconstructible after a disk reset. Back up the upload directory alongside the database, and restore both together. Vercel hosts only the frontend and does not need upload storage.

Local tests can use the demo Alice and Bob chat. Drag a PNG onto Alice's chat, add a caption, and check Bob's live bubble. Choose a PDF and download it from Bob's chat. Record a short note, cancel one recording, and send another. Confirm the browser microphone indicator switches off immediately after each action. The backend media security suite and browser upload test cover the upload path. Run `alembic upgrade head` before starting an existing database.

## Voice calls

Open a direct chat and select **Voice call**, or use **Call back** from the chat timeline or the **Calls** tab. During a call you can dock the controls and keep chatting. Incoming calls ring across the recipient's connected tabs. The first tab to accept owns the media session and the others dismiss their prompts. Unanswered calls time out after 35 seconds.

```mermaid
sequenceDiagram
    participant A as Caller browser
    participant WS as FastAPI /ws
    participant B as Callee browser
    A->>WS: call:invite (conversation ID)
    WS-->>A: call:ringing (call ID)
    WS-->>B: call:incoming (call ID, caller)
    B->>WS: call:accept (call ID)
    WS-->>B: call:accepted
    WS-->>A: call:accepted
    A->>WS: call:offer and trickle ICE
    WS-->>B: SDP and ICE for the accepting tab
    B->>WS: call:answer and trickle ICE
    WS-->>A: SDP and ICE for the calling tab
    A<<->>B: Encrypted WebRTC audio (direct or TURN relay)
    B->>WS: call:end
    WS-->>A: call:ended and message:new
    WS-->>B: call:ended and message:new
```

The WebSocket carries authenticated JSON signaling and mute state. An invite resolves both people from direct-conversation membership. Each subsequent event checks the call ID, the sender's role, and the participating socket. SDP is capped at 32 KiB, ICE candidate objects at 4 KiB, and incoming WebSocket frames at 64 KiB. The browser queues remote ICE candidates during SDP negotiation and keeps the remote audio element mounted while the controls are docked. It requests echo cancellation, noise suppression, and automatic gain control for the microphone.

WebRTC encrypts the audio in transit. The UI labels the Signal-style encryption indicator as simulated because peer identity relies on this app's authenticated signaling. The API stores call metadata and uses a single WebSocket worker for the in-memory active-call registry. Deploy the backend with one worker and one instance. Client signaling and call media require HTTPS in production, with localhost supported for development.

Run `alembic upgrade head` before starting the new backend. Revision `91ca11a8d61f` adds `call_logs`.

| Column | Purpose |
| --- | --- |
| `id` | UUID string primary key |
| `conversation_id` | Indexed reference to the direct conversation |
| `caller_id`, `callee_id` | Indexed references to the users |
| `call_type` | `voice` |
| `status` | `ringing`, `connected`, `completed`, `missed`, `declined`, `canceled`, or `busy` |
| `started_at`, `answered_at`, `ended_at` | UTC timestamps, with answer and end nullable while a call is in progress |
| `duration_seconds` | Whole seconds from acceptance to hangup, zero when unanswered |

Authenticated `GET /api/calls` returns the current user's finished calls newest-first with peer details and direction. Completed, missed, declined, and canceled calls also write a `call` message and update the conversation preview. Demo mode adds three sample call records with past timestamps.

### STUN and TURN

The browser uses `stun:stun.l.google.com:19302` and `stun:stun1.l.google.com:19302` by default. Some networks require a TURN relay. To enable one, set all three optional variables at frontend build time, including on Vercel. [WebRTC transport overview](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Protocols)

| Variable | Example or value |
| --- | --- |
| `NEXT_PUBLIC_TURN_URL` | `turns:turn.example.com:5349` |
| `NEXT_PUBLIC_TURN_USERNAME` | Browser-facing relay username |
| `NEXT_PUBLIC_TURN_CREDENTIAL` | Browser-facing relay credential |

These variables are bundled into the browser client. Use relay credentials intended for client distribution and apply relay quotas. A production TURN setup can issue short-lived credentials through an authenticated endpoint.

### Group voice calls

Any member can start a group call from the chat header. The same button joins the existing room when one is active. Other members can join from the prompt or banner, dismiss the prompt, and leave or rejoin while the room remains open. The last departure closes the room. A starter who has never had anyone join times out after 45 seconds. Chat cards and the Calls tab show completed or missed group calls with the number of distinct people who joined.

Group audio uses a WebRTC mesh. Each new joiner creates one connection to every participant already in the room. Offers, answers, and per-peer ICE candidates travel as authenticated `group_call:*` WebSocket events between the two participating tabs. The server checks group membership and shares the one-call reservation with direct calls. Removing a group member or closing their participating socket evicts them from the room. The existing STUN and optional TURN configuration applies to both call modes. [WebRTC transport overview](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Protocols)

Set `MAX_GROUP_CALL_PARTICIPANTS` on the backend to change the room size. It defaults to **6**. The room registry is held by the single API worker and instance used for direct calls. Group summaries ship with `GET /api/conversations`, and `GET /api/conversations/{id}/active-call` provides the current roster to authenticated members.

Alembic revision `e4c2b5a18d32` makes `call_logs.callee_id` nullable for group calls, adds `call_logs.is_group`, and creates `call_participants` with a row per join or declined invitation. Run `alembic upgrade head` before starting a deployed backend. Local SQLite startup can initialize an empty file or upgrade the group-call tables in an older database while preserving direct-call records.

To try a three-person call locally, sign in as Alice, Bob, and Maya in separate browser profiles and open **Engineering Team**. Start from Alice's phone button, join from Bob's invitation, and dismiss Maya's invitation before joining from the chat banner. Speak and mute from each profile, minimize one view while continuing to talk, then leave and rejoin from that profile. After the last person leaves, open **Calls** and check the group timeline entry for three participants.
