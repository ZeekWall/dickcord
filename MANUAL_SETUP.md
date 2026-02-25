# Manual Setup Steps (Self-Hosted MVP)

This checklist covers everything you need to do manually so your friend can use text + voice chat from outside your Wi-Fi.

## 1. Get a Free Domain (DuckDNS)
1. Create/sign in to a DuckDNS account: https://www.duckdns.org
2. Create a subdomain (example: `yourname.duckdns.org`).
3. Save your DuckDNS token.

## 2. Update `.env`
Edit [`.env`](/home/zwall/apps/dickcord/.env) and set:
1. `DOMAIN=yourname.duckdns.org`
2. `LETSENCRYPT_EMAIL=you@your-email.com`
3. `LIVEKIT_URL=wss://yourname.duckdns.org/livekit`
4. `TURN_DOMAIN=yourname.duckdns.org`
5. `TURN_REALM=yourname.duckdns.org`
6. `TURN_EXTERNAL_IP=<your-public-ipv4>`

Keep generated secrets as-is unless you want to rotate them.

## 3. Sync LiveKit Secret
Ensure [livekit config](/home/zwall/apps/dickcord/infra/livekit/livekit.yaml) matches `.env`:
1. `keys.devkey` in `infra/livekit/livekit.yaml` must equal `LIVEKIT_API_SECRET` in `.env`.

## 4. Point DuckDNS to Your Public IP
1. Find your current public IPv4.
2. Run:
```bash
DUCKDNS_SUBDOMAIN=<your-subdomain-only> DUCKDNS_TOKEN=<your-token> ./scripts/duckdns-update.sh
```
Example: if domain is `mychat.duckdns.org`, subdomain is `mychat`.

## 5. Set Up Automatic DuckDNS Updates
Choose one:

1. Cron (recommended):
```bash
crontab -e
```
Add:
```cron
*/5 * * * * DUCKDNS_SUBDOMAIN=<subdomain> DUCKDNS_TOKEN=<token> /home/zwall/apps/dickcord/scripts/duckdns-update.sh >/tmp/duckdns.log 2>&1
```

2. Manual updates only (not recommended): run script whenever IP changes.

## 6. Router Port Forwarding
In your router admin panel, forward to the machine running Docker:
1. `80/tcp` -> host IP port `80`
2. `443/tcp` -> host IP port `443`
3. `7881/udp` -> host IP port `7881`

Optional TURN profile:
1. `3478/tcp` and `3478/udp`
2. `49160-49200/udp`

## 7. Start the Stack
From repo root:
```bash
docker compose up -d --build
```
Optional with TURN profile:
```bash
docker compose --profile advanced up -d --build
```

## 8. Verify Services
1. Check containers:
```bash
docker compose ps
```
2. Check API health locally:
```bash
curl http://localhost:3001/healthz
```
Expected: `{"ok":true}`
3. Open browser: `https://yourname.duckdns.org`

## 9. Login and Invite Your Friend
1. Open app in browser.
2. Use any display name.
3. Use invite token from `.env` (`INVITE_TOKEN`).
4. Share URL + invite token with your friend.

## 10. External Validation (Important)
Test with your friend on a different network:
1. Both can log in.
2. Text messages appear in real time both ways.
3. Both can join voice and hear each other.
4. Mute/unmute works.

## 11. If Voice Fails
1. Confirm browser shows secure lock (valid HTTPS).
2. Confirm mic permission granted.
3. Re-check `7881/udp` forward.
4. If still failing, enable TURN profile and re-test:
```bash
docker compose --profile advanced up -d
```
Then ensure TURN ports are forwarded too.

## 12. If Access Breaks Later
Most likely your home IP changed.
1. Run DuckDNS update script again.
2. Confirm DNS resolves to current public IP.
3. Re-test `https://yourname.duckdns.org`.

## Quick Commands
```bash
# Start
cd /home/zwall/apps/dickcord && docker compose up -d --build

# Start with TURN
cd /home/zwall/apps/dickcord && docker compose --profile advanced up -d --build

# Logs
docker compose logs -f --tail=200

# Stop
docker compose down
```
