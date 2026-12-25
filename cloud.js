/* Swarm cloud transport — talks to Supabase directly, no relay or laptop needed.
 *
 * Speaks the same protocol as the Android app (supabase/schema.sql):
 *   - anonymous sign-in + refresh-token grant (/auth/v1/signup, /auth/v1/token)
 *   - PostgREST RPCs (/rest/v1/rpc/swarm_*) for rooms, messages, read receipts and last seen
 *   - Storage uploads into the public `media` bucket (/storage/v1/object/media/<CODE>/<file>)
 *   - Realtime (Phoenix v1 websocket): one private channel `room:<CODE>` carrying postgres_changes
 *     (messages + members), broadcast (typing, read) and presence (online bees).
 *
 * Only the publishable / anon key is used here. It is a public client key.
 * Loaded before app.js; exposes window.SwarmCloudTransport(config).
 */
(() => {
  'use strict';

  const AUTH_KEY = 'swarm.cloud.auth.v1';
  const AUTH_MARGIN_MS = 60000;
  const HEARTBEAT_MS = 25000;
  const REQUEST_TIMEOUT_MS = 30000;
  const UPLOAD_TIMEOUT_MS = 90000;
  const MAX_UPLOAD = 8 * 1024 * 1024;
  const MAX_CLIP_UPLOAD = 16 * 1024 * 1024; // 5-second clips and voice notes
  const RECONNECT_DELAYS_MS = [600, 1500, 3000, 6000, 10000];
  const IMAGE_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif' };
  const VIDEO_EXT = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };
  const AUDIO_EXT = {
    'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/m4a': 'm4a', 'audio/x-m4a': 'm4a',
    'audio/aac': 'aac', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg',
  };

  /** "audio/webm;codecs=opus" -> "audio/webm" (the server stores plain types). */
  function baseMime(value) {
    return String(value || '').split(';')[0].trim().toLowerCase();
  }

  /** Whole milliseconds in [0, max]; 0 when missing or not a number. */
  function clipLength(value, max) {
    const n = Number(value);
    if (!isFinite(n) || n <= 0) return 0;
    return Math.min(max, Math.round(n));
  }

  function cloudError(message, status = 0) {
    const e = new Error(message);
    e.status = status;
    return e;
  }

  function randomId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function withTimeout(promise, ms, message) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(cloudError(message, 0)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  function dataUrlToBlob(dataUrl, fallbackMime) {
    const s = String(dataUrl || '');
    const comma = s.indexOf(',');
    if (comma < 0 || !/^data:/i.test(s)) return null;
    const meta = s.slice(5, comma).split(';');
    const mime = meta[0] || fallbackMime || 'application/octet-stream';
    const isBase64 = meta.some((p) => p.toLowerCase() === 'base64');
    try {
      if (!isBase64) return new Blob([decodeURIComponent(s.slice(comma + 1))], { type: mime });
      const bin = atob(s.slice(comma + 1));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    } catch { return null; }
  }

  window.SwarmCloudTransport = function createCloudTransport(config) {
    const base = String((config && config.url) || '').trim().replace(/\/+$/, '');
    const anonKey = String((config && config.key) || '').trim();

    // -----------------------------------------------------------------------
    // HTTP plumbing
    // -----------------------------------------------------------------------

    /** fetch wrapper: never throws, always resolves to { status, ok, json, text }. Status 0 = network/timeout. */
    async function http(url, opts = {}) {
      const {
        method = 'GET', token = anonKey, body, headers = {},
        timeoutMs = REQUEST_TIMEOUT_MS, keepalive = false,
      } = opts;
      const h = { apikey: anonKey, ...headers };
      if (token) h.Authorization = `Bearer ${token}`;
      let payload = body;
      if (body !== undefined && !(body instanceof Blob) && typeof body !== 'string') {
        if (!h['Content-Type']) h['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      const ctrl = timeoutMs > 0 && typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
      let res;
      try {
        res = await fetch(url, {
          method, headers: h, body: payload, keepalive,
          signal: ctrl ? ctrl.signal : undefined,
        });
      } catch {
        return { status: 0, ok: false, json: null, text: '' };
      } finally {
        if (timer) clearTimeout(timer);
      }
      let text = '';
      try { text = await res.text(); } catch { /* body unreadable */ }
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
      return { status: res.status, ok: res.ok, json, text };
    }

    /** Turns a failed API response into a user-readable Error (SQL raise messages are already friendly). */
    function apiError(r) {
      const json = r.json;
      const rawMessage = (json && (json.message || json.error_description || json.error || json.msg)) || '';
      const code = (json && json.code) || '';
      const text = rawMessage || r.text || '';
      if (r.status === 0) return cloudError("Couldn't reach Swarm cloud. Check your internet and try again.", 0);
      if (r.status === 429) return cloudError('Too many tries right now. Wait a minute and try again.', 429);
      if (r.status === 401) return cloudError(rawMessage || 'Your session expired.', 401);
      const missingSchema = /could not find the function|relation .* does not exist/i.test(text);
      if (code === 'PGRST202' || code === '42883' || code === '42P01' || code === 'PGRST205' || missingSchema) {
        return cloudError("Swarm cloud isn't set up yet. Run supabase/schema.sql in the Supabase SQL editor, then try again.", 503);
      }
      if (r.status === 403 || code === '42501' || /permission denied/i.test(text)) {
        return cloudError('Swarm cloud refused that. Make sure the latest supabase/schema.sql was run in Supabase.', 403);
      }
      return cloudError(rawMessage || `Swarm cloud answered ${r.status}.`, r.status);
    }

    // -----------------------------------------------------------------------
    // Anonymous auth (one anonymous user per browser, kept in localStorage)
    // -----------------------------------------------------------------------

    let authInFlight = null;

    function readAuth() {
      try {
        const raw = localStorage.getItem(AUTH_KEY);
        if (!raw) return null;
        const a = JSON.parse(raw);
        if (!a || a.url !== base || !a.accessToken) return null;
        return a;
      } catch { return null; }
    }

    function saveAuth(a) {
      try {
        localStorage.setItem(AUTH_KEY, JSON.stringify({
          url: base, accessToken: a.accessToken, refreshToken: a.refreshToken || '',
          expiresAt: a.expiresAt || 0, userId: a.userId || '',
        }));
      } catch { /* storage might be blocked; the session just won't survive a reload */ }
      return a;
    }

    function authError(r) {
      const json = r.json || {};
      const code = json.error_code || json.code || '';
      const msg = json.msg || json.message || json.error_description || '';
      if (code === 'anonymous_provider_disabled' || /anonymous sign-ins are disabled/i.test(msg)) {
        return cloudError('Swarm cloud sign-in is switched off. In Supabase, open Authentication → Sign In / Providers and turn on Anonymous sign-ins.', 503);
      }
      if (r.status === 429) return cloudError('Too many tries right now. Wait a minute and try again.', 429);
      if (r.status === 0) return cloudError("Couldn't reach Swarm cloud. Check your internet and try again.", 0);
      return cloudError(`Swarm cloud sign-in failed (${r.status}). Try again in a moment.`, r.status || 502);
    }

    function parseAuth(json) {
      const body = (json && json.session) || json || {};
      const accessToken = body.access_token || '';
      const refreshToken = body.refresh_token || '';
      const userId = (body.user && body.user.id) || '';
      if (!accessToken) throw cloudError('Swarm cloud sent an unexpected sign-in reply. Try again in a moment.', 502);
      const now = Date.now();
      const expSec = Number(body.expires_at) || 0;
      const expIn = Number(body.expires_in) || 0;
      const expiresAt = expSec > 0 ? expSec * 1000 : (expIn > 0 ? now + expIn * 1000 : now + 3600000);
      const prev = readAuth();
      return saveAuth({
        accessToken, refreshToken, expiresAt,
        userId: userId || (prev && prev.userId) || '',
      });
    }

    async function requestAnonSignIn() {
      const r = await http(`${base}/auth/v1/signup`, { method: 'POST', body: { data: {}, gotrue_meta_security: {} } });
      if (!r.ok) throw authError(r);
      return parseAuth(r.json);
    }

    async function requestRefresh(refreshToken) {
      const r = await http(`${base}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST', body: { refresh_token: refreshToken },
      });
      if (!r.ok) throw authError(r);
      return parseAuth(r.json);
    }

    // A rejected refresh token means this browser can't get its old seat back -> start a fresh
    // anonymous user. Network trouble is passed through instead (never silently create a new user).
    const rejectable = (e) => !!(e && [400, 401, 403, 422].includes(e.status));

    async function currentAuthUnlocked() {
      const now = Date.now();
      const a = readAuth();
      if (a && (a.expiresAt || 0) - now > AUTH_MARGIN_MS) return a;
      if (a && a.refreshToken) {
        try { return await requestRefresh(a.refreshToken); } catch (e) { if (!rejectable(e)) throw e; }
      }
      return requestAnonSignIn();
    }

    /** One sign-in at a time: two parallel anonymous sign-ups would create two users and lose the first. */
    function currentAuth() {
      if (authInFlight) return authInFlight;
      authInFlight = currentAuthUnlocked().finally(() => { authInFlight = null; });
      return authInFlight;
    }

    /** Called after an RPC got a 401 for [rejectedAccess]: refreshes once, even with races. */
    function refreshAfterRejected(rejectedAccess) {
      if (authInFlight) return authInFlight;
      authInFlight = (async () => {
        const now = Date.now();
        const a = readAuth();
        if (a && a.accessToken && a.accessToken !== rejectedAccess && (a.expiresAt || 0) - now > AUTH_MARGIN_MS) return a;
        if (a && a.refreshToken) {
          try { return await requestRefresh(a.refreshToken); } catch (e) { if (!rejectable(e)) throw e; }
        }
        return requestAnonSignIn();
      })().finally(() => { authInFlight = null; });
      return authInFlight;
    }

    // -----------------------------------------------------------------------
    // PostgREST
    // -----------------------------------------------------------------------

    async function rpc(fn, args, { anon = false } = {}) {
      const post = (token) => http(`${base}/rest/v1/rpc/${fn}`, {
        method: 'POST', token, body: args, headers: { Accept: 'application/json' },
      });
      let token = anon ? anonKey : (await currentAuth()).accessToken;
      let r = await post(token);
      if (r.status === 401 && !anon) {
        const fresh = await refreshAfterRejected(token);
        token = fresh.accessToken;
        r = await post(token);
        if (r.status === 401) throw cloudError('Your session expired. Rejoin the swarm to continue.', 401);
      }
      if (!r.ok) throw apiError(r);
      if (r.json === null || typeof r.json !== 'object') throw cloudError('Swarm cloud sent an unexpected reply.', 502);
      return r.json;
    }

    async function restArray(pathAndQuery) {
      const r = await http(`${base}/rest/v1/${pathAndQuery}`, { headers: { Accept: 'application/json' } });
      if (!r.ok) throw apiError(r);
      if (!Array.isArray(r.json)) throw cloudError('Swarm cloud sent an unexpected reply.', 502);
      return r.json;
    }

    /** Stored file URLs are relative to the project (storage/v1/object/public/...); pages need absolute ones. */
    function absUrl(u) {
      if (!u) return u;
      if (/^https?:\/\//i.test(u)) return u;
      return `${base}/${String(u).replace(/^\/+/, '')}`;
    }

    function normalizeMessage(m) {
      if (!m || typeof m !== 'object') return m;
      return { ...m, url: m.url ? absUrl(m.url) : m.url };
    }

    // -----------------------------------------------------------------------
    // Transport methods
    // -----------------------------------------------------------------------

    async function preview(code) {
      return rpc('swarm_get_preview', { p_code: code }, { anon: true });
    }

    async function createRoom(hostName, roomName, kind) {
      const args = { p_host_name: hostName, p_room_name: roomName || null };
      if (kind) args.p_kind = kind; // 'duo' (default on the server) or 'group'
      const data = await rpc('swarm_create_room', args);
      if (!data || !data.room || !data.member) throw cloudError('Swarm cloud sent an unexpected reply.', 502);
      return { room: data.room, member: data.member, token: '' };
    }

    async function joinRoom(code, name) {
      const data = await rpc('swarm_join_room', { p_code: code, p_name: name || null });
      if (!data || !data.room || !data.member) throw cloudError('Swarm cloud sent an unexpected reply.', 502);
      return { room: data.room, member: data.member, token: '' };
    }

    /** Re-enter a stored swarm. 400 from the RPC ("not in this swarm" / "no swarm") becomes a 401 = stale session. */
    async function resume(session) {
      let data;
      try {
        data = await rpc('swarm_get_state', { p_code: session.code });
      } catch (e) {
        if (e && e.status === 400) throw cloudError(e.message, 401);
        throw e;
      }
      if (!data || !data.room || !data.member) throw cloudError('Swarm cloud sent an unexpected reply.', 502);
      if (session.memberId && data.member.id !== session.memberId) {
        // This browser's anonymous user is a different member of that swarm now (e.g. storage was partly cleared).
        throw cloudError('You are not in this swarm.', 401);
      }
      return { room: data.room, member: data.member };
    }

    async function getState(code) {
      try {
        return await rpc('swarm_get_state', { p_code: code });
      } catch (e) {
        if (e && e.status === 400) throw cloudError(e.message, 401);
        throw e;
      }
    }

    async function getChat(code) {
      let data;
      try {
        data = await rpc('swarm_get_chat', { p_code: code });
      } catch (e) {
        if (e && e.status === 400) throw cloudError(e.message, 401);
        throw e;
      }
      if (!data || !data.room || !data.member || !Array.isArray(data.messages)) {
        throw cloudError('Swarm cloud sent an unexpected reply.', 502);
      }
      return { room: data.room, member: data.member, messages: data.messages.map(normalizeMessage) };
    }

    async function loadGifs() {
      const rows = await restArray('gifs?select=id,url,label,alt,width,height,sort&order=sort.asc');
      return rows.map((g) => ({
        id: g.id, url: absUrl(g.url), label: g.label, alt: g.alt, width: g.width, height: g.height,
      }));
    }

    function finishAck(ack) {
      if (!ack || ack.ok !== true || !ack.message || !ack.message.id) {
        throw cloudError((ack && ack.error) || 'Message not sent.', 400);
      }
      return { ok: true, message: normalizeMessage(ack.message) };
    }

    async function sendText(code, text, clientId) {
      const ack = await withTimeout(
        rpc('swarm_send_message', { p_code: code, p_payload: { type: 'text', text, clientId } }),
        15000, 'That took too long to send.',
      );
      return finishAck(ack);
    }

    async function sendGif(code, gif, clientId) {
      const ack = await withTimeout(
        rpc('swarm_send_message', { p_code: code, p_payload: { type: 'gif', gifId: gif.id, clientId } }),
        15000, 'That GIF did not send. Try again?',
      );
      return finishAck(ack);
    }

    async function uploadMedia(path, blob, mime) {
      const url = `${base}/storage/v1/object/media/${path}`;
      const post = (token) => http(url, {
        method: 'POST', token, body: blob,
        headers: { 'Content-Type': mime, 'x-upsert': 'false', 'Cache-Control': '3600', Accept: 'application/json' },
        timeoutMs: UPLOAD_TIMEOUT_MS,
      });
      let token = (await currentAuth()).accessToken;
      let r = await post(token);
      if (r.status === 401) {
        const fresh = await refreshAfterRejected(token);
        r = await post(fresh.accessToken);
      }
      if (r.ok) return;
      if (r.status === 0) throw cloudError("Couldn't reach Swarm cloud. Check your internet and try again.", 0);
      if (r.status === 413) throw cloudError('That file is over the upload limit. Pick a smaller one?', 413);
      const msg = (r.json && (r.json.message || r.json.error)) || '';
      if (r.status === 403 || /row[- ]level security/i.test(msg)) {
        throw cloudError("Swarm cloud wouldn't take that file. Make sure the latest supabase/schema.sql was run in Supabase.", 403);
      }
      throw cloudError(msg || 'That upload did not finish. Try again?', r.status);
    }

    async function sendImage(code, attachment, caption, clientId) {
      const mime = String(attachment.mime || '').toLowerCase();
      const ext = IMAGE_EXT[mime];
      if (!ext) throw cloudError('Send a JPG, PNG, GIF, WebP or AVIF.', 400);
      const blob = dataUrlToBlob(attachment.dataUrl, mime);
      if (!blob || !blob.size) throw cloudError('That file did not come through. Pick it again?', 400);
      if (blob.size > MAX_UPLOAD) throw cloudError('That file is over 8 MB. Pick a smaller one?', 413);
      const fileName = `${code.toLowerCase()}-${randomId()}.${ext}`;
      const path = `${code}/${fileName}`;
      await withTimeout(uploadMedia(path, blob, mime), UPLOAD_TIMEOUT_MS + 5000, 'That upload took too long. Try again?');
      const ack = await withTimeout(rpc('swarm_send_message', {
        p_code: code,
        p_payload: {
          type: 'image', url: `storage/v1/object/public/media/${path}`, mime,
          width: attachment.width || 0, height: attachment.height || 0,
          name: attachment.name || 'photo', text: caption || '', clientId,
        },
      }), 20000, 'That upload took too long. Try again?');
      return finishAck(ack);
    }

    /**
     * Uploads a recorded 5-second video clip and sends it as a "video" message.
     * clip: { blob, mime, name, durationMs, width, height, caption }. Recorded clips only — no gallery picks.
     */
    async function sendVideo(code, clip, clientId) {
      const mime = baseMime(clip && clip.mime);
      const ext = VIDEO_EXT[mime];
      if (!ext) throw cloudError('Send a clip as MP4, WebM or MOV.', 400);
      const blob = clip && clip.blob instanceof Blob ? clip.blob : null;
      if (!blob || !blob.size) throw cloudError("That clip came out empty. Record it again?", 400);
      if (blob.size > MAX_CLIP_UPLOAD) throw cloudError('That clip is over 16 MB. Try recording a shorter one.', 413);
      const durationMs = clipLength(clip.durationMs, 5500);
      if (durationMs <= 0) throw cloudError("That clip is missing its length. Record it again?", 400);
      const fileName = `${code.toLowerCase()}-${randomId()}.${ext}`;
      const path = `${code}/${fileName}`;
      await withTimeout(uploadMedia(path, blob, mime), UPLOAD_TIMEOUT_MS + 5000, 'That clip took too long to upload. Try again?');
      const ack = await withTimeout(rpc('swarm_send_message', {
        p_code: code,
        p_payload: {
          type: 'video', url: `storage/v1/object/public/media/${path}`, mime,
          width: Math.max(0, Math.round(Number(clip.width) || 0)),
          height: Math.max(0, Math.round(Number(clip.height) || 0)),
          durationMs, name: clip.name || 'video clip', text: clip.caption || '', clientId,
        },
      }), 20000, 'That clip took too long to send. Try again?');
      return finishAck(ack);
    }

    /**
     * Uploads a recorded voice note and sends it as an "audio" message.
     * note: { blob, mime, durationMs }. No caption: the bubble is just the recording and its length.
     */
    async function sendAudio(code, note, clientId) {
      const mime = baseMime(note && note.mime);
      const ext = AUDIO_EXT[mime];
      if (!ext) throw cloudError('Voice notes are not supported in this browser.', 400);
      const blob = note && note.blob instanceof Blob ? note.blob : null;
      if (!blob || !blob.size) throw cloudError("That voice note came out empty. Record it again?", 400);
      if (blob.size > MAX_CLIP_UPLOAD) throw cloudError('That voice note is over 16 MB. Try a shorter one.', 413);
      const durationMs = clipLength(note.durationMs, 60000);
      if (durationMs <= 0) throw cloudError("That voice note is missing its length. Record it again?", 400);
      const fileName = `${code.toLowerCase()}-${randomId()}.${ext}`;
      const path = `${code}/${fileName}`;
      await withTimeout(uploadMedia(path, blob, mime), UPLOAD_TIMEOUT_MS + 5000, 'That voice note took too long to upload. Try again?');
      const ack = await withTimeout(rpc('swarm_send_message', {
        p_code: code,
        p_payload: {
          type: 'audio', url: `storage/v1/object/public/media/${path}`, mime,
          durationMs, name: 'voice note', clientId,
        },
      }), 20000, 'That voice note took too long to send. Try again?');
      return finishAck(ack);
    }

    // -----------------------------------------------------------------------
    // Realtime: one private channel per swarm over the Phoenix v1 websocket
    // -----------------------------------------------------------------------

    const rt = {
      ws: null,
      token: '',
      handlers: null,
      session: null, // { code, memberId }
      roomName: 'the swarm',
      roomKind: 'duo',
      roomCap: 2,
      roomCreatedAt: 0,
      members: new Map(),
      closed: true,
      joined: false,
      connecting: false,
      joinRef: null,
      pendingHeartbeatRef: null,
      refCounter: 0,
      reconnectAttempt: 0,
      reconnectTimer: null,
      heartbeatTimer: null,
      presence: new Map(), // key -> Set<ref>
      presenceUsers: new Map(), // key -> userId
    };

    function wsUrl() {
      const wsBase = base.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:').replace(/\/+$/, '');
      return `${wsBase}/realtime/v1/websocket?apikey=${encodeURIComponent(anonKey)}&vsn=1.0.0`;
    }

    function nextRef() {
      rt.refCounter += 1;
      return String(rt.refCounter);
    }

    function sendFrame(topic, event, payload, ref, joinRef) {
      const ws = rt.ws;
      if (!ws || ws.readyState !== 1) return false;
      const frame = { topic, event, payload, ref };
      if (joinRef) frame.join_ref = joinRef;
      try { ws.send(JSON.stringify(frame)); return true; } catch { return false; }
    }

    function topic() { return `realtime:room:${rt.session ? rt.session.code : ''}`; }

    function sendJoin() {
      if (!rt.session || !rt.token) return;
      const ref = nextRef();
      rt.joinRef = ref;
      rt.pendingHeartbeatRef = null;
      const filter = `roomCode=eq.${rt.session.code}`;
      sendFrame(topic(), 'phx_join', {
        config: {
          broadcast: { ack: false, self: false },
          presence: { key: rt.session.memberId },
          postgres_changes: [
            { event: 'INSERT', schema: 'public', table: 'messages', filter },
            { event: '*', schema: 'public', table: 'members', filter },
          ],
          private: true,
        },
        access_token: rt.token,
      }, ref, ref);
    }

    function sendPresenceTrack() {
      sendFrame(topic(), 'presence', {
        type: 'presence', event: 'track', payload: { userId: rt.session.memberId, online: true },
      }, nextRef(), rt.joinRef);
    }

    function sendBroadcast(event, payload) {
      if (!rt.joined) return;
      sendFrame(topic(), 'broadcast', { type: 'broadcast', event, payload }, nextRef(), rt.joinRef);
    }

    function startHeartbeat() {
      clearTimeout(rt.heartbeatTimer);
      rt.pendingHeartbeatRef = null;
      rt.heartbeatTimer = setTimeout(heartbeatTick, HEARTBEAT_MS);
    }

    async function heartbeatTick() {
      if (rt.closed || !rt.joined) return;
      if (rt.pendingHeartbeatRef) {
        // No reply to the previous heartbeat: drop the socket and reconnect.
        rt.pendingHeartbeatRef = null;
        const ws = rt.ws;
        const wasJoined = ws ? detach(ws) : null;
        if (wasJoined === null) return;
        try { if (ws) ws.close(); } catch { /* already closed */ }
        connectionLost(wasJoined);
        return;
      }
      const ws = rt.ws;
      if (!ws) return;
      let token = null;
      try { token = (await currentAuth()).accessToken; } catch { token = null; }
      if (rt.closed || !rt.joined || rt.ws !== ws) return;
      if (token && token !== rt.token) {
        rt.token = token;
        // Tell Realtime about the refreshed token before the channel needs it.
        sendFrame(topic(), 'access_token', { access_token: token }, nextRef(), rt.joinRef);
      }
      const ref = nextRef();
      rt.pendingHeartbeatRef = ref;
      sendFrame('phoenix', 'heartbeat', {}, ref, null);
      rt.heartbeatTimer = setTimeout(heartbeatTick, HEARTBEAT_MS);
    }

    /** Forgets [ws] if it is still the active socket. Returns whether the channel had joined, or null when stale. */
    function detach(ws) {
      if (ws !== rt.ws) return null;
      const wasJoined = rt.joined;
      rt.ws = null;
      rt.joined = false;
      rt.connecting = false;
      rt.joinRef = null;
      rt.pendingHeartbeatRef = null;
      clearTimeout(rt.heartbeatTimer);
      rt.heartbeatTimer = null;
      rt.presence.clear();
      rt.presenceUsers.clear();
      return wasJoined;
    }

    function connectionLost(wasJoined) {
      clearTimeout(rt.reconnectTimer);
      rt.reconnectTimer = null;
      if (rt.closed || !rt.handlers) return;
      if (wasJoined) { try { rt.handlers.onDisconnected(); } catch { /* ignore */ } }
      scheduleReconnect();
    }

    function scheduleReconnect() {
      if (rt.closed) return;
      clearTimeout(rt.reconnectTimer);
      const delay = RECONNECT_DELAYS_MS[Math.min(rt.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
      rt.reconnectAttempt += 1;
      rt.reconnectTimer = setTimeout(() => { openSocket(); }, delay);
    }

    async function openSocket() {
      if (rt.closed || rt.ws || rt.connecting || !rt.session || !rt.handlers) return;
      rt.connecting = true;
      let token;
      try {
        token = (await currentAuth()).accessToken;
      } catch {
        rt.connecting = false;
        scheduleReconnect();
        return;
      }
      if (rt.closed || rt.ws) { rt.connecting = false; return; }
      let ws;
      try { ws = new WebSocket(wsUrl()); } catch { rt.connecting = false; scheduleReconnect(); return; }
      rt.ws = ws;
      rt.token = token;
      ws.onopen = () => { if (rt.ws !== ws || rt.closed) return; sendJoin(); };
      ws.onmessage = (ev) => {
        if (rt.ws !== ws) return;
        let frame;
        try { frame = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
        handleFrame(frame);
      };
      ws.onclose = () => {
        const wasJoined = detach(ws);
        if (wasJoined === null) return;
        connectionLost(wasJoined);
      };
      ws.onerror = () => { /* onclose follows and handles the reconnect */ };
    }

    function disconnect() {
      rt.closed = true;
      rt.handlers = null;
      rt.session = null;
      rt.joined = false;
      rt.connecting = false;
      clearTimeout(rt.reconnectTimer);
      rt.reconnectTimer = null;
      clearTimeout(rt.heartbeatTimer);
      rt.heartbeatTimer = null;
      rt.pendingHeartbeatRef = null;
      rt.joinRef = null;
      const ws = rt.ws;
      rt.ws = null;
      if (ws) {
        ws.onopen = null; ws.onmessage = null; ws.onclose = null; ws.onerror = null;
        try { ws.close(1000, 'bye'); } catch { /* already closed */ }
      }
      rt.presence.clear();
      rt.presenceUsers.clear();
      rt.members.clear();
    }

    function connect(session, room, handlers) {
      disconnect();
      rt.handlers = handlers;
      rt.session = { code: session.code, memberId: session.memberId };
      rt.roomName = (room && room.name) || 'the swarm';
      rt.roomKind = room && room.kind === 'group' ? 'group' : 'duo';
      rt.roomCap = Number(room && room.cap) >= 1 ? Math.floor(Number(room.cap)) : (rt.roomKind === 'group' ? 12 : 2);
      rt.roomCreatedAt = (room && room.createdAt) || 0;
      rt.reconnectAttempt = 0;
      rt.closed = false;
      mergeMembers(room);
      openSocket();
    }

    // ---- frames ----------------------------------------------------------

    function handleFrame(frame) {
      if (!frame || typeof frame !== 'object') return;
      const fTopic = frame.topic || '';
      const event = frame.event || '';
      const payload = frame.payload && typeof frame.payload === 'object' ? frame.payload : {};
      const ref = frame.ref === null || frame.ref === undefined ? '' : String(frame.ref);

      // Heartbeat replies come back on the "phoenix" topic.
      if (ref && ref === rt.pendingHeartbeatRef) rt.pendingHeartbeatRef = null;
      if (!rt.session || fTopic !== topic()) return;

      const h = rt.handlers;
      if (!h) return;

      if (event === 'phx_reply') { handleReply(payload, ref); return; }
      if (event === 'postgres_changes') { handlePostgresChange(payload); return; }
      if (event === 'broadcast') { handleBroadcast(payload); return; }
      if (event === 'presence_state') {
        rt.presence.clear();
        rt.presenceUsers.clear();
        applyPresenceEntries(payload, true, true);
        emitPresence();
        return;
      }
      if (event === 'presence_diff') {
        if (payload.joins) applyPresenceEntries(payload.joins, true, false);
        if (payload.leaves) applyPresenceEntries(payload.leaves, false, false);
        emitPresence();
        return;
      }
      if (event === 'phx_error' || event === 'phx_close') {
        const ws = rt.ws;
        if (!ws) return;
        const wasJoined = detach(ws);
        if (wasJoined === null) return;
        try { ws.close(); } catch { /* ignore */ }
        connectionLost(wasJoined);
        return;
      }
      if (event === 'system' && !rt.joined && payload.status === 'error') {
        handleJoinFailed(String(payload.message || 'CHANNEL_ERROR'));
      }
    }

    function handleReply(payload, ref) {
      if (!ref || ref !== rt.joinRef) return;
      if (payload.status === 'ok') {
        rt.joined = true;
        rt.connecting = false;
        rt.reconnectAttempt = 0;
        sendPresenceTrack();
        startHeartbeat();
        if (rt.handlers) { try { rt.handlers.onConnected(); } catch { /* ignore */ } }
        return;
      }
      const response = payload.response || {};
      const reason = String(response.reason || response.message || '') || (() => {
        try { return JSON.stringify(response); } catch { return ''; }
      })() || 'CHANNEL_ERROR';
      handleJoinFailed(reason);
    }

    function handleJoinFailed(reason) {
      const ws = rt.ws;
      if (!ws) return;
      const wasJoined = detach(ws);
      if (wasJoined === null) return;
      try { ws.close(1000, 'join failed'); } catch { /* ignore */ }
      const looksLikeAuth = ['unauthor', 'not a member', 'forbidden', 'permission', 'row-level', 'row level', 'jwt', 'token']
        .some((s) => reason.toLowerCase().includes(s));
      if (!looksLikeAuth) { scheduleReconnect(); return; }
      // Realtime join errors can also come from a misconfigured channel. Confirm through the API
      // whether this membership is really gone before sending the user back to the landing screen.
      const session = rt.session;
      getState(session.code).then(() => {
        // Still a member: the channel itself had a problem; try again.
        scheduleReconnect();
      }, (e) => {
        if (rt.closed || rt.session !== session) return;
        if (e && (e.status === 400 || e.status === 401 || e.status === 404)) {
          const h = rt.handlers;
          disconnect();
          if (h) { try { h.onAuthLost(); } catch { /* ignore */ } }
        } else {
          scheduleReconnect();
        }
      });
    }

    // ---- presence --------------------------------------------------------

    function applyPresenceEntries(entries, joining, state) {
      if (!entries || typeof entries !== 'object') return;
      for (const key of Object.keys(entries)) {
        const entry = entries[key];
        if (!entry || typeof entry !== 'object') continue;
        const metas = Array.isArray(entry.metas) ? entry.metas : [];
        const userId = (metas[0] && metas[0].userId) || '';
        if (joining) {
          if (userId) rt.presenceUsers.set(key, userId);
          else if (!rt.presenceUsers.has(key)) rt.presenceUsers.set(key, key);
          let refs = rt.presence.get(key);
          if (!refs) { refs = new Set(); rt.presence.set(key, refs); }
          if (state) refs.clear();
          metas.forEach((meta, i) => refs.add(String((meta && meta.phx_ref) || `ref-${i}`)));
          if (refs.size === 0) rt.presence.delete(key);
        } else {
          const refs = rt.presence.get(key);
          if (!refs) continue; // leave for a key we never saw join: nothing to remove
          if (metas.length === 0) refs.clear();
          else metas.forEach((meta, i) => refs.delete(String((meta && meta.phx_ref) || `ref-${i}`)));
          if (refs.size === 0) { rt.presence.delete(key); rt.presenceUsers.delete(key); }
        }
      }
    }

    function onlineIds() {
      const out = new Set();
      for (const [key, refs] of rt.presence) {
        if (refs.size > 0) out.add(rt.presenceUsers.get(key) || key);
      }
      return [...out];
    }

    function emitPresence(lastSeen) {
      if (!rt.handlers) return;
      try { rt.handlers.onPresence(onlineIds(), lastSeen || {}); } catch { /* ignore */ }
    }

    // ---- postgres_changes + broadcast -------------------------------------

    function handlePostgresChange(payload) {
      const data = payload && payload.data;
      if (!data || typeof data !== 'object') return;
      const type = data.type || '';
      const table = data.table || '';
      if (table === 'messages') {
        if (type !== 'INSERT' || !data.record || !data.record.id) return;
        if (rt.handlers) {
          try { rt.handlers.onMessage(normalizeMessage(data.record)); } catch { /* ignore */ }
        }
        return;
      }
      if (table === 'members') handleMemberChange(type, data.record || null, data.old_record || null);
    }

    function handleMemberChange(type, fresh, old) {
      if (!rt.session) return;
      if (type === 'INSERT') {
        if (!fresh || !fresh.id) return;
        rt.members.set(fresh.id, { ...fresh });
        emitRoom();
        return;
      }
      if (type === 'DELETE') {
        if (!old || !old.id) return;
        rt.members.delete(old.id);
        emitRoom();
        return;
      }
      if (type !== 'UPDATE' || !fresh || !fresh.id) return;
      const wasKnown = rt.members.has(fresh.id);
      rt.members.set(fresh.id, { ...fresh });
      const mine = fresh.id === rt.session.memberId;
      if (!old || !old.id) { emitRoom(); return; } // no usable old row: refresh the roster
      const rosterChanged = !wasKnown || old.name !== fresh.name || old.emoji !== fresh.emoji
        || old.color !== fresh.color || old.joinedAt !== fresh.joinedAt;
      if (rosterChanged) emitRoom();
      if (mine || !rt.handlers) return;
      // Read receipts: someone else in the swarm is looking at the chat.
      if ((fresh.lastReadAt || 0) > (old.lastReadAt || 0) && (fresh.lastReadAt || 0) > 0) {
        try { rt.handlers.onRead({ userId: fresh.id, at: fresh.lastReadAt }); } catch { /* ignore */ }
      }
      // Last seen: someone went to the background.
      if ((fresh.lastSeenAt || 0) > (old.lastSeenAt || 0) && (fresh.lastSeenAt || 0) > 0) {
        emitPresence({ [fresh.id]: fresh.lastSeenAt });
      }
    }

    function handleBroadcast(payload) {
      const event = payload && payload.event;
      const inner = payload && payload.payload;
      if (!inner || typeof inner !== 'object' || !rt.handlers) return;
      if (event === 'typing' && inner.userId) {
        try { rt.handlers.onTyping({ userId: inner.userId, typing: !!inner.typing }); } catch { /* ignore */ }
      } else if (event === 'read' && inner.userId && Number(inner.at) > 0) {
        try { rt.handlers.onRead({ userId: inner.userId, at: Number(inner.at) }); } catch { /* ignore */ }
      }
    }

    // ---- roster ----------------------------------------------------------

    function mergeMembers(room) {
      if (!room) return;
      if (room.name) rt.roomName = room.name;
      if (room.kind) {
        rt.roomKind = room.kind === 'group' ? 'group' : 'duo';
        rt.roomCap = Number(room.cap) >= 1 ? Math.floor(Number(room.cap)) : (rt.roomKind === 'group' ? 12 : 2);
      }
      if (room.createdAt) rt.roomCreatedAt = room.createdAt;
      for (const m of room.members || []) {
        const known = rt.members.get(m.id);
        rt.members.set(m.id, known ? {
          ...m,
          lastReadAt: Math.max(m.lastReadAt || 0, known.lastReadAt || 0),
          lastSeenAt: Math.max(m.lastSeenAt || 0, known.lastSeenAt || 0),
        } : { ...m });
      }
    }

    function emitRoom() {
      if (!rt.handlers || !rt.session) return;
      const members = [...rt.members.values()].sort((a, b) => (a.joinedAt - b.joinedAt) || (a.id < b.id ? -1 : 1));
      const room = {
        code: rt.session.code, name: rt.roomName, kind: rt.roomKind, cap: rt.roomCap, createdAt: rt.roomCreatedAt,
        full: members.length >= rt.roomCap, members, you: rt.session.memberId,
      };
      try { rt.handlers.onMembers(room); } catch { /* ignore */ }
    }

    // -----------------------------------------------------------------------
    // Realtime sends
    // -----------------------------------------------------------------------

    function emitTyping(typing) {
      if (!rt.session || !rt.joined) return;
      sendBroadcast('typing', { userId: rt.session.memberId, typing: !!typing });
    }

    /** Instant read-receipt nudge to the partner + the stored stamp (the UPDATE comes back over postgres_changes). */
    function markRead(code, at) {
      if (rt.session && rt.session.code === code && rt.joined) {
        sendBroadcast('read', { userId: rt.session.memberId, at });
      }
      return rpc('swarm_mark_read', { p_code: code, p_at: at }).then((res) => res, () => null);
    }

    /** "Last seen" stamp, sent when the page is hidden or closed (keepalive so it gets out in time). */
    function markSeen(code) {
      const a = readAuth();
      if (!a || !a.accessToken || !code) return;
      const r = http(`${base}/rest/v1/rpc/swarm_mark_seen`, {
        method: 'POST', token: a.accessToken, body: { p_code: code },
        headers: { Accept: 'application/json' }, keepalive: true, timeoutMs: 0,
      });
      if (r && typeof r.catch === 'function') r.catch(() => {});
    }

    return {
      mode: 'cloud',
      preview,
      createRoom,
      joinRoom,
      resume,
      getState,
      getChat,
      loadGifs,
      sendText,
      sendGif,
      sendImage,
      sendVideo,
      sendAudio,
      connect,
      disconnect,
      emitTyping,
      markRead,
      markSeen,
    };
  };
})();
