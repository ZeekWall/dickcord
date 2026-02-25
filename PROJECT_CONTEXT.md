# Dickcord: Full Project Context (Frontend to Infra)

This document is a high-context technical map of the project so:
- You can learn how every piece works end-to-end.
- Another AI/engineer can onboard quickly and make correct changes with minimal guesswork.

## 1) Project Goal and Current Scope

Dickcord is a self-hosted Discord-style MVP focused on:
- Invite-based access
- Text chat (persistent)
- Voice chat (LiveKit/WebRTC)
- Realtime presence and typing indicators
- User color customization visible to all clients

Current intentional constraints:
- Single logical server
- Seeded channels: one text (`general`) and one voice (`general-voice`)
- Session-based identity (invite + display name), not full multi-account auth
- Browser client only (React + Vite)

## 2) Tech Stack

### Frontend
- React SPA in `apps/web/src/App.jsx`
- Vite dev server / build tooling
- LiveKit JS client SDK for voice
- Plain CSS (`apps/web/src/styles.css`)

### Backend API
- Node.js + Express (`apps/api/src/index.js`)
- PostgreSQL via `pg`
- JWT session tokens
- `ws` for app-level realtime events (presence, typing, live message fanout)
- LiveKit server SDK for:
  - generating participant access tokens
  - reading voice room participant lists

### Voice
- Self-hosted LiveKit server
- WebRTC media transport
- Current media ports:
  - `7881/tcp` (TCP fallback)
  - `7882/udp` (primary media)

### Edge/Reverse Proxy
- Caddy (`infra/caddy/Caddyfile`)
- HTTPS termination + reverse proxy to web/api/livekit
- Domain expected via DuckDNS and Let’s Encrypt

### Database
- PostgreSQL with schema seeded via `scripts/init.sql`
- Runtime compatibility migrations via API startup (`ensureSchemaCompatibility`)

## 3) Repo Layout

- `apps/api/`: backend service
- `apps/web/`: frontend app
- `infra/caddy/`: Caddyfile
- `infra/livekit/`: LiveKit config
- `infra/turn/`: TURN config template
- `scripts/init.sql`: DB bootstrap schema/seed
- `docker-compose.yml`: full local/prod-ish composition
- `.env` / `.env.example`: runtime config

## 4) Runtime Architecture and Request Flow

### HTTP traffic
1. Browser hits `https://<domain>`
2. Caddy routes:
   - `/` -> web container (Vite app)
   - `/api/*` -> API container
   - `/livekit/*` -> LiveKit HTTP/signal endpoint
3. Web app calls API over same origin (`/api/...`)

### WebSocket (app realtime)
- Browser opens `wss://<domain>/ws?token=<appJwt>`
- API validates JWT and attaches user to `RealtimeHub`
- Hub broadcasts:
  - `presence.update`
  - `typing.update`
  - `message.created`

### Voice flow (LiveKit)
1. Client asks `POST /api/voice/token` with room name
2. API creates LiveKit token grant for room join/publish/subscribe
3. Client connects to LiveKit with returned URL + token
4. LiveKit handles signaling + media
5. Client subscribes to remote audio tracks and attaches hidden audio elements for playback

## 5) Data Model (Postgres)

From `scripts/init.sql` + runtime migration compatibility:

### `invites`
- invite token hash
- expiry/usage/revocation controls

### `sessions`
- id (UUID) = identity used across app and voice
- user_name
- profile_color (hex color)
- expires_at

### `channels`
- channel name/type (`text` or `voice`)

### `messages`
- channel_id
- author_name
- author_color
- body
- created_at

Important behavior:
- Author color is denormalized into each message row at send time.
- If user changes color, historical messages keep their stored old color (expected and often desirable).

## 6) Authentication and Session Model

### Entry
- `POST /api/auth/invite`
  - validates invite token
  - creates session row
  - returns app JWT + user object

### JWT claims currently used
- `sub` (sessionId)
- `displayName`
- `color`

### Auth middleware
- validates bearer token
- populates `req.user`

Note:
- Presence color now refreshes from DB on WS connect, not only JWT claim, so refreshes reflect latest saved color.

## 7) API Surface (Current)

### Health
- `GET /healthz`
- `GET /api/healthz`

### Auth/Profile
- `POST /api/auth/invite`
- `GET /api/profile`
- `PATCH /api/profile/color`
  - expects `#RRGGBB`

### Channels/Messages
- `GET /api/channels`
- `GET /api/channels/:id/messages`
- `POST /api/channels/:id/messages`

### Voice
- `POST /api/voice/token`
- `GET /api/voice/presence?roomName=...`

## 8) WebSocket Event Contract (App WS, not LiveKit WS)

Client -> Server:
- `typing.start` payload `{ channelId }`
- `typing.stop` payload `{ channelId }`

Server -> Client:
- `presence.update` payload `{ users: [{ sessionId, displayName, color }] }`
- `typing.update` payload `{ event, channelId, user }`
- `message.created` payload `{ message }`

## 9) Frontend State Model and UI Behaviors

Core state in `App.jsx`:
- auth/session: `appJwt`, `displayName`, `myColor`
- content: `channels`, `selectedChannelId`, `messages`
- realtime: `presenceUsers`, `typingUsers`
- voice: `voiceConnected`, `voiceConnecting`, `voiceMuted`, `voiceParticipants`, `voiceLobbyParticipants`

### Message rendering strategy
- Consecutive messages by same author are grouped into one visual message block
- Each line in group retains its own timestamp

### Typing indicator strategy
- Typing indicator is rendered inside the composer form
- Positioned within reserved space in the form (no overlap with external layout)
- Logic behavior:
  - local key activity emits `typing.start` repeatedly
  - local inactivity timer emits `typing.stop` after ~2.5s
  - remote display keeps typing user visible for ~3s cooldown after last event

### Voice participant visibility before join
- Sidebar `In Voice` is driven by polling `/api/voice/presence`
- So a user can see room occupants without joining voice

### Remote audio playback
- On `TrackSubscribed`, audio tracks are attached to hidden `<audio>` elements
- On `TrackUnsubscribed`/disconnect, detached and removed

## 10) Docker Compose Topology

Defined in `docker-compose.yml`:
- `postgres`
- `api`
- `web`
- `livekit`
- `caddy`
- optional `coturn` profile (`advanced`)

Typical public ports:
- `80/tcp`, `443/tcp` (Caddy)
- `7881/tcp`, `7882/udp` (LiveKit)

## 11) Networking / Home Hosting Requirements

Required for external friend access:
- Domain resolving to current public IP (DuckDNS)
- Router forwards to host machine:
  - `80/tcp`
  - `443/tcp`
  - `7881/tcp`
  - `7882/udp`

Optional TURN mode (if enabled):
- `3478/tcp+udp`
- `49160-49200/udp`

## 12) Startup Sequence

1. `docker compose up -d --build`
2. API starts and runs:
   - DB connectivity check
   - schema compatibility alters (adds new columns if missing)
   - default invite seeding
3. Caddy provisions TLS certs via ACME (requires public reachability)
4. Web loads from Caddy

## 13) Configuration Contract (`.env`)

Key variables:
- domain/tls: `DOMAIN`, `LETSENCRYPT_EMAIL`
- db: `POSTGRES_*`, `DATABASE_URL`
- app auth: `APP_JWT_SECRET`, `INVITE_TOKEN`
- livekit: `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`
- optional turn: `TURN_*`

Important:
- LiveKit key secret in `.env` must match `infra/livekit/livekit.yaml`.

## 14) Known Operational Patterns and Common Failures

### ACME cert fails
- Usually port forwarding/firewall issue on `80/443`

### Voice connects but no audio
- Usually media port mismatch/forwarding issue (`7882/udp`)
- Or remote track not attached (handled in current frontend)

### Presence color stale after refresh
- Previously from stale JWT claim; now fixed by DB hydration on WS connect

### Typing feels sticky/laggy
- Controlled by local inactivity timer (~2.5s) and remote cooldown (~3s)

## 15) Security and Trust Notes (MVP level)

Current posture is MVP/private-use oriented:
- Invite token can be reused unless constrained in DB row config
- JWT is bearer-only; no refresh token rotation
- No role system / server permissions model yet
- No E2E encryption at message layer

Recommended future hardening:
- Rate limiting on auth/messages/ws connect
- Stronger invite lifecycle admin APIs
- Session invalidation/revocation
- Basic abuse controls/logging/alerts

## 16) Extensibility Guidance

High-leverage next features and where to implement:

1. Multi-server / multi-channel management
- DB: new tables for servers/memberships
- API: channel CRUD and membership checks
- UI: real server list + routing

2. Rich message features (edit/delete/reactions)
- DB columns + audit metadata
- WS events for mutation fanout

3. Better presence model
- Distinguish web-online vs voice-online vs away
- heartbeat + last_seen logic

4. Identity improvements
- Full account auth instead of invite-only display name sessions
- optional OAuth provider integration

## 17) How Another AI Should Safely Work on This Repo

1. Read first:
- `apps/api/src/index.js`
- `apps/api/src/db.js`
- `apps/web/src/App.jsx`
- `apps/web/src/styles.css`
- `docker-compose.yml`

2. Keep these invariants:
- API `/api/*` paths expected by web and Caddy
- Web expects same-origin routes and WS path `/ws`
- LiveKit URL/token issuance contract must remain compatible
- Presence/typing events must preserve current event names

3. Deploy workflow used in this repo:
- Web-only changes: `docker compose up -d --build web`
- API changes: `docker compose up -d --build api`
- Infra changes: restart affected services

4. Validate after changes:
- `docker compose ps`
- API logs: `docker compose logs api --tail=...`
- public checks through Caddy URL

## 18) Quick Mental Model (One Paragraph)

This system is a browser-based realtime chat app where Express handles auth/profile/messages and app-level websocket fanout, LiveKit handles voice signaling/media, and Postgres stores session/profile/message state. Caddy fronts everything with HTTPS and path-based routing. The frontend is a single React component orchestrating auth, channels/messages, websocket presence/typing, and LiveKit voice state, with CSS-driven layout constraints tuned for a Discord-like UX.

