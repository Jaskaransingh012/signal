# Signal Clone

A desktop-style messenger built with Next.js, React, Zustand, FastAPI, SQLite, SQLAlchemy and Alembic. It supports direct and group chats, contacts, typing indicators, presence and receipts.

New browser messages and attachments use client-side encryption. Older messages keep their original storage format. WebRTC encrypts live call media. Stories are access-controlled by the backend and their contents are readable by the service.

## Run locally

Use Python 3.12, SQLite 3.35 or later, and Node.js 24. Copy `backend/.env.example` to `backend/.env` and `frontend/.env.example` to `frontend/.env.local`. Set `SECRET_KEY` in `backend/.env` to the output of `openssl rand -hex 32`. The examples enable the demo login on both sides.

```sh
cd backend
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
uvicorn app.main:app --host 127.0.0.1 --port 8000 --ws-max-size 147456 --reload
```

```sh
cd frontend
npm ci
npm run dev
```

Open [the local frontend](http://127.0.0.1:3000), enter a phone number, and use the displayed code `123456` to create a demo profile. You can also choose **Use a password instead → Create a password account**. To exercise OTP delivery, set `NEXT_PUBLIC_DEMO_OTP=0` and configure an email provider, or run the browser test suite with its isolated OTP inbox. `python -m app.core.seed` explicitly adds sample content to disposable data.

The API creates and versions `backend/signal.db` on first startup and upgrades versioned SQLite files on later starts. Startup repairs missing app tables on SQLite or libSQL and checks and repairs orphaned references on startup. The readiness response lists missing tables. Recreated tables start empty. Override `DATABASE_URL` to use another file or database. Back up existing data before upgrades. For an unversioned database, work on a copy and establish its schema version before migration.

## Authentication & Security Architecture

All HTTP paths in this section are relative to `/api/auth`. The browser sends JSON and Bearer authorization without cookies. An explicit CORS allowlist permits the Authorization and Content-Type headers and exposes Retry-After. The API checks supplied write origins and requires an allowed browser origin for WebSockets.

### Account verification

- `POST /request-otp` takes an international phone number or email address accepted by the configured provider. It generates a random six-digit code and stores a challenge-bound HMAC-SHA256 proof for five minutes. A new request replaces the previous challenge.
- Successful requests return `{ "message": "Verification code sent", "expires_in_seconds": 300 }` for both existing and new identities. A provider failure expires that challenge. Users can complete a new profile only after confirming control of the address.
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

`POST /ws-ticket` returns a one-use ticket bound to the device session. Production connects to `/ws` with `signal` and `ticket.<value>` as WebSocket subprotocol offers. The server selects only `signal` and consumes the digest within 30 seconds. Exclude `Sec-WebSocket-Protocol` and authorization headers from proxy and monitoring logs. Lease expiry, logout, and session revocation also apply to open sockets.

### Abuse limits and response protection

| Sliding window of 60 seconds | Limit | Key |
| --- | ---: | --- |
| Request OTP | 5 per identifier and 20 total | IP and normalized identifier |
| Verify OTP | 10 | IP and normalized identifier |
| Verify PIN | 10 | IP and account ID |
| PIN management | 10 | IP and account ID |
| Refresh | 20 | IP |
| Password registration and login combined | 12 | IP |
| API requests | 300 | IP |
| Socket connections | 60 | IP |
| Socket events | 240 | Account |

HTTP limits return 429 and Retry-After. The limiter is thread-safe, bounded and process-local. The server allows eight sockets per account. Responses use no-store, nosniff, DENY framing and strict-origin-when-cross-origin. Validation and database errors avoid echoing secrets and SQL. Apply request-size limits at the edge and trust forwarded client IPs only from the known reverse proxy.

## Production Deployment & Security Checklist

Use [render.yaml](render.yaml) for a single API instance. The Blueprint mounts a persistent disk and stores SQLite at `/var/data/signal.db`. Without a persistent disk, the app can initialize an empty database but will lose accounts and messages when the filesystem resets. S3 stores attachment bytes, while SQLite stores accounts, messages and object keys. Keep the SQLite backend on a host with a persistent filesystem and point the Vercel frontend at its HTTPS origin. [Render disk behavior](https://render.com/docs/disks)

| Platform | Variable | Configuration |
| --- | --- | --- |
| Render | `APP_ENV` | `production`, the default |
| Render | `SECRET_KEY` | Required, generated with `openssl rand -hex 32` and stored as a secret |
| Render | `ALLOWED_ORIGINS` | Required. Comma-separated HTTPS frontend origins, with no wildcard, path, or trailing slash |
| Render | `DATABASE_URL` | The Blueprint sets `sqlite:////var/data/signal.db`. The application default is `sqlite:///./signal.db`. |
| Render | `UPLOAD_DIR` | The Blueprint uses `/var/data/uploads` for staging and legacy disk attachments |
| Render | `MEDIA_STORAGE` | The Blueprint uses `s3` for new attachments |
| Render | `OTP_PROVIDER` | Required. Use `resend` or `smtp` for email verification, or `demo` for demo profiles |
| Render | `RESEND_API_KEY`, `EMAIL_FROM` | Required for Resend. Verify the sender domain |
| Render | `SMTP_HOST`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `EMAIL_FROM` | Required for SMTP. Use authenticated TLS and a verified sender |
| Render | `SMTP_PORT` | Defaults to `587` with STARTTLS. `465` uses implicit TLS |
| Render | `TURN_URLS` | Optional comma-separated TURN or TURNS URIs |
| Render | `TURN_SHARED_SECRET` | Optional Coturn REST authentication secret shared between the API and relay |
| Render | `TURN_USERNAME`, `TURN_CREDENTIAL` | Alternative static relay pair. Browsers receive the pair at call setup, so prefer time-limited credentials |
| Render | `TRUST_PROXY_HEADERS`, `TRUSTED_PROXY_CIDRS` | Defaults to false. After validating the edge behavior, enable with the immediate proxy and trusted upstream hop CIDRs |
| Render | `MAX_GROUP_CALL_PARTICIPANTS` | Optional, defaults to `6` |
| Render | `PORT`, `PYTHON_VERSION` | Render supplies the port. The Blueprint pins Python 3.12 |
| Vercel | `NEXT_PUBLIC_API_URL` | Required public HTTPS backend origin, with no path |

Configure the provider using the [Resend email API](https://resend.com/docs/api-reference/emails/send-email) or a provider that supports authenticated SMTP. Use a paid Render service for this disk-backed Blueprint. Verify OTP delivery to a real test recipient before enabling public signup.

For a demo deployment, set `OTP_PROVIDER=demo` and `NEXT_PUBLIC_DEMO_OTP=1`. Visitors enter a phone number and then see the demo code `123456`. Other users can find demo profiles by number or display name. Each number can create one demo profile. Demo registration requires a private six-digit PIN after profile setup. Existing signed-in users without a PIN are routed to the same setup before entering chat. Verified OTP users may set a 4–6 digit PIN. Existing demo users without a PIN need an enrolled browser key or an existing authenticated session to set one. On another device, the same phone number, demo code, and PIN open the existing account and user ID. Failed cross-device PIN attempts are checked against an account-wide database limit, including after code resends. Returning demo sign-in prompts for the PIN after the demo code. A legacy demo account without a PIN can use proof of its enrolled browser key to complete PIN setup. A new browser initializes its own encryption keys. Previously encrypted history requires the browser that holds the original keys. The server holds public key bundles, never private key backups. The demo number is stored separately from verified sign-in identities.

To use a private AWS S3 bucket on Render or locally, set `MEDIA_STORAGE=s3`, `AWS_S3_BUCKET`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, and `AWS_SECRET_ACCESS_KEY` in the environment. Grant `s3:ListBucket` on the bucket for readiness and `s3:PutObject`, `s3:GetObject`, and `s3:DeleteObject` on `attachments/*` and `stories/*`. Keep the credentials in secret environment variables. With `MEDIA_STORAGE=s3`, new uploads use S3 and existing disk or database attachments remain readable from their original storage. Set `MAX_FILE_SIZE_MB` and `NEXT_PUBLIC_MAX_FILE_SIZE_MB` together to override the default 25 MB file limit. Voice notes have a separate 10 MB limit.

Configure a Turso Cloud **libSQL** database using `TURSO_DATABASE_URL` (for example, `libsql://my-db-user.turso.io`) and a database-scoped `TURSO_AUTH_TOKEN` with schema and application write access. Set both in Vercel Production or the backend host. Turso takes precedence over the local SQLite fallback. On Vercel, use `MEDIA_STORAGE=s3` with `SIGNAL_AWS_S3_BUCKET`, `SIGNAL_AWS_REGION`, `SIGNAL_AWS_ACCESS_KEY_ID`, and `SIGNAL_AWS_SECRET_ACCESS_KEY`. On other hosts use the same AWS names without `SIGNAL_`. Keep `SECRET_KEY` and the exact HTTPS `ALLOWED_ORIGINS` configured on the backend. Set `OTP_PROVIDER=demo` and `NEXT_PUBLIC_DEMO_OTP=1` for the demo login, and set `NEXT_PUBLIC_API_URL` to the deployed API origin.

Production uses authenticated HTTP delta polling under `/api/realtime/connections`. The existing Turso database stores per-tab leases, active direct and group calls, and short-lived event rows. A deployment can scale to multiple backend instances without a separate Redis subscription or a native WebSocket upgrade. Message events contain the existing encrypted envelopes, while WebRTC media still flows between browsers or through the configured TURN servers. Keep the existing Turso, auth, origin, and media variables. The optional `NEXT_PUBLIC_REALTIME_TRANSPORT` override accepts `http` or `websocket`; production defaults to HTTP and local development defaults to WebSocket. Both transports use the shared database.

After deploying, check `/ready` for zero missing tables. In separate browser profiles, sign in with two demo accounts, exchange a message without reloading, accept direct voice and video calls, and join a group call. Confirm the recipient can open a Story and the author can see its view after the feed refreshes. Expired Stories are excluded in SQL even if their scheduled storage cleanup is delayed.


A fresh Turso database gets the app schema and Alembic revision automatically. Updating the connection settings creates an empty application database unless you import existing records first. Preserve the old database until the data transfer and cutover have been verified.

Generate independent values for `SECRET_KEY` and, if using ephemeral TURN, `TURN_SHARED_SECRET`:

```sh
openssl rand -hex 32
openssl rand -hex 32
```

With the Render environment populated, run the first migration from `backend/` or let the Blueprint start command run it:

```sh
mkdir -p "$UPLOAD_DIR"
alembic upgrade head
alembic check
```

- Keep one worker and one backend instance while WebSocket routing and rate limits are in memory.
- Set the Render health path to `/health`. Confirm the database and storage both report `ok`. Check `/docs`, `/redoc`, and `/openapi.json` return 404.
- Run Uvicorn with `--no-proxy-headers`. Before enabling forwarding in the app, confirm the immediate peers form a trusted boundary and send a forged header during staging to verify attribution rejects it. The app walks the chain right to left and stops at the first untrusted hop. [Render ingress guidance](https://render.com/articles/how-to-proxy-analytics-through-your-own-domain)
- Verify phone or email onboarding, a two-device conversation over HTTPS/WSS, and a TURN-relayed call across different networks. Test a restore of both the database and uploads before go-live.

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
| backend/tests, backend/checks and frontend/e2e | API, SQLite and browser regression checks |

## Messaging behavior

- The server checks membership on history, reads, typing and sends. Group changes require an admin. Groups support up to 51 participants including the creator.
- Reusing client_temp_id in the same conversation as the same sender returns the stored message. Check unconfirmed messages before resending.
- History loads 200 messages per page. Search covers loaded messages. Opening a conversation marks pending receipts read. Delivered indicates an online connection without device acknowledgment.

## Browser message encryption and safety numbers

Each account uses one active browser identity. The browser uses Web Crypto to generate non-extractable P-256 ECDH identity, signed pre-key, and one-time pre-key pairs, plus a P-256 ECDSA signing pair. It stores private `CryptoKey` objects in IndexedDB. The authenticated public key directory stores the signed public bundle and atomically claims a one-time public key for each recipient when available. The browser replenishes the pool below ten unused keys.

For each message the browser generates a fresh AES-256-GCM message key and a random 96-bit IV. It verifies each recipient's signed pre-key, combines ECDH results with HKDF-SHA256, and encrypts one copy of the message key for each current chat member and the sender. The sender signs the ciphertext and recipient envelope. The client also encrypts attachment bytes, caption, original filename, MIME type, and waveform before uploading. The server stores and relays ciphertext and the delivery envelope. Account IDs, conversation membership, timestamps, attachment sizes and types, duration, reactions, receipts, and reply references remain visible to the service. Existing plaintext history remains readable. New user messages require an encrypted envelope, including messages from API clients.

In Chat Info, compare the 60-digit SHA-256 fingerprint calculated from the two pinned public identity and signing keys. Marking it verified saves the decision in IndexedDB. The fingerprint grid is a visual comparison aid. A key change clears verification and pauses sending until the user verifies the replacement. Messages addressed to a cleared or replaced browser key may no longer decrypt.

This project-specific public-key envelope is incompatible with Signal's protocol and does not use a Double Ratchet. First use relies on the key directory until users compare safety numbers. The client retains private one-time keys for saved history, so compromise of the browser may expose past messages. A server that can alter the served JavaScript or an attacker with script execution in the app's origin can access plaintext in that browser. Read the [Signal protocol specifications](https://signal.org/docs/) for the distinct Signal key agreement and ratchet design.

## Stories

Stories supports text, photos and videos. The backend uses the author's current contact list together with the chosen audience. It independently checks each feed, media, view and reply request. Viewer identities and counts are author-only. Private replies use the direct chat's encryption and include an encrypted snippet when available.

Media requires `MEDIA_STORAGE=s3` and a private bucket. The default story prefix is `stories/`. Set `STORY_S3_PREFIX=attachments/stories` when the app has object permissions under `attachments/*`, as on the Vercel project. Files use S3 server-side encryption and are streamed through authenticated endpoints with byte-range support. The API stops serving a story at its 24-hour deadline. The expiration worker deletes expired rows, view receipts and S3 objects while the backend is running, retrying failed object deletes. On request-driven infrastructure, physical deletion requires an active invocation or an external scheduled cleanup. Stories themselves use server-side access control.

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

For installed Chrome use `CHROME_CHANNEL=chrome npm test`. Browser tests use loopback origins, a temporary SQLite database, and a test-only OTP inbox. [CI](.github/workflows/checks.yml) checks fresh SQLite startup, production-mode authentication, and migration metadata against a disposable database.

## GitHub CI and Vercel production

[GitHub Checks](.github/workflows/checks.yml) runs backend and frontend checks for pull requests targeting `main` and pushes to `main`. The linked Vercel project builds and deploys `main` using the repository-root [vercel.json](vercel.json), which defines both the Next.js frontend and FastAPI backend. Keep production database, provider, and S3 credentials in Vercel.

Use the production `/health` and `/ready` endpoints to verify database and attachment storage after a Vercel deployment.

## Manual AWS EC2 backend and Amplify frontend setup

In the EC2 checkout, set `API_DOMAIN` in the root `.env` to the public API hostname, such as `api.example.com` or `203-0-113-10.sslip.io`. Point the hostname at EC2 and allow inbound TCP ports 80 and 443 for Caddy. Set `NEXT_PUBLIC_API_URL=https://<API_DOMAIN>` in Amplify before building from `frontend/`.

Copy [backend/.env.example](backend/.env.example) to `backend/.env` and configure production values from the checklist above. Compose sets `DATABASE_URL=sqlite:////app/data/signal.db` and `UPLOAD_DIR=/app/uploads` and migrates before starting Uvicorn.

Start and verify the stack from the root of the EC2 checkout:

```sh
docker compose -f docker-compose.yml up -d --build --wait
curl -fsS "https://<API_DOMAIN>/health"
```

The explicit `-f docker-compose.yml` selects the EC2 stack. Keep the same Compose project name across deploys to reuse the database, uploads, and certificate volumes.



### Release considerations

- Keep one API process and one replica. Rate limits, presence, socket routing and disconnect notifications are process-local. Load-test database latency, reconnect bursts and large groups before sizing the service. Some async routes perform synchronous database work.
- Confirm real delivery, identity verification, account recovery, abuse reporting and data retention before opening registration to the public. Do not use the shared evaluator environment for private data.
- Monitor failed sign-ins, HTTP 429/5xx responses, socket disconnects, storage growth and backup freshness. Exclude authorization headers, tokens, PINs, codes and message bodies from logs. Test restoration on an isolated instance.
- Obtain independent security and privacy review before handling sensitive messages. The browser envelope protocol requires independent cryptographic review before use with sensitive messages.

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

`UPLOAD_DIR` defaults to `backend/uploads` and is created at startup. Set it to an absolute directory with durable storage for Render. The default Render filesystem may lose files on deploy or restart, leaving message metadata with an unavailable attachment. Mount a persistent disk before relying on uploads. A disk is local to one instance, so use one API instance with this storage design. The two seeded media examples are restored if ephemeral bytes disappear. User uploads are not reconstructible after a disk reset. Back up the upload directory alongside the database, and restore both together. On Vercel, both app services run together and attachments use the private S3 bucket.

Local tests can use the demo Alice and Bob chat. Drag a PNG onto Alice's chat, add a caption, and check Bob's live bubble. Choose a PDF and download it from Bob's chat. Record a short note, cancel one recording, and send another. Confirm the browser microphone indicator switches off immediately after each action. The backend media security suite and browser upload test cover the upload path. Run `alembic upgrade head` before starting an existing database.

## Reactions

Hover over a message or tab to its actions to open the quick emoji picker. The **+** button shows more emoji. Each person can leave one reaction per message. Selecting the same emoji removes it, and selecting another replaces it. The reaction pills show counts and highlight your choice. Use **Who reacted** to filter the list by emoji or remove your reaction.

## Quoted replies

Choose **Reply to message** from the message actions. The composer shows the sender and a text or attachment preview. The reply button works on text, photos, files, and voice notes. Select the quote in a sent reply to jump to the original in the loaded timeline. If that part of the conversation has scrolled out of the loaded history, load older messages first. An expired original leaves an unavailable placeholder with no sender name, text, or attachment preview.

## Disappearing messages

Open **Chat info** to choose Off, 30 seconds, 5 minutes, 1 hour, 1 day, or 1 week. Either participant can change a direct chat. Group admins can change group timers. Changes are announced in the chat and apply to messages sent after the change. Existing messages keep their original deadline.

The server enforces deadlines on history, unread counts, and attachment reads. Each five-second cleanup sweep deletes expired messages and their uploaded files, then notifies connected members. The browser also removes expired messages locally and revokes cached media URLs. Files already saved outside the app remain with the recipient.

Run `alembic upgrade head` before deploying. Revision `04e7ade3156b` adds the message-polish schema. Local SQLite startup can apply it in place. A reset is unnecessary. The default file is `backend/signal.db`; check `DATABASE_URL` before resetting any disposable demo database. New demo databases start with the timer Off and include sample reactions and a quote.

```mermaid
erDiagram
    conversations ||--o{ messages : contains
    messages o|--o{ messages : quoted_by
    messages ||--o{ message_reactions : receives
    messages ||--o{ message_receipts : tracks
    messages ||--o{ message_attachments : includes
    users ||--o{ message_reactions : adds
    conversations {
        string id PK
        int disappearing_timer_seconds "nullable"
    }
    messages {
        string id PK
        string conversation_id FK
        string reply_to_message_id FK "nullable, SET NULL on delete"
        boolean is_reply "preserves the placeholder"
        datetime expires_at "nullable, indexed"
    }
    message_reactions {
        string id PK
        string message_id FK
        string user_id FK
        string emoji
        datetime created_at
    }
```

`message_reactions` has a unique constraint on `(message_id, user_id)`. Deleting a message cascades to its reactions, receipts, and attachments.

| Interface | Purpose |
| --- | --- |
| `POST /api/conversations/{id}/messages/{message_id}/reactions` | Toggle or replace a reaction with `{ "emoji": "👍" }`. |
| `PATCH /api/conversations/{id}/disappearing-timer` | Change the timer with `{ "timer_seconds": 30 }` or `null` for Off. |
| `POST /api/conversations/{id}/messages/media` | Accepts an optional multipart `reply_to_message_id`. |
| WS `message:send` | Accepts optional `reply_to_message_id`. |
| WS `message:react` → `message:reaction_updated` | Toggles a reaction and broadcasts the updated list. |
| WS `conversation:timer_updated`, `messages:expired` | Publishes timer changes and IDs of removed messages. |

History, previews, and `message:new` share the same `reactions`, `reply_to`, and `expires_at` fields. Replies must reference an available message in the same conversation.

## Keyboard shortcuts

Use Cmd on macOS or Ctrl on Windows and Linux. Open the keyboard shortcuts panel in Settings or press **Cmd/Ctrl + /**. Outside fields, **?** also opens it.

| Keys | Action |
| --- | --- |
| Cmd/Ctrl + K | Focus the conversation search. |
| Alt + ↑ / ↓ | Move to the previous or next conversation. |
| Esc | Close the top dialog, cancel a reply, close chat info, or clear search. |
| Cmd/Ctrl + Shift + N | Start a new chat. |
| Cmd/Ctrl + Shift + G | Create a group. |
| Cmd/Ctrl + Shift + M | Toggle the mic during a direct or group call. |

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

The WebSocket carries authenticated JSON signaling and mute state. An invite resolves both people from direct-conversation membership. Each subsequent event checks the call ID, the sender's role, and the participating socket. Voice SDP is capped at 32 KiB, video SDP at 64 KiB, ICE candidate objects at 4 KiB, and WebSocket frames at 144 KiB to allow for JSON escaping. The browser queues remote ICE candidates during SDP negotiation and keeps the remote audio element mounted while the controls are docked. It requests echo cancellation, noise suppression, and automatic gain control for the microphone.

WebRTC encrypts call media in transit, and peer identity relies on the app's authenticated signaling. The API stores call metadata and uses a single WebSocket worker for the in-memory active-call registry. Deploy the backend with one worker and one instance. Client signaling and call media require HTTPS in production, with localhost supported for development.

Run `alembic upgrade head` before starting the new backend. Revision `91ca11a8d61f` adds `call_logs`.

| Column | Purpose |
| --- | --- |
| `id` | UUID string primary key |
| `conversation_id` | Indexed reference to the conversation |
| `caller_id`, `callee_id` | Indexed user references. `callee_id` is null for group calls. |
| `call_type`, `is_group` | `voice` or `video`, plus the group scope flag |
| `status` | `ringing`, `connected`, `completed`, `missed`, `declined`, `canceled`, or `busy` |
| `started_at`, `answered_at`, `ended_at` | UTC timestamps, with answer and end nullable while a call is in progress |
| `duration_seconds` | Whole seconds from acceptance to hangup, zero when unanswered |

Authenticated `GET /api/calls` returns the current user's finished calls newest-first with peer details and direction. Completed, missed, declined, and canceled calls also write a `call` message and update the conversation preview.

### STUN and TURN

The authenticated `GET /api/calls/ice-servers` endpoint returns STUN and any configured TURN credentials. Configure Coturn REST authentication with the same `TURN_SHARED_SECRET` on both services to issue relay credentials valid for one hour. When the lookup fails, the browser falls back to STUN-only negotiation. [WebRTC transport overview](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Protocols)

### Direct and group video calls

Use the camera button in a direct or group chat to start video. The direct stage shows a mirrored self-preview that can swap with the main view or be hidden. A video recipient can accept with **Audio only**. If a device cannot open its camera, the browser retries with the microphone and shows a camera notice. Both video layouts switch to avatars when cameras are off. The docked preview leaves remote audio playing while you chat.

Any group member can start a call. Either header button joins the existing room if one is active. Members can join from the prompt or live chat banner and leave or rejoin independently. The last departure closes the room and writes a history entry and timeline card. An unanswered legacy voice room times out after 45 seconds. The video stage supports grid and active-speaker spotlight layouts. Group history counts distinct participants even when someone rejoins.

Group media uses a WebRTC mesh, which reuses the existing direct peer setup without a media server. Each newly joined browser offers to all existing participants, one peer connection and ICE queue per link.

```mermaid
graph LR
    A[Alice] --- B[Bob]
    B --- C[Maya]
    C --- A
```

The room cap is **6** and `MAX_GROUP_CALL_PARTICIPANTS` can lower it. Six participants means 15 peer connections across the room and up to five outgoing copies of each camera feed per participant. An SFU such as LiveKit or mediasoup would reduce upstream bandwidth and client load by having each participant publish to a media server.

WebSockets carry JSON signaling. The single API worker owns the room registry and the shared direct/group busy reservation. The server checks membership and both participants' active sockets, stamps the sender identity, and caps video SDP at 64 KiB and ICE at 4 KiB. Closing the participating socket or removing someone from a group runs the same leave path. STUN and optional TURN apply to both modes.

| Events | Role |
| --- | --- |
| `call:invite`, `call:accept`, `call:end` | Direct lifecycle. The invite defaults to `voice`. |
| `call:group_start`, `call:group_join`, `call:group_leave` | Start, join, or leave a group room. |
| `call:room_state`, `call:group_started`, `call:group_update` | Initial peer list for the joiner and live room state for the group. |
| `call:participant_joined`, `call:participant_left`, `call:ended` | Participant lifecycle and room closure. |
| `call:offer`, `call:answer`, `call:ice`, `call:media_state` | Targeted negotiation and camera/microphone state. Legacy voice events remain supported. |

Group summaries ship with `GET /api/conversations`. The authenticated, membership-checked `GET /api/conversations/{id}/active-call` returns the live roster so the banner can recover after a reload. The `call_participants` table stores each join or declined invitation with a UUID, a cascading foreign key to `call_logs`, an indexed user ID, timestamps, and status.

Run `alembic upgrade head` before starting a deployed backend. Revision `ab06cd34ef82` allows video in `call_logs`. Local SQLite startup repairs the old call schema in place, preserving call and participant history. Back up the file configured by `DATABASE_URL` before any manual reset. The default local file is `backend/signal.db`. The EC2 Compose stack uses `signal.db` in its named volume.

To try a three-person video call, sign in as Alice, Bob, and Maya in separate browser profiles and open **Engineering Team**. Start from Alice's camera button, join from Bob's invitation, and dismiss Maya's invitation before joining from the banner. Toggle a camera, switch to spotlight, and dock one view while talking. After the last person leaves, check the **Calls** tab for the video entry and three participants.
