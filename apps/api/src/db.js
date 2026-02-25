import crypto from 'crypto';
import { Pool } from 'pg';
import { v4 as uuidv4 } from 'uuid';

export const DEFAULT_PROFILE_COLOR = '#7aa2ff';

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function ensureDefaultInvite(rawToken) {
  if (!rawToken) return;
  const tokenHash = hashToken(rawToken);
  await pool.query(
    `INSERT INTO invites (token_hash, max_uses)
     VALUES ($1, NULL)
     ON CONFLICT (token_hash) DO NOTHING`,
    [tokenHash],
  );
}

export async function validateAndConsumeInvite(rawToken) {
  const tokenHash = hashToken(rawToken);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT id, token_hash, expires_at, max_uses, uses, revoked
       FROM invites
       WHERE token_hash = $1
       FOR UPDATE`,
      [tokenHash],
    );

    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'Invalid invite token.' };
    }

    const invite = rows[0];
    if (invite.revoked) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'Invite is revoked.' };
    }

    if (invite.expires_at && new Date(invite.expires_at) < new Date()) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'Invite is expired.' };
    }

    if (invite.max_uses !== null && invite.uses >= invite.max_uses) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'Invite usage limit reached.' };
    }

    await client.query('UPDATE invites SET uses = uses + 1 WHERE id = $1', [invite.id]);
    await client.query('COMMIT');

    return { ok: true };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function createSession(userName) {
  const id = uuidv4();
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 7);
  await pool.query(
    `INSERT INTO sessions (id, user_name, expires_at, profile_color)
     VALUES ($1, $2, $3, $4)`,
    [id, userName, expiresAt, DEFAULT_PROFILE_COLOR],
  );

  return { id, expiresAt, color: DEFAULT_PROFILE_COLOR };
}

export async function ensureSchemaCompatibility() {
  await pool.query(`
    ALTER TABLE sessions
    ADD COLUMN IF NOT EXISTS profile_color TEXT NOT NULL DEFAULT '#7aa2ff'
  `);
  await pool.query(`
    ALTER TABLE messages
    ADD COLUMN IF NOT EXISTS author_color TEXT NOT NULL DEFAULT '#7aa2ff'
  `);
}

export async function getSessionProfile(sessionId) {
  const { rows } = await pool.query(
    `SELECT id::text AS id, user_name, profile_color
     FROM sessions
     WHERE id = $1`,
    [sessionId],
  );
  if (!rows.length) return null;
  return rows[0];
}

export async function updateSessionProfileColor(sessionId, color) {
  const { rows } = await pool.query(
    `UPDATE sessions
     SET profile_color = $2
     WHERE id = $1
     RETURNING id::text AS id, user_name, profile_color`,
    [sessionId, color],
  );
  if (!rows.length) return null;
  return rows[0];
}

export async function getProfileColorsBySessionIds(sessionIds) {
  if (!sessionIds.length) return new Map();
  const { rows } = await pool.query(
    `SELECT id::text AS id, profile_color
     FROM sessions
     WHERE id::text = ANY($1::text[])`,
    [sessionIds],
  );
  const map = new Map();
  rows.forEach((row) => {
    map.set(row.id, row.profile_color || DEFAULT_PROFILE_COLOR);
  });
  return map;
}
