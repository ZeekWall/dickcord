# Dickcord MVP

Self-hosted Discord-style MVP with text + voice for small private use.

## Stack
- Web client: React + Vite
- App backend: Node.js + Express + WebSocket + Postgres
- Voice: LiveKit SFU
- Edge: Caddy + Let's Encrypt
- Dynamic DNS: DuckDNS (manual/container setup documented below)

## Quick Start
1. Copy env file and fill secrets/domain:
   - `cp .env.example .env`
2. Keep LiveKit secret in sync:
   - `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` in `.env` must match `infra/livekit/livekit.yaml` under `keys`.
3. Start stack:
   - `docker compose up -d --build`
4. Open `https://<your-domain>` and login with:
   - Display name of your choice
   - Invite token = `INVITE_TOKEN` from `.env`

## Networking
- Point DuckDNS hostname to your current public IP.
- Port-forward your router:
  - `80/tcp` -> host running Caddy
  - `443/tcp` -> host running Caddy
  - `7881/udp` -> host running LiveKit
- Optional TURN hardening is in `infra/turn` (advanced profile).
  - To enable: `docker compose --profile advanced up -d`
  - Set `TURN_EXTERNAL_IP` in `.env` to your current public IP.

## DuckDNS Updater
- Run manually:
  - `DUCKDNS_SUBDOMAIN=<name> DUCKDNS_TOKEN=<token> ./scripts/duckdns-update.sh`
- For automatic updates, run this every 5 minutes via cron/systemd timer.

## Invite bootstrap
By default, API auto-accepts `INVITE_TOKEN` from `.env` and seeds an invite hash into DB on startup.
Share this token directly with your friend for MVP.

## Services
- `web`: Vite app
- `api`: auth/messages/ws/token service
- `postgres`: persistence
- `livekit`: voice signaling/media
- `caddy`: TLS + reverse proxy

## API Surface
- `POST /api/auth/invite`
- `GET /api/channels`
- `GET /api/channels/:id/messages`
- `POST /api/channels/:id/messages`
- `POST /api/voice/token`
