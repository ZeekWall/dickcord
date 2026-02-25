import 'dotenv/config';

import cors from 'cors';
import express from 'express';
import jwt from 'jsonwebtoken';
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';
import { WebSocketServer } from 'ws';
import { createServer } from 'http';

import {
  createSession,
  DEFAULT_PROFILE_COLOR,
  ensureDefaultInvite,
  ensureSchemaCompatibility,
  getProfileColorsBySessionIds,
  getSessionProfile,
  pool,
  updateSessionProfileColor,
  validateAndConsumeInvite,
} from './db.js';
import { RealtimeHub } from './realtime.js';

const app = express();
app.use(cors());
app.use(express.json());

const APP_PORT = Number(process.env.APP_PORT || 3001);
const APP_JWT_SECRET = process.env.APP_JWT_SECRET;
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY;
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET;
const LIVEKIT_URL = process.env.LIVEKIT_URL;
const LIVEKIT_SERVER_URL = process.env.LIVEKIT_SERVER_URL || 'http://livekit:7880';

if (!APP_JWT_SECRET || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET || !LIVEKIT_URL) {
  throw new Error('Missing required environment variables.');
}

const hub = new RealtimeHub();
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const roomService = new RoomServiceClient(LIVEKIT_SERVER_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET);
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

function signAppJwt(sessionId, displayName, color, expiresAt) {
  return jwt.sign(
    { sub: sessionId, displayName, color },
    APP_JWT_SECRET,
    {
      expiresIn: Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000),
    },
  );
}

function authMiddleware(req, res, next) {
  const raw = req.headers.authorization || '';
  const token = raw.startsWith('Bearer ') ? raw.slice('Bearer '.length) : null;
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const decoded = jwt.verify(token, APP_JWT_SECRET);
    req.user = {
      sessionId: decoded.sub,
      displayName: decoded.displayName,
      color: decoded.color || DEFAULT_PROFILE_COLOR,
    };
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

app.get('/healthz', asyncHandler(async (_req, res) => {
  await pool.query('SELECT 1');
  res.json({ ok: true });
}));

app.get('/api/healthz', asyncHandler(async (_req, res) => {
  await pool.query('SELECT 1');
  res.json({ ok: true });
}));

app.post('/api/auth/invite', asyncHandler(async (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  const displayName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';

  if (!token || !displayName) {
    return res.status(400).json({ error: 'token and displayName are required.' });
  }

  if (displayName.length > 32) {
    return res.status(400).json({ error: 'displayName must be <= 32 chars.' });
  }

  const inviteResult = await validateAndConsumeInvite(token);
  if (!inviteResult.ok) {
    return res.status(401).json({ error: inviteResult.reason });
  }

  const session = await createSession(displayName);
  const appJwt = signAppJwt(session.id, displayName, session.color, session.expiresAt);

  res.json({
    appJwt,
    user: { displayName, color: session.color },
  });
}));

app.get('/api/profile', authMiddleware, asyncHandler(async (req, res) => {
  const profile = await getSessionProfile(req.user.sessionId);
  if (!profile) {
    return res.status(404).json({ error: 'Profile not found.' });
  }
  res.json({
    profile: {
      displayName: profile.user_name,
      color: profile.profile_color || DEFAULT_PROFILE_COLOR,
    },
  });
}));

app.patch('/api/profile/color', authMiddleware, asyncHandler(async (req, res) => {
  const color = typeof req.body?.color === 'string' ? req.body.color.trim() : '';
  if (!HEX_COLOR_REGEX.test(color)) {
    return res.status(400).json({ error: 'Color must be a hex value like #12abef.' });
  }
  const updated = await updateSessionProfileColor(req.user.sessionId, color);
  if (!updated) {
    return res.status(404).json({ error: 'Profile not found.' });
  }

  hub.updateUser(req.user.sessionId, { color });
  res.json({
    profile: {
      displayName: updated.user_name,
      color: updated.profile_color,
    },
  });
}));

app.get('/api/channels', authMiddleware, asyncHandler(async (_req, res) => {
  const { rows } = await pool.query('SELECT id, name, type FROM channels ORDER BY id ASC');
  res.json({ channels: rows });
}));

app.get('/api/channels/:id/messages', authMiddleware, asyncHandler(async (req, res) => {
  const channelId = Number(req.params.id);
  const limit = Math.min(Number(req.query.limit) || 50, 100);
  const before = req.query.before ? Number(req.query.before) : null;

  if (!Number.isInteger(channelId)) {
    return res.status(400).json({ error: 'Invalid channel id.' });
  }

  const params = [channelId, limit + 1];
  let query = `
    SELECT id, channel_id, author_name, author_color, body, created_at
    FROM messages
    WHERE channel_id = $1
  `;

  if (before) {
    params.push(before);
    query += ' AND id < $3';
  }

  query += ' ORDER BY id DESC LIMIT $2';

  const { rows } = await pool.query(query, params);
  const hasMore = rows.length > limit;
  const sliced = hasMore ? rows.slice(0, limit) : rows;
  const messages = sliced.reverse();

  res.json({
    messages,
    nextCursor: hasMore ? String(sliced[sliced.length - 1].id) : null,
  });
}));

app.post('/api/channels/:id/messages', authMiddleware, asyncHandler(async (req, res) => {
  const channelId = Number(req.params.id);
  const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';

  if (!Number.isInteger(channelId)) {
    return res.status(400).json({ error: 'Invalid channel id.' });
  }

  if (!body) {
    return res.status(400).json({ error: 'body is required.' });
  }

  if (body.length > 2000) {
    return res.status(400).json({ error: 'body must be <= 2000 chars.' });
  }

  const profile = await getSessionProfile(req.user.sessionId);
  const authorName = profile?.user_name || req.user.displayName;
  const authorColor = profile?.profile_color || req.user.color || DEFAULT_PROFILE_COLOR;
  const { rows } = await pool.query(
    `INSERT INTO messages (channel_id, author_name, author_color, body)
     VALUES ($1, $2, $3, $4)
     RETURNING id, channel_id, author_name, author_color, body, created_at`,
    [channelId, authorName, authorColor, body],
  );

  const message = rows[0];
  hub.broadcast('message.created', { message });

  res.status(201).json({ message });
}));

app.post('/api/voice/token', authMiddleware, asyncHandler(async (req, res) => {
  const roomName = typeof req.body?.roomName === 'string' ? req.body.roomName.trim() : '';
  if (!roomName) {
    return res.status(400).json({ error: 'roomName is required.' });
  }

  const at = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
    identity: req.user.sessionId,
    name: req.user.displayName,
    ttl: '10m',
  });

  at.addGrant({
    room: roomName,
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
  });

  res.json({
    livekitToken: await at.toJwt(),
    url: LIVEKIT_URL,
  });
}));

app.get('/api/voice/presence', authMiddleware, asyncHandler(async (req, res) => {
  const roomName = typeof req.query?.roomName === 'string' ? req.query.roomName.trim() : '';
  if (!roomName) {
    return res.status(400).json({ error: 'roomName is required.' });
  }

  let participants = [];
  try {
    participants = await roomService.listParticipants(roomName);
  } catch {
    participants = [];
  }
  const ids = participants.map((p) => p.identity);
  const colors = await getProfileColorsBySessionIds(ids);
  res.json({
    participants: participants.map((p) => ({
      identity: p.identity,
      name: p.name || p.identity,
      color: colors.get(p.identity) || DEFAULT_PROFILE_COLOR,
    })),
  });
}));

const server = createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  if (!req.url?.startsWith('/ws')) {
    socket.destroy();
    return;
  }

  const url = new URL(req.url, 'http://localhost');
  const token = url.searchParams.get('token');

  if (!token) {
    socket.destroy();
    return;
  }

  let decoded;
  try {
    decoded = jwt.verify(token, APP_JWT_SECRET);
  } catch {
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.user = {
      sessionId: decoded.sub,
      displayName: decoded.displayName,
      color: decoded.color || DEFAULT_PROFILE_COLOR,
    };
    wss.emit('connection', ws);
  });
});

wss.on('connection', (ws) => {
  const profilePromise = getSessionProfile(ws.user.sessionId);
  profilePromise
    .then((profile) => {
      if (profile?.profile_color) {
        ws.user.color = profile.profile_color;
      }
    })
    .catch(() => {})
    .finally(() => {
      hub.add(ws, ws.user);
      hub.send(ws, 'presence.update', { users: hub.listUsers() });
    });

  ws.on('message', (raw) => {
    try {
      const parsed = JSON.parse(raw.toString());
      if (parsed?.event === 'typing.start' || parsed?.event === 'typing.stop') {
        hub.broadcast('typing.update', {
          event: parsed.event,
          channelId: Number(parsed?.payload?.channelId || 0),
          user: ws.user,
        });
      }
    } catch {
      // Ignore malformed client payloads.
    }
  });

  ws.on('close', () => {
    hub.remove(ws);
  });
});

async function start() {
  await pool.query('SELECT 1');
  await ensureSchemaCompatibility();
  await ensureDefaultInvite(process.env.INVITE_TOKEN);
  server.listen(APP_PORT, () => {
    console.log(`api listening on ${APP_PORT}`);
  });
}

start().catch((error) => {
  console.error('Failed to start API:', error);
  process.exit(1);
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: 'Internal server error' });
});
