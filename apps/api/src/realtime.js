export class RealtimeHub {
  constructor() {
    this.connections = new Map();
  }

  add(ws, user) {
    this.connections.set(ws, user);
    this.broadcastPresence();
  }

  remove(ws) {
    this.connections.delete(ws);
    this.broadcastPresence();
  }

  listUsers() {
    const seen = new Set();
    const users = [];
    for (const user of this.connections.values()) {
      if (!seen.has(user.sessionId)) {
        seen.add(user.sessionId);
        users.push({
          displayName: user.displayName,
          sessionId: user.sessionId,
          color: user.color,
        });
      }
    }
    return users;
  }

  updateUser(sessionId, update) {
    for (const [ws, user] of this.connections.entries()) {
      if (user.sessionId === sessionId) {
        this.connections.set(ws, { ...user, ...update });
      }
    }
    this.broadcastPresence();
  }

  send(ws, event, payload) {
    if (ws.readyState !== 1) return;
    ws.send(JSON.stringify({ event, payload }));
  }

  broadcast(event, payload) {
    for (const ws of this.connections.keys()) {
      this.send(ws, event, payload);
    }
  }

  broadcastPresence() {
    this.broadcast('presence.update', { users: this.listUsers() });
  }
}
