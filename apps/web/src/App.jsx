import { Room, RoomEvent } from 'livekit-client';
import { useEffect, useMemo, useRef, useState } from 'react';

const API_BASE = import.meta.env.VITE_API_BASE || '/api';
const WS_PATH = import.meta.env.VITE_WS_PATH || '/ws';

function wsUrl(token) {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${WS_PATH}?token=${encodeURIComponent(token)}`;
}

export function App() {
  const [appJwt, setAppJwt] = useState(() => localStorage.getItem('appJwt') || '');
  const [displayName, setDisplayName] = useState(() => localStorage.getItem('displayName') || '');
  const [myColor, setMyColor] = useState(() => localStorage.getItem('profileColor') || '#7aa2ff');
  const [inviteToken, setInviteToken] = useState('');
  const [channels, setChannels] = useState([]);
  const [selectedChannelId, setSelectedChannelId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [messageBody, setMessageBody] = useState('');
  const [presenceUsers, setPresenceUsers] = useState([]);
  const [typingUsers, setTypingUsers] = useState([]);
  const [voiceConnected, setVoiceConnected] = useState(false);
  const [voiceConnecting, setVoiceConnecting] = useState(false);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [voiceParticipants, setVoiceParticipants] = useState([]);
  const [voiceLobbyParticipants, setVoiceLobbyParticipants] = useState([]);
  const [colorSaving, setColorSaving] = useState(false);
  const [error, setError] = useState('');

  const wsRef = useRef(null);
  const roomRef = useRef(null);
  const selectedChannelRef = useRef(null);
  const displayNameRef = useRef(displayName);
  const messagesRef = useRef(null);
  const audioContainerRef = useRef(null);
  const remoteAudioElsRef = useRef(new Map());
  const typingActiveRef = useRef(false);
  const typingStopTimerRef = useRef(null);
  const typingCooldownTimersRef = useRef(new Map());

  const textChannel = useMemo(
    () => channels.find((c) => c.type === 'text' && (selectedChannelId ? c.id === selectedChannelId : true)) || null,
    [channels, selectedChannelId],
  );
  const voiceChannel = useMemo(() => channels.find((c) => c.type === 'voice') || null, [channels]);
  const groupedMessages = useMemo(() => {
    const groups = [];
    for (const msg of messages) {
      const last = groups[groups.length - 1];
      if (last && last.author_name === msg.author_name) {
        last.items.push(msg);
      } else {
        groups.push({
          author_name: msg.author_name,
          items: [msg],
        });
      }
    }
    return groups;
  }, [messages]);

  async function authInvite(evt) {
    evt.preventDefault();
    setError('');
    const res = await fetch(`${API_BASE}/auth/invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: inviteToken, displayName }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Failed to authenticate');
      return;
    }

    setAppJwt(data.appJwt);
    localStorage.setItem('appJwt', data.appJwt);
    localStorage.setItem('displayName', data.user.displayName);
    localStorage.setItem('profileColor', data.user.color || '#7aa2ff');
    setMyColor(data.user.color || '#7aa2ff');
  }

  async function fetchChannels(token) {
    const res = await fetch(`${API_BASE}/channels`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to load channels');
    setChannels(data.channels);
    const firstText = data.channels.find((c) => c.type === 'text');
    if (firstText) setSelectedChannelId(firstText.id);
  }

  async function fetchMessages(token, channelId) {
    const res = await fetch(`${API_BASE}/channels/${channelId}/messages`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to load messages');
    setMessages(data.messages);
  }

  async function fetchVoicePresence(token, roomName) {
    if (!roomName) {
      setVoiceLobbyParticipants([]);
      return;
    }
    const params = new URLSearchParams({ roomName });
    const res = await fetch(`${API_BASE}/voice/presence?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to load voice presence');
    setVoiceLobbyParticipants(data.participants || []);
  }

  async function fetchProfile(token) {
    const res = await fetch(`${API_BASE}/profile`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to load profile');
    setDisplayName(data.profile.displayName || '');
    setMyColor(data.profile.color || '#7aa2ff');
    localStorage.setItem('displayName', data.profile.displayName || '');
    localStorage.setItem('profileColor', data.profile.color || '#7aa2ff');
  }

  async function saveColor() {
    if (!appJwt) return;
    setColorSaving(true);
    setError('');
    try {
      const res = await fetch(`${API_BASE}/profile/color`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${appJwt}`,
        },
        body: JSON.stringify({ color: myColor }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update color');
      const color = data.profile?.color || myColor;
      setMyColor(color);
      localStorage.setItem('profileColor', color);
      await fetchVoicePresence(appJwt, voiceChannel?.name || '');
    } catch (err) {
      setError(err.message || 'Failed to update color');
    } finally {
      setColorSaving(false);
    }
  }

  async function sendMessage(evt) {
    evt.preventDefault();
    if (!messageBody.trim() || !textChannel) return;

    const res = await fetch(`${API_BASE}/channels/${textChannel.id}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${appJwt}`,
      },
      body: JSON.stringify({ body: messageBody }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Failed to send message');
      return;
    }
    stopTypingNow();
    setMessageBody('');
  }

  function connectWs(token) {
    if (wsRef.current) wsRef.current.close();
    const ws = new WebSocket(wsUrl(token));
    wsRef.current = ws;

    ws.onopen = () => {
      setError('');
    };

    ws.onmessage = (evt) => {
      const msg = JSON.parse(evt.data);
      if (msg.event === 'presence.update') {
        setPresenceUsers(msg.payload.users || []);
      }
      if (msg.event === 'message.created') {
        const message = msg.payload?.message;
        if (message && Number(message.channel_id) === Number(selectedChannelRef.current)) {
          setMessages((prev) => [...prev, message]);
        }
      }
      if (msg.event === 'typing.update') {
        const user = msg.payload?.user?.displayName;
        const channelId = Number(msg.payload?.channelId);
        if (!user || channelId !== Number(selectedChannelRef.current) || user === displayNameRef.current) return;
        const existingTimer = typingCooldownTimersRef.current.get(user);
        if (existingTimer) clearTimeout(existingTimer);
        const timer = setTimeout(() => {
          setTypingUsers((prev) => prev.filter((u) => u !== user));
          typingCooldownTimersRef.current.delete(user);
        }, 3000);
        typingCooldownTimersRef.current.set(user, timer);
        if (msg.payload.event === 'typing.start') {
          setTypingUsers((prev) => [...new Set([...prev, user])]);
        } else {
          // Leave indicator visible briefly after stop for smoother UX.
        }
      }
    };

    ws.onclose = () => {
      setPresenceUsers([]);
    };
  }

  function sendTyping(started) {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !textChannel) return;
    ws.send(
      JSON.stringify({
        event: started ? 'typing.start' : 'typing.stop',
        payload: { channelId: textChannel.id },
      }),
    );
  }

  function stopTypingNow() {
    if (typingStopTimerRef.current) {
      clearTimeout(typingStopTimerRef.current);
      typingStopTimerRef.current = null;
    }
    if (typingActiveRef.current) {
      sendTyping(false);
      typingActiveRef.current = false;
    }
  }

  function registerTypingActivity(value) {
    const text = String(value || '');
    if (!text.trim()) {
      stopTypingNow();
      return;
    }
    // Emit start on each key activity so remote clients can refresh indicator timers.
    sendTyping(true);
    typingActiveRef.current = true;
    if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
    typingStopTimerRef.current = setTimeout(() => {
      sendTyping(false);
      typingActiveRef.current = false;
      typingStopTimerRef.current = null;
    }, 2500);
  }

  async function joinVoice() {
    if (!voiceChannel || voiceConnected || voiceConnecting || roomRef.current) return;
    setError('');
    setVoiceConnecting(true);
    try {
      const tokenRes = await fetch(`${API_BASE}/voice/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${appJwt}`,
        },
        body: JSON.stringify({ roomName: voiceChannel.name }),
      });

      const tokenData = await tokenRes.json();
      if (!tokenRes.ok) {
        setError(tokenData.error || 'Failed to create voice token');
        return;
      }

      const room = new Room();
      roomRef.current = room;
      const syncVoiceParticipants = () => {
        setVoiceParticipants(Array.from(room.remoteParticipants.values()).map((p) => p.name || p.identity));
      };
      const ensureAudioForTrack = (track, participant) => {
        if (track.kind !== 'audio') return;
        const mediaEl = track.attach();
        mediaEl.autoplay = true;
        mediaEl.playsInline = true;
        const key = `${participant.identity}:${track.sid}`;
        remoteAudioElsRef.current.set(key, mediaEl);
        audioContainerRef.current?.appendChild(mediaEl);
        mediaEl.play?.().catch(() => {});
      };
      const removeAudioForTrack = (track, participant) => {
        if (track.kind !== 'audio') return;
        track.detach();
        const key = `${participant.identity}:${track.sid}`;
        const audioEl = remoteAudioElsRef.current.get(key);
        if (audioEl && audioEl.parentNode) {
          audioEl.parentNode.removeChild(audioEl);
        }
        remoteAudioElsRef.current.delete(key);
      };

      room.on(RoomEvent.ParticipantConnected, () => {
        syncVoiceParticipants();
      });

      room.on(RoomEvent.ParticipantDisconnected, () => {
        syncVoiceParticipants();
      });

      room.on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
        ensureAudioForTrack(track, participant);
      });

      room.on(RoomEvent.TrackUnsubscribed, (track, _publication, participant) => {
        removeAudioForTrack(track, participant);
      });

      room.on(RoomEvent.Disconnected, () => {
        remoteAudioElsRef.current.forEach((audioEl) => {
          if (audioEl.parentNode) audioEl.parentNode.removeChild(audioEl);
        });
        remoteAudioElsRef.current.clear();
        setVoiceConnecting(false);
        setVoiceConnected(false);
        setVoiceParticipants([]);
        setVoiceMuted(false);
      });

      await room.connect(tokenData.url, tokenData.livekitToken);
      await room.localParticipant.setMicrophoneEnabled(true);
      setVoiceConnecting(false);
      setVoiceConnected(true);
      syncVoiceParticipants();
      Array.from(room.remoteParticipants.values()).forEach((participant) => {
        participant.trackPublications.forEach((publication) => {
          if (publication.track && publication.track.kind === 'audio') {
            ensureAudioForTrack(publication.track, participant);
          }
        });
      });
      fetchVoicePresence(appJwt, voiceChannel.name).catch(() => {});
    } catch (err) {
      const msg = String(err?.message || 'Voice connection failed');
      setError(msg.includes('pc not found') ? 'Voice reconnect failed. Please click Join Voice again.' : msg);
      roomRef.current?.disconnect();
      roomRef.current = null;
      setVoiceConnecting(false);
      setVoiceConnected(false);
      setVoiceParticipants([]);
      setVoiceMuted(false);
    }
  }

  async function leaveVoice() {
    const room = roomRef.current;
    if (!room) return;
    await room.disconnect();
    roomRef.current = null;
    remoteAudioElsRef.current.forEach((audioEl) => {
      if (audioEl.parentNode) audioEl.parentNode.removeChild(audioEl);
    });
    remoteAudioElsRef.current.clear();
    setVoiceConnected(false);
    setVoiceParticipants([]);
    setVoiceMuted(false);
    if (voiceChannel) {
      fetchVoicePresence(appJwt, voiceChannel.name).catch(() => {});
    }
  }

  async function toggleMute() {
    const room = roomRef.current;
    if (!room) return;
    const next = !voiceMuted;
    await room.localParticipant.setMicrophoneEnabled(!next);
    setVoiceMuted(next);
  }

  function logout() {
    localStorage.removeItem('appJwt');
    localStorage.removeItem('displayName');
    localStorage.removeItem('profileColor');
    setAppJwt('');
    setDisplayName('');
    setMyColor('#7aa2ff');
    setInviteToken('');
    setMessages([]);
    setChannels([]);
    setPresenceUsers([]);
    wsRef.current?.close();
    leaveVoice();
  }

  useEffect(() => {
    if (!appJwt) return;

    Promise.all([fetchProfile(appJwt), fetchChannels(appJwt)])
      .then(() => connectWs(appJwt))
      .catch((err) => {
        setError(err.message);
        setAppJwt('');
      });
  }, [appJwt]);

  useEffect(() => {
    selectedChannelRef.current = selectedChannelId;
  }, [selectedChannelId]);

  useEffect(() => {
    if (!appJwt || !selectedChannelId) return;
    stopTypingNow();
    fetchMessages(appJwt, selectedChannelId).catch((err) => setError(err.message));
    setTypingUsers([]);
  }, [appJwt, selectedChannelId]);

  useEffect(() => {
    if (!appJwt || !voiceChannel) return;
    let stopped = false;
    const poll = async () => {
      if (stopped) return;
      try {
        await fetchVoicePresence(appJwt, voiceChannel.name);
      } catch {
        // Keep polling even if a request fails.
      }
    };

    poll();
    const timer = setInterval(poll, 3000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [appJwt, voiceChannel]);

  useEffect(() => {
    const el = messagesRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, selectedChannelId]);

  useEffect(() => {
    displayNameRef.current = displayName;
  }, [displayName]);

  useEffect(() => {
    return () => {
      stopTypingNow();
      typingCooldownTimersRef.current.forEach((timer) => clearTimeout(timer));
      typingCooldownTimersRef.current.clear();
      wsRef.current?.close();
      leaveVoice();
    };
  }, []);

  if (!appJwt) {
    return (
      <div className="auth-wrap">
        <form className="auth-card" onSubmit={authInvite}>
          <h1>Dickcord</h1>
          <p>Invite-only MVP chat.</p>
          <label>
            Display name
            <input value={displayName} maxLength={32} onChange={(e) => setDisplayName(e.target.value)} required />
          </label>
          <label>
            Invite token
            <input value={inviteToken} onChange={(e) => setInviteToken(e.target.value)} required />
          </label>
          {error ? <div className="error">{error}</div> : null}
          <button type="submit">Join</button>
        </form>
      </div>
    );
  }

  return (
    <div className="layout">
      <aside className="sidebar">
        <h2>Channels</h2>
        <div className="section-title">Text</div>
        {channels
          .filter((c) => c.type === 'text')
          .map((channel) => (
            <button
              key={channel.id}
              className={Number(selectedChannelId) === Number(channel.id) ? 'channel active' : 'channel'}
              onClick={() => setSelectedChannelId(channel.id)}
            >
              # {channel.name}
            </button>
          ))}
        <div className="section-title">Voice</div>
        {voiceChannel ? <div className="channel">🔊 {voiceChannel.name}</div> : null}
        <div className="voice-controls">
          {!voiceConnected ? (
            <button onClick={joinVoice} disabled={voiceConnecting}>
              {voiceConnecting ? 'Connecting...' : 'Join Voice'}
            </button>
          ) : (
            <>
              <button onClick={toggleMute}>{voiceMuted ? 'Unmute' : 'Mute'}</button>
              <button onClick={leaveVoice}>Leave</button>
            </>
          )}
        </div>
      </aside>

      <main className="chat">
        <header className="chat-header">
          <strong># {textChannel?.name || 'general'}</strong>
          <div className="whoami">
            <span style={{ color: myColor }}>{displayName}</span>
            <input
              type="color"
              value={myColor}
              onChange={(e) => setMyColor(e.target.value)}
              aria-label="Username color"
              title="Username color"
            />
            <button onClick={saveColor} disabled={colorSaving}>
              {colorSaving ? 'Saving...' : 'Save Color'}
            </button>
            <button onClick={logout}>Log out</button>
          </div>
        </header>

        <section className="messages" ref={messagesRef}>
          {groupedMessages.map((group) => (
            <article className="message" key={`${group.author_name}-${group.items[0].id}`}>
              <div className="meta">
                <strong style={{ color: group.items[0].author_color || '#7aa2ff' }}>{group.author_name}</strong>
              </div>
              <div className="message-group">
                {group.items.map((msg) => (
                  <div className="message-row" key={msg.id}>
                    <p>{msg.body}</p>
                    <span>{new Date(msg.created_at).toLocaleTimeString()}</span>
                  </div>
                ))}
              </div>
            </article>
          ))}
        </section>

        {error ? <div className="error inline-error">{error}</div> : null}

        <form className="composer" onSubmit={sendMessage}>
          {typingUsers.length ? <div className="typing">{typingUsers.join(', ')} typing...</div> : null}
          <input
            value={messageBody}
            onChange={(e) => {
              setMessageBody(e.target.value);
              registerTypingActivity(e.target.value);
            }}
            onBlur={() => stopTypingNow()}
            placeholder="Message #general"
          />
          <button type="submit">Send</button>
        </form>
      </main>

      <aside className="presence">
        <h3>Online</h3>
        {presenceUsers.map((user) => (
          <div key={user.sessionId} style={{ color: user.color || '#7aa2ff' }}>
            {user.displayName}
          </div>
        ))}

        <h3>In Voice</h3>
        {voiceLobbyParticipants.map((p) => (
          <div key={p.identity} style={{ color: p.color || '#7aa2ff' }}>
            {p.name}
          </div>
        ))}
      </aside>
      <div ref={audioContainerRef} style={{ display: 'none' }} />
    </div>
  );
}
