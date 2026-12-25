/* Swarm client — no framework, no build step. */
(() => {
  'use strict';

  const SESSION_KEY = 'swarm.session.v1';
  const VAULT_KEY = 'swarm.vault.v1'; // every swarm this browser has joined, so you can hop between them
  const MAX_UPLOAD = 8 * 1024 * 1024;
  const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'];
  // Recorded clips + voice notes (cloud mode only). The server allows a little slack on the
  // clip length for container rounding; the recorders themselves stop at these limits.
  const VIDEO_CAP_MS = 5000;
  const VIDEO_SERVER_MAX_MS = 5500;
  const VOICE_CAP_MS = 60000;
  const VIDEO_MIN_MS = 500;
  const CLIP_CAPTION_MAX = 400;
  // MP4 (H.264 + AAC) first where the browser can record it, then WebM — matches what the server accepts.
  const RECORDER_VIDEO_TYPES = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  const RECORDER_AUDIO_TYPES = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  const VOICE_PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z" fill="currentColor"/></svg>';
  const VOICE_PAUSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="4.5" width="4.5" height="15" rx="1.2" fill="currentColor"/><rect x="13.5" y="4.5" width="4.5" height="15" rx="1.2" fill="currentColor"/></svg>';
  const TYPING_IDLE_MS = 3500; // keep the "typing…" bubble up through short thinking pauses
  const GROUP_CAP = 12; // fallback only: the server's room.cap is the source of truth
  const GROUP_FACE = '👥';
  const GROUP_COLOR = '#C7A6FF';

  // Cloud mode: public/config.js points the client at a Supabase project (public URL + publishable
  // key, both safe to ship in a static site). With no config there, the page talks to the Node
  // relay (server.js) as before. Both modes sit behind the same small transport interface below.
  const CLOUD_CONFIG = (() => {
    const c = window.SWARM_CONFIG;
    if (!c) return null;
    const url = String(c.supabaseUrl || '').trim().replace(/\/+$/, '');
    const key = String(c.supabaseKey || '').trim();
    if (!/^https?:\/\//i.test(url) || !key) return null;
    return { url, key };
  })();
  const MODE = CLOUD_CONFIG && typeof window.SwarmCloudTransport === 'function' ? 'cloud' : 'relay';
  let transport = null;

  // Where the app lives, so it works at /, /swarm/, /swarm/index.html and /swarm/j/CODE alike.
  const APP_BASE = (() => {
    // (Keep this in sync with the <base href> script in index.html.)
    let p = location.pathname
      .replace(/\/(?:j|join|s)\/[^/]+$/i, '/')
      .replace(/\/(?:j|join)\/?$/i, '/');
    if (!/\/$/.test(p)) p = p.replace(/[^/]*$/, '');
    return p || '/';
  })();

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const els = {
    landing: $('#landing-view'),
    chat: $('#chat-view'),
    tabs: $$('.auth-tab'),
    createForm: $('#create-form'),
    joinForm: $('#join-form'),
    createName: $('#create-name'),
    createRoom: $('#create-room'),
    kindPicker: $('#kind-picker'),
    createKinds: $$('input[name="swarm-kind"]'),
    createError: $('#create-error'),
    createSubmit: $('#create-submit'),
    joinCode: $('#join-code'),
    joinName: $('#join-name'),
    joinError: $('#join-error'),
    joinSubmit: $('#join-submit'),
    invitePreview: $('#invite-preview'),
    invitePreviewFaces: $('#invite-preview-faces'),
    invitePreviewText: $('#invite-preview-text'),
    headerJoinBtn: $('#header-join-btn'),
    landingVault: $('#landing-vault'),
    landingVaultList: $('#landing-vault-list'),

    sideRoomName: $('#side-room-name'),
    sideCode: $('#side-code'),
    sideCodeText: $('#side-code-text'),
    sideMembers: $('#side-members'),
    sideVault: $('#side-vault'),
    sideVaultList: $('#side-vault-list'),
    sideInvite: $('#side-invite'),
    sideQr: $('#side-qr'),
    sideInviteCopy: $('#side-invite-copy'),
    sideCopy: $('#side-copy'),
    sideShare: $('#side-share'),
    newSwarmSide: $('#new-swarm-side'),

    hdrAvatar: $('#hdr-avatar'),
    hdrName: $('#hdr-name'),
    hdrStatusDot: $('#hdr-status-dot'),
    hdrStatusText: $('#hdr-status-text'),
    inviteBtn: $('#invite-btn'),
    menuBtn: $('#menu-btn'),
    menuPop: $('#menu-pop'),
    menuCopy: $('#menu-copy'),
    menuQr: $('#menu-qr'),
    menuNotify: $('#menu-notify'),
    menuDownload: $('#menu-download-apk'),
    menuNew: $('#menu-new'),
    menuVault: $('#menu-vault'),
    menuVaultList: $('#menu-vault-list'),

    joinBanner: $('#join-banner'),
    joinBannerText: $('#join-banner-text'),
    bannerInvite: $('#banner-invite'),

    messages: $('#messages'),
    jumpBtn: $('#jump-btn'),

    composer: $('#composer'),
    input: $('#composer-input'),
    sendBtn: $('#send-btn'),
    attachBtn: $('#attach-btn'),
    gifBtn: $('#gif-btn'),
    photoInput: $('#photo-input'),
    gifInput: $('#gif-input'),
    attachTray: $('#attach-tray'),
    attachThumbImg: $('#attach-thumb-img'),
    attachName: $('#attach-name'),
    attachHint: $('#attach-hint'),
    attachRemove: $('#attach-remove'),
    composerWrap: $('#composer-wrap'),
    videoBtn: $('#video-btn'),
    micBtn: $('#mic-btn'),
    recBar: $('#rec-bar'),
    recTime: $('#rec-time'),
    recHint: $('#rec-hint'),
    recSend: $('#rec-send'),
    recCancel: $('#rec-cancel'),

    clipLayer: $('#clip-layer'),
    clipBackdrop: $('#clip-backdrop'),
    clipCard: $('#clip-card'),
    clipClose: $('#clip-close'),
    clipStage: $('#clip-stage'),
    clipLive: $('#clip-live'),
    clipResult: $('#clip-result'),
    clipTimer: $('#clip-timer'),
    clipStatus: $('#clip-status'),
    clipCaption: $('#clip-caption'),
    clipRetake: $('#clip-retake'),
    clipRecord: $('#clip-record'),
    clipSend: $('#clip-send'),

    gifLayer: $('#gif-layer'),
    gifBackdrop: $('#gif-backdrop'),
    gifClose: $('#gif-close'),
    gifGrid: $('#gif-grid'),
    gifUploadBtn: $('#gif-upload-btn'),

    inviteModal: $('#invite-modal'),
    inviteKicker: $('#invite-kicker'),
    inviteTitle: $('#invite-title'),
    inviteModalSub: $('#invite-modal-sub'),
    inviteQr: $('#invite-qr'),
    inviteCode: $('#invite-code'),
    inviteLink: $('#invite-link'),
    inviteCopy: $('#invite-copy'),
    inviteShare: $('#invite-share'),

    lightbox: $('#lightbox'),
    lightboxImg: $('#lightbox-img'),
    lightboxCaption: $('#lightbox-caption'),
    lightboxSave: $('#lightbox-save'),
    lightboxClose: $('#lightbox-close'),

    toastRegion: $('#toast-region'),
  };

  const state = {
    session: null,
    room: null,
    member: null,
    messages: [],
    online: new Set(),
    lastSeen: {},
    typing: new Map(), // userId -> timeout id, for everyone (except me) currently typing
    pendingAttachment: null,
    localClipUrls: [], // object URLs shown in clip/voice bubbles until the chat is torn down
    videoNote: null,
    voiceNote: null,
    gifCatalog: [],
    loaded: false,
    unreadBoundaryId: null,
    lastRenderedDay: null,
    renderedPartnerId: null,
    renderedMemberIds: [],
    socket: null, // relay mode only (Socket.IO); cloud mode uses the transport's Realtime channel
    connected: false,
    pathInvites: true, // cloud mode: does this host serve /j/CODE as the app? (probed at boot)
    typingSent: false,
    typingIdleTimer: null,
    lastTypingEmit: 0,
    readTimer: null,
    lastReadEmitAt: 0,
    initialScrollPending: false,
    template: null, // 'full' | 'pending' (partner hasn't joined yet)
    previewTimer: null,
    previewSeq: 0,
    enterSeq: 0,
    joinedAt: 0,
  };

  // -------------------------------------------------------------------------
  // Small utilities
  // -------------------------------------------------------------------------

  function show(el) { if (el) el.hidden = false; }
  function hide(el) { if (el) el.hidden = true; }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const SVG_TAGS = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'defs', 'use']);
  function el(tag, attrs = {}, ...children) {
    // SVG must be created in the SVG namespace; createElement('svg') yields an HTML unknown
    // element whose <path> children never draw (e.g. the read-receipt ticks).
    const isSvg = SVG_TAGS.has(tag);
    const node = isSvg ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') { if (isSvg) node.setAttribute('class', value); else node.className = value; }
      else if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key === 'text') node.textContent = value;
      else if (key === 'html') node.innerHTML = value;
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
      else if (value === true) node.setAttribute(key, '');
      else node.setAttribute(key, String(value));
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function toast(message, kind = '') {
    const node = el('div', { class: `toast ${kind ? `is-${kind}` : ''}`, text: message });
    els.toastRegion.append(node);
    setTimeout(() => {
      node.classList.add('is-leaving');
      setTimeout(() => node.remove(), 260);
    }, 3200);
  }

  function randomId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function normalizeCode(value) {
    return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  }

  function loadSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (!s || !s.code) return null;
      const mode = s.mode || 'relay'; // sessions stored before cloud mode existed are relay sessions
      if (mode !== MODE) return null; // a relay session means nothing to Supabase, and the other way round
      if (MODE === 'relay' && !s.token) return null;
      if (MODE === 'cloud' && !s.memberId) return null;
      return s;
    } catch { return null; }
  }
  function saveSession(s) {
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch { /* storage might be blocked */ }
  }
  function clearSession() {
    try { localStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
  }

  // -------------------------------------------------------------------------
  // Swarm vault — remembers every swarm this browser has joined (local to this device).
  // Starting a swarm with someone else never throws the old one away; it stays listed so you
  // can hop back to it. Entries belong to the transport mode they were made in.
  // -------------------------------------------------------------------------

  function loadVaultAll() {
    try {
      const list = JSON.parse(localStorage.getItem(VAULT_KEY) || '[]');
      return Array.isArray(list) ? list.filter((e) => e && typeof e.code === 'string' && e.code) : [];
    } catch { return []; }
  }
  function saveVaultAll(list) {
    try { localStorage.setItem(VAULT_KEY, JSON.stringify(list)); } catch { /* storage might be blocked */ }
  }
  /** Swarms for the current transport mode, most recently used first. */
  function vaultEntries() {
    return loadVaultAll()
      .filter((e) => (e.mode || 'relay') === MODE && (MODE === 'cloud' ? e.memberId : e.token))
      .sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
  }
  function vaultFind(code) {
    return vaultEntries().find((e) => e.code === code) || null;
  }
  /** Insert or refresh a swarm in the vault (matched by code + mode). */
  function rememberSwarm(entry) {
    if (!entry || !entry.code || (entry.mode || 'relay') !== MODE) return;
    const rest = loadVaultAll().filter((e) => !(e.code === entry.code && (e.mode || 'relay') === MODE));
    rest.push({ ...entry, mode: MODE, lastAt: entry.lastAt || Date.now() });
    saveVaultAll(rest);
  }
  function forgetSwarm(code) {
    const before = loadVaultAll();
    const after = before.filter((e) => !(e.code === code && (e.mode || 'relay') === MODE));
    if (after.length !== before.length) saveVaultAll(after);
  }
  /** Snapshot of the chat we're in right now, in the shape the vault stores. */
  function vaultFromState() {
    if (!state.room || !state.member || !state.session) return null;
    const kind = roomKind();
    const group = kind === 'group';
    const p = group ? null : partner();
    const count = state.room.members.length;
    return {
      code: state.room.code,
      mode: MODE,
      token: state.session.token || '',
      memberId: state.session.memberId || state.member.id,
      name: state.room.name || 'the swarm',
      kind,
      memberCount: count,
      cap: roomCap(),
      myName: state.member.name || '', myEmoji: state.member.emoji || '🐝', myColor: state.member.color || '#FFD43B',
      partnerName: p ? (p.name || '') : '', partnerEmoji: p ? (p.emoji || '') : '', partnerColor: p ? (p.color || '') : '',
      shared: group ? count > 1 : !!p,
      lastAt: Date.now(),
    };
  }
  /** Second line under a vault row. Older entries have no "kind" and are duos. */
  function vaultWho(entry) {
    if (entry.kind === 'group') {
      const cap = Math.max(2, Number(entry.cap) || GROUP_CAP);
      const count = Math.min(cap, Math.max(1, Number(entry.memberCount) || 1));
      const left = cap - count;
      return left > 0 ? `${count} of ${cap} bees · ${left} spot${left === 1 ? '' : 's'} open` : `${count} of ${cap} bees · full`;
    }
    return entry.shared ? `with ${entry.partnerName || 'your person'}` : '1 spot open';
  }
  /** Face shown on a vault row: the group icon for groups, the partner (or me) for duos. */
  function vaultFace(entry) {
    if (entry.kind === 'group') return { emoji: GROUP_FACE, color: GROUP_COLOR };
    return entry.shared
      ? { emoji: entry.partnerEmoji || '🐝', color: entry.partnerColor || '#FFD43B' }
      : { emoji: entry.myEmoji || '🐝', color: entry.myColor || '#FFD43B' };
  }

  let vaultSwitching = false;

  function renderVaultLists() {
    renderLandingVault();
    renderSideVault();
    renderMenuVault();
  }

  function renderLandingVault() {
    if (!els.landingVault || !els.landingVaultList) return;
    const entries = vaultEntries();
    if (!entries.length) { hide(els.landingVault); els.landingVaultList.replaceChildren(); return; }
    const rows = entries.map((e) => {
      const name = e.name || 'the swarm';
      const face = vaultFace(e);
      const open = el('button', {
          type: 'button', class: 'vault-open', 'data-vault-code': e.code,
          'aria-label': `Open ${name}, ${vaultWho(e)}`,
        },
        el('span', { class: 'vault-face', style: `background:${face.color}`, 'aria-hidden': 'true', text: face.emoji }),
        el('span', { class: 'vault-text' },
          el('strong', { text: name }),
          el('small', { text: vaultWho(e) }),
        ),
        el('span', { class: 'vault-code', text: e.code }),
        el('span', { class: 'vault-arrow', 'aria-hidden': 'true', text: '→' }),
      );
      const forget = el('button', {
        type: 'button', class: 'vault-forget', 'data-vault-forget': e.code,
        'aria-label': `Remove ${name} from this list`,
        title: 'Remove from this list (the chat is not deleted)',
        text: '×',
      });
      return el('li', { class: 'vault-item' }, open, forget);
    });
    els.landingVaultList.replaceChildren(...rows);
    show(els.landingVault);
  }

  function vaultSwitchButton(e, cls, label) {
    const name = e.name || 'the swarm';
    const face = vaultFace(e);
    return el('button', {
        type: 'button', class: cls, 'data-vault-code': e.code,
        'aria-label': `Switch to ${name}, ${vaultWho(e)}`,
      },
      el('span', { class: 'vault-face vault-face-sm', style: `background:${face.color}`, 'aria-hidden': 'true', text: face.emoji }),
      el('span', { class: 'vault-text' },
        el('strong', { text: name }),
        el('small', { text: vaultWho(e) }),
      ),
      el('span', { class: 'vault-arrow', 'aria-hidden': 'true', text: '→' }),
    );
  }

  function renderSideVault() {
    if (!els.sideVault || !els.sideVaultList) return;
    const current = state.room && state.room.code;
    const entries = vaultEntries().filter((e) => e.code !== current);
    if (!entries.length) { hide(els.sideVault); els.sideVaultList.replaceChildren(); return; }
    els.sideVaultList.replaceChildren(...entries.map((e) => el('li', {}, vaultSwitchButton(e, 'vault-switch'))));
    show(els.sideVault);
  }

  function renderMenuVault() {
    if (!els.menuVault || !els.menuVaultList) return;
    const current = state.room && state.room.code;
    const entries = vaultEntries().filter((e) => e.code !== current);
    if (!entries.length) { hide(els.menuVault); els.menuVaultList.replaceChildren(); return; }
    const items = entries.map((e) => {
      const btn = vaultSwitchButton(e, 'menu-vault-open');
      btn.setAttribute('role', 'menuitem');
      return btn;
    });
    els.menuVaultList.replaceChildren(...items);
    show(els.menuVault);
  }

  /**
   * Hop to another remembered swarm. We check with the server first (same browser account, same
   * seat), so a stale entry can be dropped without disturbing the chat that's open right now.
   */
  async function openVaultEntry(entry) {
    if (!entry || vaultSwitching) return;
    if (state.session && state.session.code === entry.code) return;
    closeMenu();
    vaultSwitching = true;
    const label = entry.name || 'That swarm';
    try {
      let data;
      try {
        data = await transport.resume(entry);
      } catch (err) {
        const status = err && err.status;
        if (status === 401 || status === 403 || status === 404 || status === 409) {
          forgetSwarm(entry.code);
          if (state.session && state.session.code === entry.code) {
            clearSession();
            state.session = null;
            showLanding({ notice: `"${label}" is no longer available.` });
          } else {
            renderVaultLists();
            toast(`"${label}" is no longer available, so it was removed from your list.`);
          }
          return;
        }
        toast('Could not reach that swarm. Check your connection and try again.', 'error');
        return;
      }
      await enterChat({
        room: data.room, member: data.member,
        token: data.token !== undefined ? data.token : entry.token,
      });
    } finally {
      vaultSwitching = false;
    }
  }

  function forgetVaultEntry(code) {
    const entry = vaultFind(code);
    if (!entry) return;
    const name = entry.name || code;
    const ok = window.confirm(`Remove "${name}" from this device's list? The chat itself is not deleted — you can rejoin it with code ${code}.`);
    if (!ok) return;
    forgetSwarm(code);
    if (state.session && state.session.code === code) clearSession();
    renderVaultLists();
    toast('Removed from your list.');
  }

  function inviteUrl(code) {
    if (MODE === 'relay') return `${location.origin}/j/${code}`;
    // Hosts with a rewrite rule get the /j/CODE path (the Android app parses that too); plain static
    // hosts, where /j/CODE would 404, get ?j=CODE instead. Which one this host is gets probed at boot.
    return `${location.origin}${APP_BASE}${state.pathInvites ? `j/${code}` : `?j=${code}`}`;
  }

  function qrSrc(text) {
    if (MODE === 'relay') return `/api/qr?text=${encodeURIComponent(text)}`;
    try {
      // qrcode-generator (public/vendor/qrcode.js) draws the QR locally, so no server is needed.
      const qr = window.qrcode(0, 'M');
      qr.addData(text);
      qr.make();
      return qr.createDataURL(8, 4);
    } catch { return ''; }
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch { /* fall through to legacy path */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.append(ta);
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch { return false; }
  }

  async function shareInvite() {
    if (!state.room) return;
    const url = inviteUrl(state.room.code);
    const roomIsFull = isFull();
    const title = `Join "${state.room.name}" on Swarm`;
    const text = `${state.member ? state.member.name + ' wants' : 'Come'} you in "${state.room.name}" on Swarm 🐝`;
    if (navigator.share) {
      try {
        await navigator.share(roomIsFull ? { title: 'Swarm', text: `We're already swarming on "${state.room.name}" 🐝`, url } : { title, text, url });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    const ok = await copyText(url);
    toast(ok ? 'Invite link copied — go paste it somewhere.' : 'Could not copy automatically. Long-press the link to copy it.', ok ? '' : 'error');
  }

  function timeLabel(ts) {
    try {
      return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(ts));
    } catch { return ''; }
  }

  function dayKey(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  }

  function dayLabel(ts) {
    const d = new Date(ts);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const that = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diff = Math.round((today - that) / 86400000);
    if (diff === 0) return 'today';
    if (diff === 1) return 'yesterday';
    if (diff > 1 && diff < 7) return new Intl.DateTimeFormat(undefined, { weekday: 'long' }).format(d).toLowerCase();
    return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(d).toLowerCase();
  }

  function relativeSeen(ts) {
    if (!ts) return 'offline';
    const diff = Date.now() - ts;
    if (diff < 60000) return 'last seen just now';
    if (diff < 3600000) return `last seen ${Math.max(1, Math.round(diff / 60000))}m ago`;
    if (diff < 86400000) return `last seen ${Math.round(diff / 3600000)}h ago`;
    return `last seen ${dayLabel(ts)}`;
  }

  function memberById(id) {
    return (state.room && state.room.members.find((m) => m.id === id)) || null;
  }
  /** 'duo' or 'group'. Relay rooms (and replies from older cloud schemas) have no kind and stay duos. */
  function roomKind() {
    return state.room && state.room.kind === 'group' ? 'group' : 'duo';
  }
  function isGroup() { return roomKind() === 'group'; }
  /** Seats in this room: the server's cap, falling back to 2 for duos and 12 for groups. */
  function roomCap() {
    if (!state.room) return 2;
    const n = Number(state.room.cap);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : (isGroup() ? GROUP_CAP : 2);
  }
  /** Everyone except me, in join order. */
  function otherMembers() {
    if (!state.room || !state.member) return [];
    return state.room.members.filter((m) => m.id !== state.member.id);
  }
  /** In a duo this is the other person; in a group it is simply the first other member. */
  function partner() {
    return otherMembers()[0] || null;
  }
  function seatsLeft() {
    return state.room ? Math.max(0, roomCap() - state.room.members.length) : 0;
  }
  function isFull() {
    return !!(state.room && state.room.members.length >= roomCap());
  }
  function isOnline(id) { return state.online.has(id); }
  function plural(n, one, many) { return `${n} ${n === 1 ? one : many}`; }

  // -------------------------------------------------------------------------
  // Landing: tabs + code preview
  // -------------------------------------------------------------------------

  function setTab(name, { focus = false } = {}) {
    const isCreate = name !== 'join';
    els.tabs.forEach((tab) => {
      const active = tab.dataset.tab === (isCreate ? 'create' : 'join');
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
      tab.tabIndex = active ? 0 : -1;
      if (active && focus) tab.focus();
    });
    els.createForm.hidden = !isCreate;
    els.joinForm.hidden = isCreate;
  }

  function setFormError(node, message) {
    if (!message) { node.hidden = true; node.textContent = ''; return; }
    node.textContent = message;
    node.hidden = false;
  }

  function setLoading(btn, loading, loadingLabel) {
    if (!btn) return;
    const label = $('.btn-label', btn);
    if (!btn.dataset.label) btn.dataset.label = label ? label.textContent : '';
    btn.disabled = loading;
    if (label) label.textContent = loading ? loadingLabel : btn.dataset.label;
  }

  function hideInvitePreview() {
    els.invitePreview.hidden = true;
    els.invitePreviewText.textContent = '';
    els.invitePreviewFaces.replaceChildren();
  }

  async function previewCode(rawCode) {
    const code = normalizeCode(rawCode);
    const seq = ++state.previewSeq;
    if (code.length !== 6) { hideInvitePreview(); return; }
    try {
      const data = await transport.preview(code);
      if (seq !== state.previewSeq) return;
      if (!data || !Array.isArray(data.members)) { hideInvitePreview(); return; }
      const group = data.kind === 'group';
      const cap = Number(data.cap) >= 1 ? Math.floor(Number(data.cap)) : (group ? GROUP_CAP : 2);
      const count = Number(data.memberCount) || data.members.length;
      const left = Math.max(0, cap - count);
      // Show up to five faces, then "+N" for the rest, plus the open-slot bubble while there's room.
      const faceNodes = data.members.slice(0, 5).map((m) => el('span', { style: `background:${m.color};border-radius:50%`, text: m.emoji }));
      if (data.members.length > 5) faceNodes.push(el('span', { style: 'background:#F4F1E8;border-radius:50%;font-size:11px', text: `+${data.members.length - 5}` }));
      if (!data.full) faceNodes.push(el('span', { style: 'background:#F4F1E8;border-radius:50%', text: '＋' }));
      els.invitePreviewFaces.replaceChildren(...faceNodes);
      const host = data.members[0];
      if (data.full) {
        els.invitePreviewText.textContent = group
          ? `"${data.name}" is full — all ${cap} spots are taken.`
          : `"${data.name}" is full — both bees are already in.`;
      } else if (group) {
        const hostName = host ? host.name : 'a mystery bee';
        const who = count <= 1 ? hostName : `${hostName} and ${count - 1} more`;
        els.invitePreviewText.textContent = `"${data.name}" with ${who} — ${plural(left, 'spot', 'spots')} left for you.`;
      } else {
        els.invitePreviewText.textContent = `"${data.name}" with ${host ? host.name : 'a mystery bee'} — one spot left for you.`;
      }
      els.invitePreview.hidden = false;
    } catch {
      if (seq === state.previewSeq) hideInvitePreview();
    }
  }

  function openJoinWithCode(code, { prefill = true } = {}) {
    setTab('join');
    if (prefill) {
      els.joinCode.value = normalizeCode(code);
      previewCode(els.joinCode.value);
    }
    els.joinCode.focus();
  }

  function showLanding({ tab = 'create', code = '', notice = '' } = {}) {
    closeVideoRecorder();
    stopVoiceRecording({ cancel: true });
    stopVoicePlayback();
    revokeClipUrls();
    els.chat.hidden = true;
    els.landing.hidden = false;
    document.body.classList.remove('chat-mode');
    closeGifSheet();
    hideLightbox();
    closeAllModals();
    renderVaultLists();
    if (tab === 'join') openJoinWithCode(code, { prefill: !!code });
    else setTab('create');
    if (notice) toast(notice);
    if (tab === 'join' && code) {
      // Invite link opened: skip past the tall mobile hero so the join form is immediately visible.
      requestAnimationFrame(() => {
        const card = document.querySelector('.hero-card-wrap');
        if (card) card.scrollIntoView({ block: 'start', behavior: 'auto' });
      });
    } else {
      window.scrollTo({ top: 0 });
    }
  }

  // -------------------------------------------------------------------------
  // Session + chat boot
  // -------------------------------------------------------------------------

  async function enterChat(payload) {
    // payload: { room, member, token } — from create/join, a resume, or the transport.
    const seq = ++state.enterSeq;
    clearUnseen();
    // Leaving another swarm? Its vault entry gets a fresh snapshot before we swap it out.
    if (state.room && state.member && state.session && state.session.code !== payload.room.code) {
      rememberSwarm(vaultFromState());
    }
    teardownSocket();
    state.room = payload.room;
    state.member = payload.member;
    const previous = state.session && state.session.code === payload.room.code ? state.session : null;
    state.session = {
      code: payload.room.code,
      mode: MODE,
      // Cloud mode has no per-room token (the anonymous Supabase session is the credential).
      token: payload.token !== undefined ? payload.token : ((previous && previous.token) || ''),
      memberId: payload.member.id,
    };
    if (MODE === 'cloud' || payload.token) saveSession(state.session);
    state.messages = [];
    state.loaded = false;
    state.online = new Set();
    state.lastSeen = {};
    clearIncomingTyping();
    state.unreadBoundaryId = null;
    state.lastRenderedDay = null;
    state.renderedPartnerId = null;
    state.renderedMemberIds = [];
    state.joinedAt = Date.now();
    state.pendingAttachment = null;
    resetComposer();
    renderAttachTray();

    els.landing.hidden = true;
    els.chat.hidden = false;
    autosizeInput();
    document.body.classList.add('chat-mode');
    window.scrollTo({ top: 0 });
    // Drop the invite (/j/CODE or ?j=CODE) from the address bar once we're inside the chat.
    if (location.pathname !== APP_BASE || location.search) {
      try { history.replaceState({}, '', APP_BASE); } catch { /* ignore */ }
    }
    closeMenu();
    closeGifSheet();
    hideLightbox();
    closeAllModals();

    const code = state.room.code;
    hide(els.joinBanner);
    renderSidebar();
    renderHeader();
    renderInviteUI();
    renderMessages();
    updateComposerState();

    let data;
    try {
      data = await transport.getChat(code, state.session.token); // token: relay only; cloud uses its anonymous session
    } catch (err) {
      if (seq !== state.enterSeq) return;
      if (err && (err.status === 401 || err.status === 404)) {
        forgetSwarm(code);
        clearSession();
        state.session = null;
        showLanding({ notice: 'That swarm is no longer available. Start a fresh one?' });
        return;
      }
      toast('Could not load your messages. Check your connection and try again.', 'error');
      // Still allow retrying via a reload; keep the stored session.
      return;
    }
    if (seq !== state.enterSeq) return;

    state.room = data.room;
    state.member = data.member;
    state.session.memberId = state.member.id;
    saveSession(state.session);
    rememberSwarm(vaultFromState()); // stays listed on the landing page + switchers
    state.messages = data.messages.filter((m) => !isPending(m));
    state.loaded = true;

    // Unread boundary: first message from the partner newer than my lastReadAt.
    const myLastRead = state.member.lastReadAt || 0;
    const firstUnread = state.messages.find((m) => m.userId !== state.member.id && m.createdAt > myLastRead);
    state.unreadBoundaryId = firstUnread && firstUnread.createdAt > myLastRead ? firstUnread.id : null;
    // Only show the "new" divider if the chat hasn't been read in this sitting and it's not brand-new.
    if (state.unreadBoundaryId && firstUnread && (Date.now() - firstUnread.createdAt) < 60000) {
      // fresh message while we were away briefly — still nice to keep the divider
    }

    state.lastRenderedDay = null;
    state.renderedPartnerId = (partner() || {}).id || null;
    state.renderedMemberIds = state.room.members.map((m) => m.id);
    hide(els.joinBanner);
    renderSidebar();
    renderHeader();
    renderInviteUI();
    renderMessages();
    updateComposerState();
    scrollToBottom(false);
    state.initialScrollPending = true;
    requestAnimationFrame(() => { scrollToBottom(false); state.initialScrollPending = false; });

    connectSocket();
    markRead();
  }

  // -------------------------------------------------------------------------
  // Live events — the same handful of handlers for both transports
  // -------------------------------------------------------------------------

  const liveHandlers = {
    onConnected() {
      state.connected = true;
      state.loaded = true;
      markRead(true);
      // If the partner joined while we were disconnected, refresh the member list.
      refreshRoomIfNeeded();
      renderHeader();
      renderSidebar();
    },

    onDisconnected() {
      state.connected = false;
      state.online = new Set();
      clearIncomingTyping();
      renderHeader();
      renderSidebar();
      renderTypingRow();
    },

    onAuthLost() {
      if (state.session && state.session.code) forgetSwarm(state.session.code);
      clearSession();
      state.session = null;
      teardownSocket();
      showLanding({ notice: 'That invite is no longer valid. Start a fresh swarm?' });
    },

    onPresence(online, lastSeen) {
      const wasOnline = new Set(state.online);
      state.online = new Set(online || []);
      for (const [id, ts] of Object.entries(lastSeen || {})) state.lastSeen[id] = ts || 0;
      for (const id of [...state.typing.keys()]) {
        if (!state.online.has(id)) dropTyping(id);
      }
      if (!isGroup()) {
        const p = partner();
        if (p) {
          if (state.online.has(p.id) && !wasOnline.has(p.id) && state.loaded && !p.__greeted) {
            // greet once per partner id after reconnect/join, but not on the very first presence of a fresh session
            if (Date.now() - state.joinedAt > 2500) toast(`${p.name} is online 🐝`);
            p.__greeted = true;
          }
          if (!state.online.has(p.id)) dropTyping(p.id);
        }
      }
      renderHeader();
      renderSidebar();
      renderTypingRow();
    },

    onMembers(room) {
      applyRoomUpdate(room);
    },

    onTyping(payload) {
      if (!payload || !state.member || payload.userId === state.member.id) return;
      const who = memberById(payload.userId);
      if (!who) return;
      clearTimeout(state.typing.get(payload.userId));
      if (payload.typing) {
        state.typing.set(payload.userId, setTimeout(() => { dropTyping(payload.userId); renderTypingRow(); }, 4000));
      } else {
        state.typing.delete(payload.userId);
      }
      renderTypingRow();
      if (payload.typing && isNearBottom()) scrollToBottom(true);
    },

    onRead(payload) {
      if (!payload) return;
      const member = memberById(payload.userId);
      if (!member) return;
      member.lastReadAt = Math.max(member.lastReadAt || 0, payload.at || 0);
      updateReadTicks();
    },

    onMessage(message) {
      receiveMessage(message);
    },
  };

  function dropTyping(userId) {
    clearTimeout(state.typing.get(userId));
    state.typing.delete(userId);
  }

  function clearIncomingTyping() {
    for (const timer of state.typing.values()) clearTimeout(timer);
    state.typing.clear();
  }

  function teardownSocket() {
    // Leaving (or switching) a swarm: drop any camera/mic in use, stop voice playback and free clip URLs.
    closeVideoRecorder();
    stopVoiceRecording({ cancel: true });
    stopVoicePlayback();
    if (transport) transport.disconnect();
    state.connected = false;
    state.socket = null;
    clearUnseen();
    clearIncomingTyping();
    stopTyping(true);
    revokeClipUrls();
  }

  function connectSocket() {
    if (!state.session || !state.room) return;
    const session = state.session;
    const room = state.room;
    Promise.resolve()
      .then(() => transport.connect(session, room, liveHandlers))
      .catch((err) => {
        if (state.session !== session) return;
        toast((err && err.message) || 'Could not connect. Check your connection and reload.', 'error');
      });
  }

  // -------------------------------------------------------------------------
  // Relay transport — the original Node relay (server.js) over Socket.IO.
  // Only used when public/config.js has no cloud settings.
  // -------------------------------------------------------------------------

  let socketIoPromise = null;
  function loadSocketIo() {
    if (typeof io === 'function') return Promise.resolve();
    if (!socketIoPromise) {
      socketIoPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = `${APP_BASE}socket.io/socket.io.js`;
        s.async = true;
        s.onload = () => resolve();
        s.onerror = () => {
          socketIoPromise = null;
          reject(new Error('Could not load the chat connection. Check your connection and reload.'));
        };
        document.head.appendChild(s);
      });
    }
    return socketIoPromise;
  }

  /** fetch + JSON for the relay API. Errors carry .status (0 = never reached the server). */
  async function relayFetch(url, opts) {
    let res;
    try { res = await fetch(url, opts); }
    catch {
      const e = new Error('Could not reach the server. Check your connection and try again.');
      e.status = 0;
      throw e;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = new Error(data.error || `The server answered ${res.status}. Try again?`);
      e.status = res.status;
      throw e;
    }
    return data;
  }

  function relaySend(payload, timeoutMs, timeoutMessage) {
    return new Promise((resolve, reject) => {
      const socket = state.socket;
      if (!socket) { reject(new Error('Not connected yet — one sec.')); return; }
      socket.timeout(timeoutMs).emit('message:send', payload, (err, ack) => {
        if (err) { reject(new Error(timeoutMessage)); return; }
        if (!ack || !ack.ok || !ack.message) { reject(new Error((ack && ack.error) || timeoutMessage)); return; }
        resolve({ ok: true, message: ack.message });
      });
    });
  }

  const jsonPost = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  const relayTransport = {
    mode: 'relay',

    preview(code) {
      // Public preview: no member ids, just names/emoji/colours for the invite card.
      return relayFetch(`/api/rooms/${code}`);
    },

    async createRoom(hostName, roomName) {
      const data = await relayFetch('/api/rooms', jsonPost({ hostName, roomName }));
      return { room: data.room, member: data.member, token: data.token };
    },

    async joinRoom(code, name) {
      const data = await relayFetch(`/api/rooms/${code}/join`, jsonPost({ name }));
      return { room: data.room, member: data.member, token: data.token };
    },

    /** Re-enter a stored swarm by handing the old token back to the relay. */
    async resume(stored) {
      const data = await relayFetch(`/api/rooms/${stored.code}/join`, jsonPost({ token: stored.token }));
      return { room: data.room, member: data.member, token: data.token || stored.token };
    },

    getState(code, token) {
      return relayFetch(`/api/rooms/${code}/state`, { headers: { Authorization: `Bearer ${token || ''}` } });
    },

    getChat(code, token) {
      return relayFetch(`/api/rooms/${code}/messages`, { headers: { Authorization: `Bearer ${token || ''}` } });
    },

    async loadGifs() {
      const data = await relayFetch('/api/gifs');
      return Array.isArray(data.gifs) ? data.gifs : [];
    },

    sendText(code, text, clientId) {
      return relaySend({ type: 'text', text, clientId }, 12000, 'That took too long to send.');
    },

    sendGif(code, gif, clientId) {
      return relaySend({ type: 'gif', gifId: gif.id, clientId }, 12000, 'That GIF did not send. Try again?');
    },

    sendImage(code, attachment, caption, clientId) {
      return relaySend({
        type: 'image',
        dataUrl: attachment.dataUrl,
        width: attachment.width || 0,
        height: attachment.height || 0,
        name: attachment.name || 'photo',
        text: caption || '',
        clientId,
      }, 30000, 'That upload did not finish. Try a smaller file?');
    },

    async connect(session, room, handlers) {
      await loadSocketIo();
      // The user may have left (or entered another swarm) while the script was loading.
      if (state.session !== session) return;
      const socket = io({
        auth: { roomCode: session.code, token: session.token },
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionDelay: 600,
        reconnectionDelayMax: 5000,
      });
      state.socket = socket;

      socket.on('connect', () => {
        if (socket !== state.socket) return;
        handlers.onConnected();
      });

      socket.on('connect_error', (err) => {
        if (socket !== state.socket) return;
        const msg = (err && err.message) || '';
        if (msg === 'ROOM_NOT_FOUND' || msg === 'NOT_A_MEMBER') handlers.onAuthLost();
      });

      socket.on('disconnect', () => {
        if (socket !== state.socket) return;
        handlers.onDisconnected();
      });

      socket.on('presence', (payload) => {
        if (socket !== state.socket || !payload) return;
        const lastSeen = {};
        for (const m of payload.members || []) lastSeen[m.id] = m.lastSeenAt || 0;
        handlers.onPresence(payload.online || [], lastSeen);
      });

      socket.on('room:members', (payload) => {
        if (socket !== state.socket || !payload) return;
        handlers.onMembers(payload);
      });

      socket.on('typing', (payload) => {
        if (socket !== state.socket) return;
        handlers.onTyping(payload);
      });

      socket.on('read', (payload) => {
        if (socket !== state.socket) return;
        handlers.onRead(payload);
      });

      socket.on('message:new', (payload) => {
        if (socket !== state.socket) return;
        handlers.onMessage(payload);
      });
    },

    disconnect() {
      if (state.socket) {
        state.socket.removeAllListeners();
        state.socket.disconnect();
        state.socket = null;
      }
    },

    emitTyping(typing) {
      const socket = state.socket;
      if (socket && socket.connected) socket.emit('typing', { typing: !!typing });
    },

    markRead(code, at) {
      const socket = state.socket;
      if (socket && socket.connected) socket.emit('read', { at });
    },

    markSeen() {
      // The relay notices a closed tab by the socket dropping; nothing to send.
    },
  };

  async function refreshRoomIfNeeded() {
    if (!state.session) return;
    try {
      // Member-only snapshot: a public preview has no member ids and would break partner detection.
      const data = await transport.getState(state.session.code, state.session.token);
      const room = data && data.room;
      if (!room || !Array.isArray(room.members) || !state.room || state.room.code !== state.session.code) return;
      if (room.members.some((m) => !m || !m.id)) return; // never accept an id-less roster
      const currentIds = state.room.members.map((m) => m.id).join(',');
      const nextIds = room.members.map((m) => m.id).join(',');
      const metaChanged = (room.kind && room.kind !== state.room.kind) || (room.cap && room.cap !== state.room.cap);
      if (currentIds !== nextIds || metaChanged) {
        state.room = { ...state.room, ...room };
        onMembersChanged();
      }
    } catch { /* non-critical */ }
  }

  function applyRoomUpdate(room) {
    if (!state.room || room.code !== state.room.code) return;
    state.room = { ...state.room, ...room, members: room.members };
    onMembersChanged();
  }

  function onMembersChanged() {
    if (!state.member) return;
    const me = state.room.members.find((m) => m.id === state.member.id);
    if (me) state.member = me;
    rememberSwarm(vaultFromState());
    if (isGroup()) {
      // Groups can grow by several people: greet everyone new in one toast.
      const before = new Set(state.renderedMemberIds);
      const newcomers = state.room.members.filter((m) => !before.has(m.id) && m.id !== state.member.id);
      state.renderedMemberIds = state.room.members.map((m) => m.id);
      if (newcomers.length && state.loaded) {
        toast(newcomers.length === 1
          ? `${newcomers[0].name} joined the group ${newcomers[0].emoji}`
          : `${newcomers.length} bees joined the group 🐝`, '');
        // Keeps the empty state, sender names and avatars in step with the new roster.
        renderMessages();
        scrollToBottom(false);
        markRead(true);
      }
    } else {
      const p = partner();
      const pId = p ? p.id : null;
      if (state.renderedPartnerId !== pId) {
        state.renderedPartnerId = pId;
        if (p) {
          toast(`${p.name} joined the swarm ${p.emoji}`, '');
          // The empty-state copy changes now that they're here; a light re-render keeps it accurate.
          if (state.loaded) renderMessages();
          markRead(true);
        }
      }
    }
    hide(els.joinBanner);
    renderSidebar();
    renderHeader();
    renderInviteUI();
    updateComposerState();
    scrollToBottom(false);
  }

  // -------------------------------------------------------------------------
  // Rendering: header, sidebar, invite surfaces
  // -------------------------------------------------------------------------

  function renderHeader() {
    if (!state.room || !state.member) return;
    els.input.placeholder = isGroup() ? 'Message the group…' : 'Message your person…';
    if (isGroup()) {
      // Groups show the swarm name and how many people are around right now.
      const members = state.room.members;
      const othersOnline = state.connected ? otherMembers().filter((m) => isOnline(m.id)).length : 0;
      const onlineCount = state.connected ? members.filter((m) => isOnline(m.id)).length : 0;
      els.hdrAvatar.textContent = GROUP_FACE;
      els.hdrAvatar.style.background = GROUP_COLOR;
      els.hdrName.textContent = state.room.name || 'the group';
      els.hdrStatusDot.classList.toggle('on', othersOnline > 0);
      if (members.length <= 1) els.hdrStatusText.textContent = 'invite pending';
      else if (!state.connected) els.hdrStatusText.textContent = `${members.length} members · reconnecting…`;
      else if (othersOnline === 0) els.hdrStatusText.textContent = `${members.length} members · just you online`;
      else els.hdrStatusText.textContent = `${onlineCount} of ${members.length} online`;
      return;
    }
    const p = partner();
    if (p) {
      els.hdrAvatar.textContent = p.emoji;
      els.hdrAvatar.style.background = p.color;
      els.hdrName.textContent = p.name;
      if (state.connected && isOnline(p.id)) {
        els.hdrStatusDot.classList.add('on');
        els.hdrStatusText.textContent = 'online now';
      } else {
        els.hdrStatusDot.classList.remove('on');
        els.hdrStatusText.textContent = relativeSeen(state.lastSeen[p.id] || p.lastSeenAt);
      }
    } else {
      els.hdrAvatar.textContent = '🐝';
      els.hdrAvatar.style.background = 'var(--cream)';
      els.hdrName.textContent = `waiting for your person…`;
      els.hdrStatusDot.classList.remove('on');
      els.hdrStatusText.textContent = 'invite pending';
    }
  }

  function memberRow(member, { isMe = false, online = false } = {}) {
    return el('li', { class: `member ${isMe ? 'is-you' : ''}` },
      el('div', { class: 'avatar', style: `background:${member.color}`, 'aria-hidden': 'true', text: member.emoji }),
      el('div', { class: 'member-info' },
        el('strong', { text: member.name }),
        el('small', {},
          el('span', { class: `dot ${online ? 'on' : ''}` }),
          online ? 'online now' : (isMe ? 'you' : relativeSeen(state.lastSeen[member.id] || member.lastSeenAt)),
        ),
      ),
      isMe ? el('span', { class: 'member-tag', text: 'you' }) : null,
    );
  }

  function renderSidebar() {
    if (!state.room || !state.member) return;
    els.sideRoomName.textContent = state.room.name;
    els.sideCodeText.textContent = state.room.code;
    const rows = [];
    if (isGroup()) {
      // Everyone in the group, in the order they joined (me gets the "you" tag).
      for (const m of state.room.members) {
        const mine = m.id === state.member.id;
        rows.push(memberRow(m, { isMe: mine, online: state.connected ? (mine || isOnline(m.id)) : false }));
      }
      const left = seatsLeft();
      if (left > 0) {
        rows.push(el('li', { class: 'member-empty' },
          el('span', { 'aria-hidden': 'true', text: '＋' }),
          el('span', { text: `${plural(left, 'spot', 'spots')} left. send the link.` }),
        ));
      }
    } else {
      rows.push(memberRow(state.member, { isMe: true, online: true }));
      const p = partner();
      if (p) rows.push(memberRow(p, { online: state.connected && isOnline(p.id) }));
      else {
        rows.push(el('li', { class: 'member-empty' },
          el('span', { 'aria-hidden': 'true', text: '＋' }),
          el('span', { text: 'one more bee fits. send the link.' }),
        ));
      }
    }
    els.sideMembers.replaceChildren(...rows);
    updateInviteVisibility();
    renderSideVault();
    renderMenuVault();
  }

  function updateInviteVisibility() {
    const full = isFull();
    // Header invite button: only while a spot is open.
    els.inviteBtn.hidden = full;
    // Sidebar invite card.
    const qrFrame = $('.qr-frame', els.sideInvite);
    const actions = $('.side-invite-actions', els.sideInvite);
    const group = isGroup();
    if (full) {
      els.sideInvite.classList.add('is-joined');
      qrFrame.hidden = true;
      actions.hidden = true;
      els.sideInviteCopy.textContent = group
        ? `All ${roomCap()} bees are in. This group is full.`
        : 'You two are in. This swarm is full — and private.';
    } else {
      els.sideInvite.classList.remove('is-joined');
      qrFrame.hidden = false;
      actions.hidden = false;
      els.sideInviteCopy.textContent = group
        ? `Scan or send the link. ${plural(seatsLeft(), 'spot', 'spots')} left.`
        : 'Scan or send the link. Only one more bee fits.';
    }
    hide(els.joinBanner);
  }

  function renderInviteUI() {
    if (!state.room) return;
    const url = inviteUrl(state.room.code);
    const qr = qrSrc(url);
    els.sideQr.src = qr;
    els.inviteQr.src = qr;
    els.sideCode.setAttribute('aria-label', `Swarm code ${state.room.code}. Copy invite link`);
    els.inviteCode.textContent = state.room.code;
    els.inviteLink.textContent = url;
    renderInviteModal();
  }

  function renderInviteModal() {
    if (!state.room) return;
    const full = isFull();
    const group = isGroup();
    const cap = roomCap();
    els.inviteModal.classList.toggle('is-full', full);
    if (full) {
      els.inviteKicker.textContent = 'full house';
      els.inviteTitle.textContent = group ? 'your group is complete.' : 'your swarm is complete.';
      els.inviteModalSub.textContent = group
        ? `All ${cap} bees are in. This group is full — nobody else can join, even with the link.`
        : 'Two bees, one private chat. Nobody else can join — not even with the link.';
    } else if (group) {
      els.inviteKicker.textContent = `${plural(seatsLeft(), 'spot', 'spots')} left`;
      els.inviteTitle.textContent = 'Get them in here.';
      els.inviteModalSub.textContent = `Send this link or QR to a friend. Anyone in the group can invite until all ${cap} spots are filled.`;
    } else {
      els.inviteKicker.textContent = 'one more bee fits';
      els.inviteTitle.textContent = 'Get them in here.';
      els.inviteModalSub.textContent = 'Send your friend this link or QR. Once they join, your swarm is locked to the two of you.';
    }
  }

  // -------------------------------------------------------------------------
  // Rendering: messages
  // -------------------------------------------------------------------------

  function isPending(m) { return m && m.pending === true; }
  function isGifMessage(m) { return m.type === 'gif' || (m.type === 'image' && m.mime === 'image/gif'); }
  function isImageMessage(m) { return !!m && (m.type === 'image' || m.type === 'gif'); }
  function isVideoMessage(m) { return !!m && m.type === 'video'; }
  function isAudioMessage(m) { return !!m && m.type === 'audio'; }

  /** Length label: 5000 -> "0:05", 60000 -> "1:00". floor:true counts up while recording. */
  function fmtStamp(ms, { floor = false } = {}) {
    const secs = Math.max(0, Number(ms) || 0) / 1000;
    const total = Math.max(0, floor ? Math.floor(secs) : Math.round(secs));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }

  function buildEmptyState() {
    const p = partner();
    const wrap = el('div', { class: 'empty-state' });
    const gifSrc = (state.gifCatalog[0] && state.gifCatalog[0].url) || `${APP_BASE}gifs/lmaoo.gif`;
    const art = el('div', { class: 'empty-art', 'aria-hidden': 'true' },
      el('div', { class: 'empty-icon', text: p ? p.emoji : '🐝' }),
      el('img', { class: 'empty-gif', src: gifSrc, alt: '', width: 66, height: 66 }),
    );
    wrap.append(art);
    const group = isGroup();
    if (p) {
      wrap.append(
        el('h3', { text: "it's quiet in here." }),
        el('p', { text: group ? 'Say hi to the group 👋 or break the ice with a reaction GIF.' : `Say hi to ${p.name} 👋 or break the ice with a reaction GIF.` }),
        el('div', { class: 'empty-actions' },
          el('button', { class: 'btn btn-acid btn-sm', type: 'button', dataset: { action: 'open-gifs' }, text: 'Send a GIF' }),
          el('button', { class: 'btn btn-cream btn-sm', type: 'button', dataset: { action: 'open-photo' }, text: 'Send a pic' }),
        ),
      );
    } else {
      wrap.append(
        el('h3', { text: "it's quiet. for now." }),
        el('p', { text: group
          ? `Your group "${state.room.name}" is ready and waiting. Send the invite link to the first few bees and this whole place lights up — up to ${roomCap()} can join.`
          : `Your swarm "${state.room.name}" is ready and waiting. Send your person the invite link and this whole place lights up.` }),
        el('div', { class: 'empty-actions' },
          el('button', { class: 'btn btn-acid btn-sm', type: 'button', dataset: { action: 'copy-invite' }, text: 'Copy invite link' }),
          el('button', { class: 'btn btn-cream btn-sm', type: 'button', dataset: { action: 'share-invite' }, text: 'Share invite' }),
        ),
      );
    }
    return wrap;
  }

  function linkify(text) {
    const frag = document.createDocumentFragment();
    const re = /(https?:\/\/[^\s<]+[^\s<.,;:!?)}\]'"])/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) frag.append(document.createTextNode(text.slice(last, m.index)));
      const a = el('a', { href: m[0], target: '_blank', rel: 'noopener noreferrer nofollow', text: m[0] });
      frag.append(a);
      last = m.index + m[0].length;
    }
    if (last < text.length) frag.append(document.createTextNode(text.slice(last)));
    return frag;
  }

  function ticksSvg(read, label) {
    if (read) {
      return el('span', { class: 'ticks is-read', 'aria-label': label || 'Read' },
        el('svg', { viewBox: '0 0 24 24', html: '<path d="M2.5 12.5 7 17l8.5-9M11.5 15.5l2 2L22 7.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>' }),
      );
    }
    return el('span', { class: 'ticks', 'aria-label': 'Sent' },
      el('svg', { viewBox: '0 0 24 24', html: '<path d="M5 12.5 9.5 17 19 6.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>' }),
    );
  }

  /** Who has read a message of mine: all others = double tick; in groups a partial "2/5 read" shows too. */
  function readInfo(createdAt) {
    const others = otherMembers();
    const readCount = others.filter((m) => (m.lastReadAt || 0) >= createdAt).length;
    const read = others.length > 0 && readCount === others.length;
    const allLabel = isGroup() ? 'Read by everyone' : 'Read';
    return { read, readCount, otherCount: others.length, label: read ? allLabel : 'Sent' };
  }

  function buildMeta(message, mine) {
    if (message.pending) {
      return el('div', { class: 'msg-meta' }, el('span', { class: 'sending', text: message.failed ? 'not sent' : 'sending…' }));
    }
    const meta = el('div', { class: 'msg-meta' }, el('span', { text: timeLabel(message.createdAt) }));
    if (mine) {
      const info = readInfo(message.createdAt);
      meta.append(ticksSvg(info.read, info.label));
      if (isGroup() && info.readCount > 0 && !info.read) {
        meta.append(el('span', { class: 'read-count', text: `${info.readCount}/${info.otherCount} read` }));
      }
    }
    return meta;
  }

  function buildMessageRow(message, { mine, grouped }) {
    const sender = memberById(message.userId);
    const isMedia = isImageMessage(message);
    const gif = message.type === 'gif';
    const isVideo = isVideoMessage(message);
    const isAudio = isAudioMessage(message);
    const col = el('div', { class: 'msg-col' });
    if (!mine && !grouped && sender) col.append(el('div', { class: 'msg-sender', text: sender.name }));

    const bubbleAttrs = { class: 'bubble' };
    if (isMedia) {
      bubbleAttrs.class += ` bubble-media ${gif || isGifMessage(message) ? 'is-gif' : ''}`;
      bubbleAttrs.tabindex = '0';
      bubbleAttrs.role = 'button';
      bubbleAttrs.dataset = { action: 'open-media' };
      bubbleAttrs['aria-label'] = `Open ${gif ? 'GIF' : 'photo'}: ${message.name || 'image'}`;
    } else if (isVideo) {
      bubbleAttrs.class += ' bubble-video';
    } else if (isAudio) {
      bubbleAttrs.class += ' bubble-voice';
    }
    const bubble = el('div', bubbleAttrs);
    if (isMedia) {
      const img = el('img', {
        src: message.localUrl || message.url,
        alt: message.name || (gif ? 'reaction GIF' : 'shared photo'),
        loading: 'lazy',
        decoding: 'async',
        draggable: 'false',
      });
      if (message.width && message.height) {
        img.width = message.width;
        img.height = message.height;
      }
      bubble.append(img);
      if (message.text) bubble.append(el('span', { class: 'msg-caption', text: message.text }));
      // long-press / context menu: keep simple, allow saving via lightbox
    } else if (isVideo) {
      // Plays inline; tap the native play button. No lightbox for clips.
      const durationMs = Math.max(0, Number(message.durationMs) || 0);
      const video = el('video', {
        class: 'clip-embed',
        src: message.localUrl || message.url,
        controls: true,
        playsinline: true,
        preload: 'metadata',
        'aria-label': `Video clip${durationMs ? `, ${fmtStamp(durationMs)} long` : ''}`,
      });
      if (message.width && message.height) { video.width = message.width; video.height = message.height; }
      bubble.append(
        el('div', { class: 'clip-frame' }, video, el('span', { class: 'clip-badge', text: fmtStamp(durationMs) })),
      );
      if (message.text) bubble.append(el('span', { class: 'msg-caption', text: message.text }));
    } else if (isAudio) {
      const durationMs = Math.max(0, Number(message.durationMs) || 0);
      bubble.dataset.voiceSrc = message.localUrl || message.url || '';
      bubble.dataset.durationMs = String(durationMs);
      bubble.append(
        el('button', {
          type: 'button', class: 'voice-toggle', dataset: { action: 'voice-toggle' },
          'aria-label': `Play voice note, ${fmtStamp(durationMs)}`, 'aria-pressed': 'false', html: VOICE_PLAY_ICON,
        }),
        el('span', { class: 'voice-track', 'aria-hidden': 'true' }, el('span', { class: 'voice-fill' })),
        el('span', { class: 'voice-time', text: fmtStamp(durationMs) }),
      );
    } else {
      bubble.append(linkify(message.text || ''));
    }
    col.append(bubble, buildMeta(message, mine));

    const row = el('div', {
      class: `msg-row ${mine ? 'is-mine' : 'is-theirs'} ${grouped ? 'is-grouped' : ''}`,
      dataset: { id: message.id, userId: message.userId, createdAt: String(message.createdAt) },
    });
    if (!mine) {
      row.append(el('div', { class: 'avatar msg-avatar', style: `background:${sender ? sender.color : 'var(--pink)'}`, 'aria-hidden': 'true', text: sender ? sender.emoji : '🐝' }));
    }
    row.append(col);
    return row;
  }

  // -------------------------------------------------------------------------
  // Voice notes: one shared player, so only one bubble plays at a time
  // -------------------------------------------------------------------------

  const voice = { audio: null, bubble: null, raf: 0 };

  function voiceParts(bubble) {
    if (!bubble) return null;
    const btn = $('.voice-toggle', bubble);
    const fill = $('.voice-fill', bubble);
    const time = $('.voice-time', bubble);
    return btn && fill && time ? { btn, fill, time } : null;
  }

  function setVoiceToggle(bubble, playing) {
    const p = voiceParts(bubble);
    if (!p) return;
    p.btn.innerHTML = playing ? VOICE_PAUSE_ICON : VOICE_PLAY_ICON;
    p.btn.setAttribute('aria-pressed', playing ? 'true' : 'false');
    p.btn.setAttribute('aria-label', playing ? 'Pause voice note' : `Play voice note, ${fmtStamp(Number(bubble.dataset.durationMs) || 0)}`);
  }

  function resetVoiceBubble(bubble) {
    const p = voiceParts(bubble);
    if (!p) return;
    bubble.classList.remove('is-playing');
    setVoiceToggle(bubble, false);
    p.fill.style.transform = 'scaleX(0)';
    p.time.textContent = fmtStamp(Number(bubble.dataset.durationMs) || 0);
  }

  /** Stops whatever voice note is playing and resets its bubble (if it is still on the page). */
  function stopVoicePlayback() {
    cancelAnimationFrame(voice.raf);
    voice.raf = 0;
    const audio = voice.audio;
    const bubble = voice.bubble;
    voice.audio = null;
    voice.bubble = null;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      try { audio.pause(); } catch { /* ignore */ }
    }
    if (bubble) resetVoiceBubble(bubble);
  }

  function paintVoiceProgress() {
    const audio = voice.audio;
    const bubble = voice.bubble;
    if (!audio || !bubble) return;
    const p = voiceParts(bubble);
    if (!p) return;
    // Recorded WebM can report duration Infinity; the stored length is the fallback.
    const known = (Number(bubble.dataset.durationMs) || 0) / 1000;
    const total = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : known;
    const cur = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    const ratio = total > 0 ? Math.min(1, Math.max(0, cur / total)) : 0;
    p.fill.style.transform = `scaleX(${ratio})`;
    p.time.textContent = fmtStamp(cur * 1000, { floor: true });
    voice.raf = requestAnimationFrame(paintVoiceProgress);
  }

  function startVoiceProgress() {
    cancelAnimationFrame(voice.raf);
    voice.raf = requestAnimationFrame(paintVoiceProgress);
  }

  function toggleVoiceNote(bubble) {
    if (!bubble) return;
    const src = bubble.dataset.voiceSrc;
    if (!src) return;
    // Same bubble: play/pause.
    if (voice.bubble === bubble && voice.audio) {
      const audio = voice.audio;
      if (audio.paused) {
        bubble.classList.add('is-playing');
        setVoiceToggle(bubble, true);
        audio.play().then(() => { if (voice.audio === audio) startVoiceProgress(); }, () => { if (voice.audio === audio) stopVoicePlayback(); });
      } else {
        audio.pause();
        cancelAnimationFrame(voice.raf);
        bubble.classList.remove('is-playing');
        setVoiceToggle(bubble, false);
      }
      return;
    }
    stopVoicePlayback();
    const audio = new Audio(src);
    audio.preload = 'auto';
    voice.audio = audio;
    voice.bubble = bubble;
    audio.onended = () => { if (voice.audio === audio) stopVoicePlayback(); };
    audio.onerror = () => {
      if (voice.audio !== audio) return;
      stopVoicePlayback();
      toast("That voice note couldn't play. Try sending it again?", 'error');
    };
    bubble.classList.add('is-playing');
    setVoiceToggle(bubble, true);
    audio.play().then(() => { if (voice.audio === audio) startVoiceProgress(); }, () => { if (voice.audio === audio) stopVoicePlayback(); });
  }

  function renderMessages() {
    if (!state.room || !state.member) return;
    const container = els.messages;
    container.replaceChildren();
    state.lastRenderedDay = null;
    state.renderedPartnerId = (partner() || {}).id || null;
    state.renderedMemberIds = state.room.members.map((m) => m.id);

    if (!state.loaded && state.messages.length === 0) {
      container.append(el('div', { class: 'empty-state' }, el('p', { text: 'loading your swarm…' })));
      return;
    }
    if (state.messages.length === 0) {
      container.append(buildEmptyState());
      return;
    }

    const frag = document.createDocumentFragment();
    let prev = null;
    for (const m of state.messages) {
      const key = dayKey(m.createdAt);
      if (key !== state.lastRenderedDay) {
        frag.append(el('div', { class: 'day-chip', text: dayLabel(m.createdAt) }));
        state.lastRenderedDay = key;
        prev = null;
      }
      if (state.unreadBoundaryId && m.id === state.unreadBoundaryId) {
        frag.append(el('div', { class: 'msg-new-divider', text: 'new messages' }));
        prev = null;
      }
      const mine = m.userId === state.member.id;
      const grouped = !!(prev && prev.userId === m.userId && (m.createdAt - prev.createdAt) < 5 * 60000 && state.unreadBoundaryId !== m.id);
      frag.append(buildMessageRow(m, { mine, grouped }));
      prev = m;
    }
    container.append(frag);
    renderTypingRow();
    els.jumpBtn.hidden = true;
  }

  function lastMessage() { return state.messages[state.messages.length - 1] || null; }

  function appendMessageToDom(message) {
    const container = els.messages;
    const empty = $('.empty-state', container);
    if (empty) empty.remove();

    const frag = document.createDocumentFragment();
    const key = dayKey(message.createdAt);
    if (key !== state.lastRenderedDay) {
      frag.append(el('div', { class: 'day-chip', text: dayLabel(message.createdAt) }));
      state.lastRenderedDay = key;
    }
    const mine = message.userId === state.member.id;
    const prev = state.messages[state.messages.length - 2] || null; // last message before this one
    const grouped = !!(prev && prev.userId === message.userId && (message.createdAt - prev.createdAt) < 5 * 60000 && state.unreadBoundaryId !== message.id);
    if (state.unreadBoundaryId === message.id) {
      frag.append(el('div', { class: 'msg-new-divider', text: 'new messages' }));
    }
    frag.append(buildMessageRow(message, { mine, grouped: grouped && state.unreadBoundaryId !== message.id }));

    const typingRow = $('#typing-row', container);
    if (typingRow) container.insertBefore(frag, typingRow);
    else container.append(frag);
  }

  function replaceMessageRow(tempId, message) {
    const old = containerRow(tempId);
    if (!old) { appendMessageToDom(message); return; }
    const mine = message.userId === state.member.id;
    const prev = previousMessage(message.id);
    const grouped = !!(prev && prev.userId === message.userId && (message.createdAt - prev.createdAt) < 5 * 60000);
    const row = buildMessageRow(message, { mine, grouped });
    old.replaceWith(row);
  }

  function containerRow(id) {
    return els.messages.querySelector(`.msg-row[data-id="${cssEscape(id)}"]`);
  }
  function cssEscape(value) {
    if (window.CSS && CSS.escape) return CSS.escape(value);
    return String(value).replace(/["\\]/g, '\\$&');
  }
  function previousMessage(id) {
    const idx = state.messages.findIndex((m) => m.id === id);
    return idx > 0 ? state.messages[idx - 1] : null;
  }

  function updateReadTicks() {
    if (!state.member || !state.room) return;
    const group = isGroup();
    $$('.msg-row.is-mine', els.messages).forEach((row) => {
      const meta = $('.msg-meta', row);
      if (!meta || $('.sending', meta)) return;
      const createdAt = Number(row.dataset.createdAt) || 0;
      const info = readInfo(createdAt);
      const ticks = $('.ticks', meta);
      if (ticks) ticks.replaceWith(ticksSvg(info.read, info.label));
      let count = $('.read-count', meta);
      if (group && info.readCount > 0 && !info.read) {
        if (!count) { count = el('span', { class: 'read-count' }); meta.append(count); }
        count.textContent = `${info.readCount}/${info.otherCount} read`;
      } else if (count) {
        count.remove();
      }
    });
  }

  function renderTypingRow() {
    if (!state.loaded || !state.member) return;
    const container = els.messages;
    const existing = $('#typing-row', container);
    const typers = [...state.typing.keys()]
      .filter((id) => id !== state.member.id)
      .map((id) => memberById(id))
      .filter(Boolean);
    const showTyping = !!(typers.length && container.querySelector('.msg-row'));
    if (!showTyping) {
      if (existing) existing.remove();
      return;
    }
    const names = typers.map((m) => m.name);
    const who = typers.length === 1
      ? `${names[0]} is typing`
      : typers.length === 2
        ? `${names[0]} and ${names[1]} are typing`
        : `${names[0]}, ${names[1]} +${typers.length - 2} are typing`;
    const label = typers.length === 1 ? `${names[0]} is typing` : `${typers.length} people are typing`;
    const node = existing || el('div', { class: 'typing-row', id: 'typing-row' });
    node.setAttribute('aria-label', label);
    // One face per typer (up to three, stacked), then the bubble with their names.
    node.replaceChildren(
      ...typers.slice(0, 3).map((m) => el('div', { class: 'avatar msg-avatar', style: `background:${m.color}`, 'aria-hidden': 'true', text: m.emoji })),
      el('div', { class: 'typing-bubble' },
        el('span', { class: 'typing-who', text: who }),
        el('i'), el('i'), el('i'),
      ),
    );
    container.append(node); // always last
  }

  // -------------------------------------------------------------------------
  // Scroll behavior
  // -------------------------------------------------------------------------

  function isNearBottom(threshold = 150) {
    const c = els.messages;
    return c.scrollHeight - c.scrollTop - c.clientHeight < threshold;
  }

  function scrollToBottom(smooth = true) {
    const c = els.messages;
    c.scrollTo({ top: c.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    els.jumpBtn.hidden = true;
  }

  els.messages.addEventListener('scroll', () => {
    if (isNearBottom(160)) {
      els.jumpBtn.hidden = true;
      markRead();
    }
  }, { passive: true });

  els.jumpBtn.addEventListener('click', () => {
    scrollToBottom(true);
    markRead(true);
  });

  // -------------------------------------------------------------------------
  // Receiving + sending
  // -------------------------------------------------------------------------

  function upsertMessage(message) {
    const idx = state.messages.findIndex((m) => m.id === message.id || (message.clientId && m.clientId === message.clientId && m.userId === message.userId));
    if (idx >= 0) {
      state.messages[idx] = message;
      return { isNew: false, index: idx };
    }
    state.messages.push(message);
    state.messages.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
    return { isNew: true, index: state.messages.length - 1 };
  }

  // -------------------------------------------------------------------------
  // New-message notifications
  //
  // While this page is hidden (another tab, minimised window) or its window is not the focused
  // one, a message from someone else shows a system notification, plays a soft chime when no
  // notification could be shown, and counts up in the tab title. Coming back to the tab clears
  // the count. Notifications arrive while Swarm is open in a tab; a closed tab needs web push,
  // which this server-less setup does not have.
  // -------------------------------------------------------------------------

  const BASE_TITLE = document.title;
  const NOTIFICATION_PREVIEW_MAX = 140;
  const notifyState = { unseen: 0, chimeCtx: null };
  const notifyBatch = { count: 0, last: null, timer: null };

  /** True while the page is hidden (another tab, minimised) or its window is not the focused one. */
  function pageAway() {
    return document.hidden || !document.hasFocus();
  }

  /** Collapses whitespace to single spaces and clips to `max` characters (with an ellipsis). */
  function flatText(raw, max) {
    const flat = String(raw || '').replace(/\s+/g, ' ').trim();
    if (flat.length <= max) return flat;
    return `${flat.slice(0, max - 1).trimEnd()}…`;
  }

  /** One-line body for a notification: the text itself, or "📷 Photo", "🎬 Clip · 0:05", "🎤 Voice note · 0:12". */
  function notificationPreview(message) {
    const caption = message.text && message.text.trim() ? ` · ${flatText(message.text, 80)}` : '';
    switch (message.type) {
      case 'image': return `📷 Photo${caption}`;
      case 'gif': return 'GIF';
      case 'video': return `🎬 Clip · ${fmtStamp(message.durationMs)}${caption}`;
      case 'audio': return `🎤 Voice note · ${fmtStamp(message.durationMs)}`;
      default: return flatText(message.text, NOTIFICATION_PREVIEW_MAX) || 'New message';
    }
  }

  /** Notification title: the sender in a duo, "Sender · room" in a group. */
  function notificationTitle(message) {
    const sender = memberById(message.userId);
    const who = flatText(sender && sender.name, 60) || 'New message';
    const roomName = flatText(state.room && state.room.name, 60);
    return isGroup() && roomName ? `${who} · ${roomName}` : who;
  }

  function updateTitleBadge() {
    document.title = notifyState.unseen > 0 ? `(${notifyState.unseen}) ${BASE_TITLE}` : BASE_TITLE;
  }

  /** Back at the tab: drop the title count. */
  function clearUnseen() {
    if (notifyState.unseen === 0) return;
    notifyState.unseen = 0;
    updateTitleBadge();
  }

  /** Soft two-note chime with WebAudio (no audio file to download). Silent if the browser blocks audio. */
  function playChime() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!notifyState.chimeCtx) notifyState.chimeCtx = new Ctx();
      const ctx = notifyState.chimeCtx;
      if (ctx.state === 'suspended') { const p = ctx.resume(); if (p && p.catch) p.catch(() => {}); }
      const now = ctx.currentTime;
      [[880, 0], [1174.66, 0.12]].forEach(([freq, offset]) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, now + offset);
        gain.gain.exponentialRampToValueAtTime(0.11, now + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.22);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + 0.24);
      });
    } catch { /* sound is a nice-to-have */ }
  }

  function legacySystemNotification(title, options) {
    try {
      if (!('Notification' in window) || Notification.permission !== 'granted') return false;
      const n = new Notification(title, options);
      n.onclick = () => { try { window.focus(); n.close(); } catch { /* ignore */ } clearUnseen(); };
      return true;
    } catch { return false; }
  }

  /**
   * Shows the system notification. Prefers the service worker (`registration.showNotification`),
   * the only way that works on Android Chrome, and falls back to `new Notification` when no
   * worker is ready. Resolves true when a notification was shown.
   */
  function showSystemNotification(title, body, createdAt) {
    if (!('Notification' in window) || Notification.permission !== 'granted' || !state.room) return Promise.resolve(false);
    const options = {
      body,
      tag: `swarm-${state.room.code}`, // one live notification per swarm: a newer message replaces it
      renotify: true,
      icon: new URL(`${APP_BASE}icons/icon-192.png`, location.href).href,
      badge: new URL(`${APP_BASE}icons/favicon-32.png`, location.href).href,
      timestamp: createdAt || Date.now(),
      data: { code: state.room.code },
    };
    if (!('serviceWorker' in navigator) || !navigator.serviceWorker) {
      return Promise.resolve(legacySystemNotification(title, options));
    }
    // `ready` never settles when no worker is registered, so give it a moment, then use the old API.
    const viaWorker = navigator.serviceWorker.ready
      .then((reg) => reg.showNotification(title, options))
      .then(() => true)
      .catch(() => false);
    const timeout = new Promise((resolve) => { setTimeout(() => resolve(false), 1500); });
    return Promise.race([viaWorker, timeout])
      .then((shown) => (shown ? true : legacySystemNotification(title, options)));
  }

  /** A message from someone else just arrived. Notify only when the page is not being looked at. */
  function notifyIncoming(message) {
    if (!pageAway()) return;
    notifyState.unseen += 1;
    updateTitleBadge();
    // A burst of messages (several within 300 ms) becomes one notification, not a stack.
    notifyBatch.count += 1;
    notifyBatch.last = message;
    clearTimeout(notifyBatch.timer);
    notifyBatch.timer = setTimeout(flushIncomingNotification, 300);
  }

  function flushIncomingNotification() {
    const total = notifyBatch.count;
    const last = notifyBatch.last;
    notifyBatch.count = 0;
    notifyBatch.last = null;
    notifyBatch.timer = null;
    if (!last || !pageAway()) return;
    const title = notificationTitle(last);
    const preview = notificationPreview(last);
    const body = total > 1 ? `${total} new messages · ${preview}` : preview;
    showSystemNotification(title, body, last.createdAt).then((shown) => {
      // No system notification (permission not given, or blocked)? A chime still alerts the user.
      if (!shown && pageAway()) playChime();
    });
  }

  function notificationPermission() {
    if (!('Notification' in window)) return 'unsupported';
    return Notification.permission; // 'default' | 'granted' | 'denied'
  }

  /** Keeps the ⋮ menu item in sync with the browser's notification permission. */
  function renderNotifyItem() {
    if (!els.menuNotify) return;
    const permission = notificationPermission();
    if (permission === 'unsupported') { hide(els.menuNotify); return; }
    show(els.menuNotify);
    els.menuNotify.dataset.state = permission;
    els.menuNotify.textContent = permission === 'granted'
      ? 'Notifications are on'
      : permission === 'denied' ? 'Notifications blocked by browser' : 'Turn on notifications';
  }

  function askNotificationPermission() {
    return new Promise((resolve) => {
      const handled = (result) => resolve(result || 'denied'); // a Promise settles only once
      try {
        const ask = Notification.requestPermission(handled);
        if (ask && typeof ask.then === 'function') ask.then(handled, () => resolve('denied'));
      } catch { resolve('denied'); }
    });
  }

  function onNotifyItemClick() {
    closeMenu();
    const permission = notificationPermission();
    if (permission === 'unsupported') return;
    if (permission === 'granted') {
      toast('Notifications are already on - new messages show up while Swarm is open in a tab.');
      showSystemNotification('Swarm', 'Notifications are on. New messages will show up like this.', Date.now());
      return;
    }
    if (permission === 'denied') {
      toast('Notifications are blocked for this site. Allow them from the padlock or site-settings icon in the address bar, then reload.', 'error');
      return;
    }
    askNotificationPermission().then((result) => {
      renderNotifyItem();
      if (result === 'granted') {
        toast('Notifications on - new messages will pop up while Swarm is open in a tab.');
        showSystemNotification('Swarm', 'Notifications are on. New messages will show up like this.', Date.now());
      } else if (result === 'denied') {
        toast('Notifications stay off. You can allow them later from the padlock or site-settings icon in the address bar.', 'error');
      }
    });
  }
  function receiveMessage(message) {
    if (!state.room || !state.member || !message) return;
    const mine = message.userId === state.member.id;
    const wasNearBottom = isNearBottom(180);
    const existing = state.messages.find((m) => m.id === message.id || (message.clientId && m.clientId === message.clientId && m.userId === message.userId));

    if (existing) {
      const tempId = existing.id;
      const { isNew } = upsertMessage(message);
      if (isNew) {
        // It replaced an optimistic message but the order might have changed; rebuild just in case.
        renderMessages();
        scrollToBottom(mine || wasNearBottom);
      } else {
        replaceMessageRow(tempId, message);
        updateReadTicks();
      }
      return;
    }

    const nearBottom = isNearBottom(200);
    upsertMessage(message);
    appendMessageToDom(message);
    renderTypingRow();
    if (!mine) notifyIncoming(message);

    if (mine) {
      scrollToBottom(true);
    } else if (nearBottom && !document.hidden) {
      scrollToBottom(true);
      markRead();
    } else {
      // (A hidden tab can't have "read" anything, so the message stays unread until the tab is back.)
      els.jumpBtn.hidden = false;
      els.jumpBtn.innerHTML = 'New message <span aria-hidden="true">↓</span>';
    }
    if (mine) markRead();
  }

  function optimisticMessage(clientId, base) {
    // clientId is an explicit argument (not read from `base`) so a caller can never forget it:
    // without it the placeholder row cannot be matched and replaced when the server copy arrives.
    return {
      id: `tmp-${clientId}`,
      clientId,
      userId: state.member.id,
      pending: true,
      failed: false,
      createdAt: Date.now(),
      ...base,
    };
  }

  function pushOptimistic(message) {
    state.messages.push(message);
    appendMessageToDom(message);
    renderTypingRow();
    scrollToBottom(true);
    updateEmptyToMessages();
  }

  function updateEmptyToMessages() {
    const empty = $('.empty-state', els.messages);
    if (empty) empty.remove();
  }

  function markOptimisticFailed(clientId) {
    const msg = state.messages.find((m) => m.clientId === clientId && m.pending);
    if (!msg) return;
    msg.pending = false;
    msg.failed = true;
    replaceMessageRow(`tmp-${clientId}`, msg);
  }

  /** True when a send can go out right now. Cloud only needs the anonymous session; the relay needs its socket. */
  function canSendNow() {
    if (state.session && (MODE === 'cloud' || state.socket)) return true;
    toast('Not connected yet — one sec.', 'error');
    return false;
  }

  function afterSendFailed(clientId, err, fallback) {
    markOptimisticFailed(clientId);
    toast((err && err.message) || fallback, 'error');
  }

  function sendTextMessage(text) {
    if (!canSendNow()) return;
    const clientId = randomId();
    const optimistic = optimisticMessage(clientId, { type: 'text', text });
    upsertMessage(optimistic);
    appendMessageToDom(optimistic);
    renderTypingRow();
    scrollToBottom(true);
    updateEmptyToMessages();
    stopTyping(true);

    transport.sendText(state.session.code, text, clientId).then(
      (ack) => receiveMessage(ack.message),
      (err) => afterSendFailed(clientId, err, 'Message not sent.'),
    );
  }

  function sendGif(gif) {
    if (!canSendNow()) return;
    const clientId = randomId();
    const optimistic = optimisticMessage(clientId, { type: 'gif', gifId: gif.id, url: gif.url, localUrl: gif.url, width: gif.width || 240, height: gif.height || 240, name: gif.alt || gif.label, text: '' });
    upsertMessage(optimistic);
    appendMessageToDom(optimistic);
    renderTypingRow();
    scrollToBottom(true);
    updateEmptyToMessages();
    closeGifSheet();
    stopTyping(true);

    transport.sendGif(state.session.code, gif, clientId).then(
      (ack) => receiveMessage(ack.message),
      (err) => afterSendFailed(clientId, err, 'That GIF did not send. Try again?'),
    );
  }

  function sendAttachmentMessage(attachment, caption) {
    if (!canSendNow()) return;
    const clientId = randomId();
    // Use the inline data URL for the optimistic bubble: the object URL used for the
    // composer preview gets revoked before this message is acknowledged.
    const optimistic = optimisticMessage(clientId, {
      type: 'image', url: attachment.dataUrl, localUrl: attachment.dataUrl,
      width: attachment.width || 0, height: attachment.height || 0, mime: attachment.mime, name: attachment.name || 'photo', text: caption || '',
    });
    upsertMessage(optimistic);
    appendMessageToDom(optimistic);
    renderTypingRow();
    scrollToBottom(true);
    updateEmptyToMessages();
    stopTyping(true);

    transport.sendImage(state.session.code, attachment, caption, clientId).then(
      (ack) => receiveMessage(ack.message),
      (err) => afterSendFailed(clientId, err, 'That upload did not finish. Try a smaller file?'),
    );
  }

  // -------------------------------------------------------------------------
  // 5-second video clips + voice notes (cloud mode only: the relay has no uploads)
  // -------------------------------------------------------------------------

  function supportsClips() {
    return !!(
      transport && typeof transport.sendVideo === 'function' && typeof transport.sendAudio === 'function' &&
      navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function' &&
      typeof window.MediaRecorder === 'function' && typeof window.Blob === 'function'
    );
  }

  function baseMime(value) { return String(value || '').split(';')[0].trim().toLowerCase(); }

  function pickRecorderMime(candidates) {
    for (const type of candidates) {
      try { if (MediaRecorder.isTypeSupported(type)) return type; } catch { /* keep looking */ }
    }
    return '';
  }

  function mediaErrorText(err, what) {
    const name = (err && err.name) || '';
    if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
      return what === 'camera'
        ? 'Camera and microphone permission was blocked. Allow them for this site in your browser, then try again.'
        : 'Microphone permission was blocked. Allow it for this site in your browser, then try again.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return what === 'camera' ? 'No camera found on this device.' : 'No microphone found on this device.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return what === 'camera' ? 'Your camera is busy in another app. Close it and try again.' : 'Your microphone is busy in another app. Close it and try again.';
    }
    return what === 'camera' ? "Couldn't start the camera. Try again?" : "Couldn't start the microphone. Try again?";
  }

  /** Object URLs used by clip/voice bubbles live until the chat is torn down (or the clip is acked). */
  function trackClipUrl(url) {
    if (url && !state.localClipUrls.includes(url)) state.localClipUrls.push(url);
    return url;
  }

  function untrackClipUrl(url) {
    const i = state.localClipUrls.indexOf(url);
    if (i >= 0) state.localClipUrls.splice(i, 1);
    if (url) { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }
  }

  function revokeClipUrls() {
    for (const url of state.localClipUrls) { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }
    state.localClipUrls = [];
  }

  function modalOpenClassSync() {
    if ($$('.modal-layer:not([hidden])').length === 0 && els.clipLayer.hidden) document.body.classList.remove('modal-open');
  }

  // ---- video clips ----

  function resetVideoNoteUi() {
    els.clipLive.hidden = false;
    els.clipLive.classList.add('is-mirror');
    els.clipResult.hidden = true;
    els.clipResult.onloadedmetadata = null;
    els.clipResult.removeAttribute('src');
    try { els.clipResult.load(); } catch { /* ignore */ }
    els.clipStage.classList.remove('is-portrait');
    els.clipStage.dataset.phase = 'starting';
    els.clipTimer.hidden = true;
    els.clipTimer.classList.remove('is-rec');
    els.clipTimer.innerHTML = '0:00 <span>/ 0:05</span>';
    els.clipCaption.hidden = true;
    els.clipCaption.value = '';
    els.clipRetake.hidden = true;
    els.clipRetake.disabled = false;
    els.clipRecord.hidden = true;
    els.clipRecord.disabled = false;
    els.clipRecord.classList.remove('is-stop');
    els.clipRecord.textContent = 'Record';
    els.clipSend.hidden = true;
    els.clipSend.disabled = false;
    els.clipStatus.textContent = 'Starting camera…';
  }

  function openVideoRecorder() {
    if (!supportsClips()) { toast("Video clips aren't available here.", 'error'); return; }
    if (state.videoNote) return;
    stopVoiceRecording({ cancel: true });
    closeGifSheet();
    closeMenu();
    hideLightbox();
    resetVideoNoteUi();
    const vn = {
      phase: 'starting', stream: null, recorder: null, chunks: [], startedAt: 0, durationMs: 0, timer: 0,
      mime: '', blob: null, previewUrl: '', width: 0, height: 0,
    };
    state.videoNote = vn;
    els.clipLayer.hidden = false;
    document.body.classList.add('modal-open');
    els.clipCard.focus({ preventScroll: true });

    navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 1280 } },
      audio: true,
    }).then((stream) => {
      if (state.videoNote !== vn) { stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } }); return; }
      vn.stream = stream;
      vn.phase = 'ready';
      els.clipLive.srcObject = stream;
      const playing = els.clipLive.play();
      if (playing && playing.catch) playing.catch(() => { /* the frame still shows */ });
      // A portrait camera (most phones) gets a tall stage instead of the 4:3 default.
      try {
        const track = stream.getVideoTracks()[0];
        const s = (track && track.getSettings && track.getSettings()) || {};
        if (Number(s.height) > Number(s.width)) els.clipStage.classList.add('is-portrait');
      } catch { /* keep the default stage */ }
      els.clipStage.dataset.phase = 'ready';
      els.clipRecord.hidden = false;
      els.clipRecord.disabled = false;
      els.clipStatus.textContent = 'Camera and mic are on. Tap Record — it stops by itself at 5 seconds.';
    }).catch((err) => {
      if (state.videoNote !== vn) return;
      closeVideoRecorder();
      toast(mediaErrorText(err, 'camera'), 'error');
    });
  }

  function startVideoRecording() {
    const vn = state.videoNote;
    if (!vn || vn.phase !== 'ready' || !vn.stream) return;
    const chosen = pickRecorderMime(RECORDER_VIDEO_TYPES);
    const options = { videoBitsPerSecond: 2500000 };
    if (chosen) options.mimeType = chosen;
    let recorder;
    try { recorder = new MediaRecorder(vn.stream, options); } catch { recorder = null; }
    if (!recorder) {
      try { recorder = new MediaRecorder(vn.stream); } catch { recorder = null; }
    }
    if (!recorder) { toast("This browser can't record video. Try Chrome, Edge or Safari.", 'error'); return; }
    const base = baseMime(recorder.mimeType || chosen);
    if (base !== 'video/mp4' && base !== 'video/webm' && base !== 'video/quicktime') {
      toast("This browser records clips in a format Swarm can't take. Try Chrome, Edge or Safari.", 'error');
      return;
    }
    vn.mime = base;
    vn.recorder = recorder;
    vn.chunks = [];
    vn.durationMs = 0;
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) vn.chunks.push(e.data); };
    recorder.onerror = () => { if (state.videoNote === vn) toast('Recording stopped unexpectedly. Try again?', 'error'); };
    recorder.onstop = () => finishVideoRecording(vn);
    try { recorder.start(250); } catch {
      vn.recorder = null;
      toast("Couldn't start recording. Try again?", 'error');
      return;
    }
    vn.phase = 'recording';
    vn.startedAt = performance.now();
    els.clipStage.dataset.phase = 'recording';
    els.clipTimer.hidden = false;
    els.clipTimer.classList.add('is-rec');
    els.clipTimer.innerHTML = '0:00 <span>/ 0:05</span>';
    els.clipRecord.textContent = 'Stop';
    els.clipRecord.classList.add('is-stop');
    els.clipStatus.textContent = 'Recording… it stops by itself at 5 seconds. Tap Stop to finish early.';
    clearInterval(vn.timer);
    vn.timer = setInterval(() => {
      if (state.videoNote !== vn || vn.phase !== 'recording') return;
      const elapsed = performance.now() - vn.startedAt;
      els.clipTimer.innerHTML = `${fmtStamp(elapsed, { floor: true })} <span>/ 0:05</span>`;
      if (elapsed >= VIDEO_CAP_MS) stopVideoRecording();
    }, 100);
  }

  function stopVideoRecording() {
    const vn = state.videoNote;
    if (!vn || vn.phase !== 'recording') return;
    vn.durationMs = Math.round(performance.now() - vn.startedAt);
    vn.phase = 'stopping';
    clearInterval(vn.timer);
    vn.timer = 0;
    els.clipRecord.hidden = true;
    els.clipRecord.classList.remove('is-stop');
    els.clipRecord.textContent = 'Record';
    els.clipTimer.classList.remove('is-rec');
    els.clipStatus.textContent = 'Finishing the clip…';
    const rec = vn.recorder;
    try {
      if (rec && rec.state !== 'inactive') rec.stop(); else finishVideoRecording(vn);
    } catch { finishVideoRecording(vn); }
  }

  /** Back to the live camera (after a too-long / too-short / empty take, or Retake). */
  function resetVideoToReady(vn) {
    if (state.videoNote !== vn) return;
    clearInterval(vn.timer);
    vn.timer = 0;
    vn.recorder = null;
    vn.chunks = [];
    vn.blob = null;
    vn.durationMs = 0;
    if (vn.previewUrl) { try { URL.revokeObjectURL(vn.previewUrl); } catch { /* ignore */ } vn.previewUrl = ''; }
    vn.phase = vn.stream ? 'ready' : 'starting';
    els.clipResult.onloadedmetadata = null;
    try { els.clipResult.pause(); } catch { /* ignore */ }
    els.clipResult.hidden = true;
    els.clipResult.removeAttribute('src');
    try { els.clipResult.load(); } catch { /* ignore */ }
    els.clipLive.hidden = false;
    els.clipStage.dataset.phase = vn.phase;
    els.clipTimer.hidden = true;
    els.clipTimer.classList.remove('is-rec');
    els.clipTimer.innerHTML = '0:00 <span>/ 0:05</span>';
    els.clipCaption.hidden = true;
    els.clipCaption.value = '';
    els.clipRetake.hidden = true;
    els.clipSend.hidden = true;
    els.clipSend.disabled = false;
    els.clipRecord.hidden = !vn.stream;
    els.clipRecord.disabled = !vn.stream;
    els.clipRecord.classList.remove('is-stop');
    els.clipRecord.textContent = 'Record';
    els.clipStatus.textContent = vn.stream
      ? 'Tap Record — it stops by itself at 5 seconds.'
      : 'Camera is off. Close this and try again.';
  }

  function finishVideoRecording(vn) {
    if (state.videoNote !== vn) return; // the recorder was closed while it was finishing
    clearInterval(vn.timer);
    vn.timer = 0;
    vn.recorder = null;
    const chunks = vn.chunks;
    vn.chunks = [];
    const blob = new Blob(chunks, { type: vn.mime });
    if (!blob.size) { toast("That clip came out empty. Try recording again?", 'error'); resetVideoToReady(vn); return; }
    if (vn.durationMs < VIDEO_MIN_MS) { toast('That was too quick. Hold on for at least half a second.', 'error'); resetVideoToReady(vn); return; }
    if (vn.durationMs > VIDEO_SERVER_MAX_MS) { toast('That clip ran a little long. Record it again?', 'error'); resetVideoToReady(vn); return; }
    if (blob.size > 16 * 1024 * 1024) { toast('That clip came out too big to send. Try recording again?', 'error'); resetVideoToReady(vn); return; }

    if (vn.previewUrl) { try { URL.revokeObjectURL(vn.previewUrl); } catch { /* ignore */ } }
    vn.blob = blob;
    vn.previewUrl = URL.createObjectURL(blob);
    vn.width = 0;
    vn.height = 0;
    vn.phase = 'preview';
    els.clipLive.hidden = true;
    els.clipResult.hidden = false;
    els.clipResult.onloadedmetadata = () => {
      if (state.videoNote !== vn) return;
      vn.width = els.clipResult.videoWidth || 0;
      vn.height = els.clipResult.videoHeight || 0;
      if (vn.width && vn.height) els.clipStage.classList.toggle('is-portrait', vn.height > vn.width);
    };
    els.clipResult.src = vn.previewUrl;
    els.clipResult.controls = true;
    els.clipResult.load();
    const playing = els.clipResult.play();
    if (playing && playing.catch) playing.catch(() => { /* user can press play */ });
    els.clipTimer.hidden = true;
    els.clipStage.dataset.phase = 'preview';
    els.clipStatus.textContent = 'Nice. Send it, add a caption first, or retake it.';
    els.clipCaption.hidden = false;
    els.clipRecord.hidden = true;
    els.clipRetake.hidden = false;
    els.clipSend.hidden = false;
    els.clipSend.disabled = false;
    els.clipRetake.disabled = false;
  }

  function retakeVideo() {
    const vn = state.videoNote;
    if (!vn || vn.phase !== 'preview') return;
    resetVideoToReady(vn);
  }

  function closeVideoRecorder() {
    const vn = state.videoNote;
    state.videoNote = null;
    clearInterval(vn && vn.timer);
    if (vn) {
      const rec = vn.recorder;
      vn.recorder = null;
      if (rec) {
        rec.ondataavailable = null;
        rec.onstop = null;
        rec.onerror = null;
        try { if (rec.state !== 'inactive') rec.stop(); } catch { /* already stopped */ }
      }
      if (vn.stream) {
        vn.stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
        vn.stream = null;
      }
      if (vn.previewUrl) { try { URL.revokeObjectURL(vn.previewUrl); } catch { /* ignore */ } vn.previewUrl = ''; }
    }
    els.clipResult.onloadedmetadata = null;
    try { els.clipResult.pause(); } catch { /* ignore */ }
    els.clipResult.removeAttribute('src');
    try { els.clipResult.load(); } catch { /* ignore */ }
    els.clipLive.srcObject = null;
    els.clipLayer.hidden = true;
    modalOpenClassSync();
  }

  function sendVideoMessage(clip) {
    if (!canSendNow()) return false;
    const clientId = randomId();
    const localUrl = trackClipUrl(clip.localUrl);
    const optimistic = optimisticMessage(clientId, {
      type: 'video', url: localUrl, localUrl,
      width: clip.width || 0, height: clip.height || 0, mime: clip.mime, name: clip.name,
      durationMs: clip.durationMs, text: clip.caption || '',
    });
    upsertMessage(optimistic);
    appendMessageToDom(optimistic);
    renderTypingRow();
    scrollToBottom(true);
    updateEmptyToMessages();
    stopTyping(true);
    transport.sendVideo(state.session.code, clip, clientId).then(
      (ack) => { receiveMessage(ack.message); untrackClipUrl(localUrl); },
      (err) => afterSendFailed(clientId, err, 'That clip did not send. Try again?'),
    );
    return true;
  }

  function submitVideoNote() {
    const vn = state.videoNote;
    if (!vn || vn.phase !== 'preview' || !vn.blob) return;
    if (!canSendNow()) return;
    const ext = vn.mime === 'video/mp4' ? 'mp4' : vn.mime === 'video/quicktime' ? 'mov' : 'webm';
    const clip = {
      blob: vn.blob, mime: vn.mime, name: `swarm-clip.${ext}`, durationMs: vn.durationMs,
      width: vn.width, height: vn.height, caption: els.clipCaption.value.trim().slice(0, CLIP_CAPTION_MAX),
      localUrl: URL.createObjectURL(vn.blob),
    };
    closeVideoRecorder();
    sendVideoMessage(clip);
  }

  // ---- voice notes ----

  function resetVoiceUi() {
    els.recBar.hidden = true;
    els.recBar.classList.remove('is-sending');
    els.composerWrap.classList.remove('is-recording');
    els.composer.hidden = false;
    els.micBtn.setAttribute('aria-pressed', 'false');
    els.recSend.disabled = false;
    els.recCancel.disabled = false;
    els.recHint.textContent = 'recording… tap the tick to send';
    els.recTime.innerHTML = '0:00 <small>/ 1:00</small>';
    updateComposerState();
  }

  function startVoiceRecording() {
    if (!supportsClips() || state.voiceNote) return;
    if (els.clipLayer && !els.clipLayer.hidden) return;
    if (!canSendNow()) return;
    const vn = { phase: 'starting', stream: null, recorder: null, chunks: [], startedAt: 0, timer: 0, mime: '' };
    state.voiceNote = vn;
    els.micBtn.setAttribute('aria-pressed', 'true');
    els.recBar.hidden = false;
    els.recBar.classList.remove('is-sending');
    els.composer.hidden = true;
    els.composerWrap.classList.add('is-recording');
    els.recTime.innerHTML = '0:00 <small>/ 1:00</small>';
    els.recHint.textContent = 'starting the mic…';
    closeGifSheet();
    stopTyping(true);

    navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
      if (state.voiceNote !== vn) { stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } }); return; }
      const chosen = pickRecorderMime(RECORDER_AUDIO_TYPES);
      const options = { audioBitsPerSecond: 64000 };
      if (chosen) options.mimeType = chosen;
      let recorder;
      try { recorder = new MediaRecorder(stream, options); } catch { recorder = null; }
      if (!recorder) { try { recorder = new MediaRecorder(stream); } catch { recorder = null; } }
      const base = recorder ? baseMime(recorder.mimeType || chosen) : '';
      if (!recorder || !base || !/^(audio\/webm|audio\/mp4|audio\/m4a|audio\/x-m4a|audio\/aac|audio\/mpeg|audio\/ogg)$/.test(base)) {
        stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
        state.voiceNote = null;
        resetVoiceUi();
        toast("This browser can't record a voice-note format Swarm takes. Try Chrome, Edge or Safari.", 'error');
        return;
      }
      vn.stream = stream;
      vn.recorder = recorder;
      vn.mime = base;
      vn.chunks = [];
      recorder.ondataavailable = (e) => { if (e.data && e.data.size) vn.chunks.push(e.data); };
      recorder.onerror = () => {
        if (state.voiceNote !== vn) return;
        state.voiceNote = null;
        if (vn.stream) vn.stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
        resetVoiceUi();
        toast('Recording stopped unexpectedly. Try again?', 'error');
      };
      recorder.onstop = () => finishVoiceRecording(vn);
      try { recorder.start(250); } catch {
        state.voiceNote = null;
        stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
        resetVoiceUi();
        toast("Couldn't start recording. Try again?", 'error');
        return;
      }
      vn.phase = 'recording';
      vn.startedAt = performance.now();
      els.recHint.textContent = 'recording… tap the tick to send';
      clearInterval(vn.timer);
      vn.timer = setInterval(() => {
        if (state.voiceNote !== vn || vn.phase !== 'recording') return;
        const elapsed = performance.now() - vn.startedAt;
        els.recTime.innerHTML = `${fmtStamp(elapsed, { floor: true })} <small>/ 1:00</small>`;
        if (elapsed >= VOICE_CAP_MS) stopVoiceRecording();
      }, 100);
    }).catch((err) => {
      if (state.voiceNote !== vn) return;
      state.voiceNote = null;
      resetVoiceUi();
      toast(mediaErrorText(err, 'mic'), 'error');
    });
  }

  /** Stops the recorder; the note is sent when it finishes unless cancel is set. */
  function stopVoiceRecording({ cancel = false } = {}) {
    const vn = state.voiceNote;
    if (!vn) return;
    if (vn.phase === 'stopping' || vn.phase === 'sending') return;
    if (cancel) {
      state.voiceNote = null;
      clearInterval(vn.timer);
      vn.timer = 0;
      const rec = vn.recorder;
      vn.recorder = null;
      if (rec) {
        rec.ondataavailable = null;
        rec.onstop = null;
        rec.onerror = null;
        try { if (rec.state !== 'inactive') rec.stop(); } catch { /* already stopped */ }
      }
      if (vn.stream) vn.stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
      vn.stream = null;
      resetVoiceUi();
      return;
    }
    if (vn.phase !== 'recording') return;
    vn.durationMs = Math.min(VOICE_CAP_MS, Math.round(performance.now() - vn.startedAt));
    vn.phase = 'stopping';
    clearInterval(vn.timer);
    vn.timer = 0;
    els.recTime.innerHTML = `${fmtStamp(vn.durationMs, { floor: true })} <small>/ 1:00</small>`;
    els.recHint.textContent = 'sending…';
    els.recSend.disabled = true;
    els.recCancel.disabled = true;
    els.recBar.classList.add('is-sending');
    const rec = vn.recorder;
    try {
      if (rec && rec.state !== 'inactive') rec.stop(); else finishVoiceRecording(vn);
    } catch { finishVoiceRecording(vn); }
  }

  function finishVoiceRecording(vn) {
    if (state.voiceNote !== vn) return;
    vn.recorder = null;
    const chunks = vn.chunks;
    vn.chunks = [];
    if (vn.stream) {
      vn.stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
      vn.stream = null;
    }
    const blob = new Blob(chunks, { type: vn.mime });
    state.voiceNote = null;
    resetVoiceUi();
    if (!blob.size) { toast("That voice note came out empty. Try recording again?", 'error'); return; }
    if (vn.durationMs < 300) { toast('That was too quick. Hold the mic a little longer.', 'error'); return; }
    if (vn.durationMs > VOICE_CAP_MS) { toast('Voice notes can be at most 60 seconds. Send it a little shorter?', 'error'); return; }
    sendVoiceMessage(blob, vn.mime, vn.durationMs);
  }

  function sendVoiceMessage(blob, mime, durationMs) {
    if (!canSendNow()) return;
    const clientId = randomId();
    const localUrl = trackClipUrl(URL.createObjectURL(blob));
    const optimistic = optimisticMessage(clientId, {
      type: 'audio', url: localUrl, localUrl, mime, name: 'voice note', durationMs, text: '',
    });
    upsertMessage(optimistic);
    appendMessageToDom(optimistic);
    renderTypingRow();
    scrollToBottom(true);
    updateEmptyToMessages();
    transport.sendAudio(state.session.code, { blob, mime, durationMs }, clientId).then(
      (ack) => receiveMessage(ack.message),
      (err) => afterSendFailed(clientId, err, 'That voice note did not send. Try again?'),
    );
  }

  // -------------------------------------------------------------------------
  // Composer
  // -------------------------------------------------------------------------

  function autosizeInput() {
    const ta = els.input;
    ta.style.height = 'auto';
    // While the chat view is hidden (display:none) scrollHeight is 0. Leave the height to CSS
    // instead of pinning the textarea to 0px, which clips the placeholder.
    ta.style.height = ta.scrollHeight ? Math.min(ta.scrollHeight, 132) + 'px' : '';
  }

  function updateComposerState() {
    const hasText = els.input.value.trim().length > 0;
    const hasAttachment = !!state.pendingAttachment;
    const canSendSomething = hasText || hasAttachment;
    els.sendBtn.disabled = !canSendSomething;
    els.sendBtn.setAttribute('aria-label', hasAttachment ? 'Send attachment' : 'Send message');
    // Where clips are available, the mic takes the send button's spot while there is nothing to send.
    const clips = supportsClips();
    if (els.micBtn) {
      els.micBtn.hidden = !clips || canSendSomething;
      els.micBtn.setAttribute('aria-pressed', state.voiceNote ? 'true' : 'false');
    }
    if (els.sendBtn) els.sendBtn.hidden = clips && !canSendSomething;
  }

  function resetComposer() {
    els.input.value = '';
    autosizeInput();
    updateComposerState();
  }

  function renderAttachTray() {
    const a = state.pendingAttachment;
    if (!a) { hide(els.attachTray); return; }
    els.attachTray.classList.toggle('is-gif', isGifAttachment(a));
    els.attachThumbImg.src = a.previewUrl || a.dataUrl;
    els.attachThumbImg.alt = `Selected attachment: ${a.name || 'image'}`;
    els.attachName.textContent = a.name || 'photo';
    els.attachHint.textContent = a.hint || 'Add a caption, or just hit send.';
    show(els.attachTray);
    updateComposerState();
  }

  function isGifAttachment(a) { return a && a.mime === 'image/gif'; }

  function clearAttachment() {
    if (state.pendingAttachment && state.pendingAttachment.previewUrl) {
      try { URL.revokeObjectURL(state.pendingAttachment.previewUrl); } catch { /* ignore */ }
    }
    state.pendingAttachment = null;
    renderAttachTray();
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('read failed'));
      reader.readAsDataURL(file);
    });
  }

  function loadImageFromFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('not an image')); };
      img.src = url;
    });
  }

  async function prepareAttachment(file, source) {
    if (!file) return;
    if (!IMAGE_TYPES.includes(file.type)) {
      toast('That file type is not supported. Send a JPG, PNG, GIF, WebP or AVIF.', 'error');
      return;
    }
    if (file.size > MAX_UPLOAD) {
      toast('That file is over 8 MB. Pick a smaller one?', 'error');
      return;
    }
    const isGif = file.type === 'image/gif';
    let dataUrl;
    let width = 0;
    let height = 0;
    let mime = file.type;
    let name = file.name || (isGif ? 'reaction.gif' : 'photo');
    let hint = isGif ? 'This GIF will animate in the chat.' : 'Add a caption, or just hit send.';

    try {
      if (isGif) {
        // Never re-encode animated GIFs — keep every frame.
        dataUrl = await fileToDataUrl(file);
        const img = await loadImageFromFile(file);
        width = img.naturalWidth || 0;
        height = img.naturalHeight || 0;
      } else {
        const img = await loadImageFromFile(file);
        const w = img.naturalWidth || 1;
        const h = img.naturalHeight || 1;
        const tooBig = Math.max(w, h) > 2200 || file.size > 2.5 * 1024 * 1024;
        if (tooBig) {
          // Shrink big phone photos so they send fast and don't eat the 8 MB limit.
          try {
            const scale = Math.min(1, 2048 / Math.max(w, h));
            const cw = Math.max(1, Math.round(w * scale));
            const ch = Math.max(1, Math.round(h * scale));
            const canvas = document.createElement('canvas');
            canvas.width = cw; canvas.height = ch;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, cw, ch);
            ctx.drawImage(img, 0, 0, cw, ch);
            dataUrl = canvas.toDataURL('image/jpeg', 0.86);
            width = cw; height = ch; mime = 'image/jpeg';
            if (!/\.jpe?g$/i.test(name)) name = name.replace(/\.[^.]+$/, '') + '.jpg';
            hint = 'Optimized for fast sending. Add a caption if you want.';
          } catch {
            dataUrl = await fileToDataUrl(file);
            width = w; height = h;
          }
        } else {
          dataUrl = await fileToDataUrl(file);
          width = w; height = h;
        }
      }
    } catch {
      toast('Could not read that image. Try another one?', 'error');
      return;
    }

    if (dataUrl.length > Math.ceil((MAX_UPLOAD * 4) / 3) + 1024) {
      toast('That file is still a little too big after optimizing. Try a smaller one?', 'error');
      return;
    }

    clearAttachment();
    state.pendingAttachment = { dataUrl, width, height, mime, name, hint, previewUrl: URL.createObjectURL(file), source };
    renderAttachTray();
    els.input.focus();
  }

  function submitComposer() {
    const text = els.input.value.trim();
    const attachment = state.pendingAttachment;
    if (!text && !attachment) return;
    if (attachment) {
      clearAttachment();
      resetComposer();
      sendAttachmentMessage(attachment, text);
    } else {
      resetComposer();
      sendTextMessage(text);
    }
    autosizeInput();
  }

  els.composer.addEventListener('submit', (e) => {
    e.preventDefault();
    submitComposer();
  });

  els.input.addEventListener('input', () => {
    autosizeInput();
    updateComposerState();
    sendTypingState();
  });

  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      // On touch keyboards Enter should insert a newline; only send with Enter on physical keyboards.
      const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
      if (coarse) return;
      e.preventDefault();
      submitComposer();
    }
  });

  els.input.addEventListener('paste', (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          prepareAttachment(file, 'paste');
          break;
        }
      }
    }
  });

  els.attachBtn.addEventListener('click', () => { closeGifSheet(); els.photoInput.click(); });
  els.photoInput.addEventListener('change', () => {
    const file = els.photoInput.files && els.photoInput.files[0];
    els.photoInput.value = '';
    prepareAttachment(file, 'photo');
  });

  els.gifUploadBtn.addEventListener('click', () => { els.gifInput.click(); });
  els.gifInput.addEventListener('change', () => {
    const file = els.gifInput.files && els.gifInput.files[0];
    els.gifInput.value = '';
    closeGifSheet();
    prepareAttachment(file, 'gif-upload');
  });

  els.attachRemove.addEventListener('click', () => clearAttachment());

  // 5-second video clips + voice notes
  els.videoBtn.addEventListener('click', () => { if (els.clipLayer.hidden) openVideoRecorder(); });
  els.clipClose.addEventListener('click', closeVideoRecorder);
  els.clipBackdrop.addEventListener('click', closeVideoRecorder);
  els.clipRecord.addEventListener('click', () => {
    const vn = state.videoNote;
    if (!vn) return;
    if (vn.phase === 'ready') startVideoRecording();
    else if (vn.phase === 'recording') stopVideoRecording();
  });
  els.clipRetake.addEventListener('click', retakeVideo);
  els.clipSend.addEventListener('click', submitVideoNote);
  els.clipCaption.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submitVideoNote(); }
  });

  els.micBtn.addEventListener('click', () => {
    if (state.voiceNote) stopVoiceRecording(); else startVoiceRecording();
  });
  els.recSend.addEventListener('click', () => stopVoiceRecording());
  els.recCancel.addEventListener('click', () => stopVoiceRecording({ cancel: true }));

  function sendTypingState() {
    const hasText = els.input.value.trim().length > 0;
    const now = Date.now();
    if (hasText) {
      if (!state.typingSent || now - state.lastTypingEmit > 900) {
        emitTyping(true);
      }
      clearTimeout(state.typingIdleTimer);
      state.typingIdleTimer = setTimeout(() => stopTyping(), TYPING_IDLE_MS);
    } else {
      stopTyping();
    }
  }

  function emitTyping(typing) {
    if (!state.connected) return;
    transport.emitTyping(typing);
    state.typingSent = typing;
    state.lastTypingEmit = Date.now();
  }

  function stopTyping(force = false) {
    clearTimeout(state.typingIdleTimer);
    if (!state.typingSent) return;
    if (force || state.connected) emitTyping(false);
    state.typingSent = false;
  }

  // -------------------------------------------------------------------------
  // Read receipts
  // -------------------------------------------------------------------------

  function markRead(force = false) {
    if (!state.connected || !state.session) return;
    if (!force && document.visibilityState !== 'visible') return;
    const now = Date.now();
    if (!force && now - state.lastReadEmitAt < 700) {
      clearTimeout(state.readTimer);
      state.readTimer = setTimeout(() => markRead(true), 750);
      return;
    }
    state.lastReadEmitAt = now;
    transport.markRead(state.session.code, now);
    if (state.member) state.member.lastReadAt = now;
  }

  /** Cloud mode: stamp "last seen" when the tab is hidden or closed, so the partner sees "last seen …". */
  function markSeenNow() {
    if (MODE !== 'cloud' || !transport || !state.session || !state.room) return;
    transport.markSeen(state.session.code);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      clearUnseen();
      if (state.session && state.room && !els.chat.hidden) {
        markRead(true);
        if (state.loaded) updateUnreadAfterReturn();
      }
    } else if (document.visibilityState === 'hidden') {
      stopTyping(true);
      markSeenNow();
    }
  });
  window.addEventListener('pagehide', markSeenNow);
  window.addEventListener('focus', () => {
    clearUnseen();
    if (state.session && state.room && !els.chat.hidden && isNearBottom(220)) markRead(true);
  });
  window.addEventListener('online', () => {
    if (state.loaded) refreshRoomIfNeeded();
  });

  function updateUnreadAfterReturn() {
    // Any "new messages" divider is no longer relevant once we're looking at the chat.
    if (state.unreadBoundaryId) {
      state.unreadBoundaryId = null;
      const divider = $('.msg-new-divider', els.messages);
      if (divider) divider.remove();
    }
  }

  // -------------------------------------------------------------------------
  // GIF picker
  // -------------------------------------------------------------------------

  function renderGifGrid() {
    if (!state.gifCatalog.length) {
      els.gifGrid.replaceChildren(el('p', { text: 'No reactions loaded yet. Upload a GIF from your phone instead.' }));
      return;
    }
    const items = state.gifCatalog.map((gif) => el('button', {
      type: 'button', class: 'gif-item', role: 'listitem', dataset: { gifId: gif.id },
      'aria-label': `Send GIF: ${gif.alt || gif.label}`,
    },
      el('img', { src: gif.url, alt: gif.alt || gif.label, loading: 'lazy', width: gif.width || 240, height: gif.height || 240 }),
      el('span', { class: 'gif-send-hint', text: 'send' }),
    ));
    els.gifGrid.replaceChildren(...items);
  }

  function openGifSheet() {
    if (!state.room) return;
    renderGifGrid();
    closeMenu();
    els.gifLayer.hidden = false;
    els.gifBtn.setAttribute('aria-expanded', 'true');
    const first = $('.gif-item', els.gifGrid);
    if (first) first.focus({ preventScroll: true });
  }

  function closeGifSheet() {
    if (els.gifLayer.hidden) return;
    els.gifLayer.hidden = true;
    els.gifBtn.setAttribute('aria-expanded', 'false');
  }

  els.gifBtn.addEventListener('click', () => {
    if (els.gifLayer.hidden) openGifSheet(); else closeGifSheet();
  });
  els.gifClose.addEventListener('click', closeGifSheet);
  els.gifBackdrop.addEventListener('click', closeGifSheet);
  els.gifGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('.gif-item');
    if (!btn) return;
    const gif = state.gifCatalog.find((g) => g.id === btn.dataset.gifId);
    if (gif) sendGif(gif);
  });

  // -------------------------------------------------------------------------
  // Menus, modals, lightbox
  // -------------------------------------------------------------------------

  function closeMenu() {
    hide(els.menuPop);
    els.menuBtn.setAttribute('aria-expanded', 'false');
  }
  els.menuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = els.menuPop.hidden;
    if (open) { renderMenuVault(); renderNotifyItem(); }
    els.menuPop.hidden = !open;
    els.menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  document.addEventListener('click', (e) => {
    if (!els.menuPop.hidden && !els.menuPop.contains(e.target) && e.target !== els.menuBtn) closeMenu();
  });

  // Swarm switcher (landing card, sidebar list, header menu)
  document.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;
    const forgetBtn = target.closest('[data-vault-forget]');
    if (forgetBtn) { e.preventDefault(); forgetVaultEntry(forgetBtn.dataset.vaultForget); return; }
    const openBtn = target.closest('[data-vault-code]');
    if (openBtn) {
      e.preventDefault();
      const entry = vaultFind(openBtn.dataset.vaultCode);
      if (entry) openVaultEntry(entry);
    }
  });

  function openModal(id) {
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.hidden = false;
    document.body.classList.add('modal-open');
    closeMenu();
    const focusTarget = $('.modal', modal) || modal;
    setTimeout(() => focusTarget.focus({ preventScroll: true }), 30);
  }
  function closeModal(id) {
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.hidden = true;
    if ($$('.modal-layer:not([hidden])').length === 0) document.body.classList.remove('modal-open');
  }
  function closeAllModals() {
    $$('.modal-layer').forEach((m) => { m.hidden = true; });
    document.body.classList.remove('modal-open');
  }

  function openInviteModal() {
    renderInviteUI(); // also refreshes the QR (local in cloud mode, /api/qr on the relay)
    openModal('invite-modal');
  }

  els.inviteBtn.addEventListener('click', openInviteModal);
  els.bannerInvite.addEventListener('click', openInviteModal);
  $('#menu-qr').addEventListener('click', openInviteModal);
  document.addEventListener('click', (e) => {
    const closer = e.target.closest('[data-close-modal]');
    if (closer) closeModal(closer.dataset.closeModal);
  });

  els.sideCopy.addEventListener('click', () => doCopyInvite());
  els.menuCopy.addEventListener('click', () => { closeMenu(); doCopyInvite(); });
  els.inviteCopy.addEventListener('click', () => doCopyInvite());
  els.sideShare.addEventListener('click', shareInvite);
  els.inviteShare.addEventListener('click', shareInvite);
  els.sideCode.addEventListener('click', () => doCopyInvite());

  async function doCopyInvite() {
    if (!state.room) return;
    const ok = await copyText(inviteUrl(state.room.code));
    toast(ok ? 'Invite link copied 🐝' : 'Could not copy — long-press the link to copy it.', ok ? '' : 'error');
  }

  // Lightbox
  function openLightbox(message) {
    if (!message || !message.url) return;
    els.lightboxImg.src = message.localUrl || message.url;
    els.lightboxImg.alt = message.name || (message.type === 'gif' ? 'reaction GIF' : 'shared photo');
    els.lightboxCaption.textContent = message.text ? `${message.text} · ${message.name || 'image'}` : (message.name || 'shared image');
    els.lightboxSave.href = message.url;
    els.lightboxSave.setAttribute('download', message.name || 'swarm-image');
    els.lightbox.hidden = false;
    document.body.classList.add('modal-open');
  }
  function hideLightbox() {
    if (!els.lightbox || els.lightbox.hidden) return;
    els.lightbox.hidden = true;
    els.lightboxImg.src = '';
    if ($$('.modal-layer:not([hidden])').length === 0) document.body.classList.remove('modal-open');
  }
  els.lightboxClose.addEventListener('click', hideLightbox);
  els.lightbox.addEventListener('click', (e) => {
    if (e.target === els.lightbox || e.target.classList.contains('lightbox-stage')) hideLightbox();
  });

  // Messages: delegated clicks
  els.messages.addEventListener('click', (e) => {
    const actionEl = e.target.closest('[data-action]');
    if (actionEl) {
      const action = actionEl.dataset.action;
      if (action === 'open-gifs') { openGifSheet(); return; }
      if (action === 'open-photo') { els.photoInput.click(); return; }
      if (action === 'copy-invite') { doCopyInvite(); return; }
      if (action === 'share-invite') { shareInvite(); return; }
      if (action === 'voice-toggle') {
        const bubble = actionEl.closest('.bubble-voice');
        if (bubble) toggleVoiceNote(bubble);
        return;
      }
      if (action === 'open-media') {
        const row = actionEl.closest('.msg-row');
        const message = row && state.messages.find((m) => m.id === row.dataset.id);
        // Only photos and GIFs open in the lightbox; clips and voice notes stay in the chat.
        if (message && isImageMessage(message)) openLightbox(message);
        return;
      }
    }
  });
  els.messages.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('bubble-media')) {
      e.preventDefault();
      e.target.click();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!els.lightbox.hidden) { hideLightbox(); return; }
    if (!els.clipLayer.hidden) { closeVideoRecorder(); return; }
    if (state.voiceNote) { stopVoiceRecording({ cancel: true }); return; }
    if (!els.gifLayer.hidden) { closeGifSheet(); els.gifBtn.focus(); return; }
    if ($$('.modal-layer:not([hidden])').length) { closeAllModals(); return; }
    if (!els.menuPop.hidden) { closeMenu(); els.menuBtn.focus(); }
  });

  // Starting another swarm — the current one stays in "your swarms" so you can come back to it.
  async function startAnotherSwarm() {
    closeMenu();
    const ok = window.confirm('Start a new swarm? This one stays saved in "your swarms" on this device, so you can switch back to it anytime.');
    if (!ok) return;
    if (state.room && state.member && state.session) rememberSwarm(vaultFromState());
    teardownSocket();
    clearSession();
    state.session = null;
    state.room = null;
    state.member = null;
    state.messages = [];
    state.loaded = false;
    state.renderedMemberIds = [];
    state.renderedPartnerId = null;
    showLanding({ tab: 'create' });
  }
  els.menuNew.addEventListener('click', startAnotherSwarm);
  els.newSwarmSide.addEventListener('click', startAnotherSwarm);

  // Android app download. Every download control on the page is a plain link to the APK on the
  // latest GitHub release (see the data in index.html), so tapping it just downloads the file on
  // desktop and on phones - there is no install prompt. The menu item only needs the popover to
  // close behind the download.
  els.menuDownload.addEventListener('click', closeMenu);
  if (els.menuNotify) els.menuNotify.addEventListener('click', onNotifyItemClick);
  renderNotifyItem();

  // -------------------------------------------------------------------------
  // Landing events
  // -------------------------------------------------------------------------

  els.tabs.forEach((tab) => {
    tab.addEventListener('click', () => setTab(tab.dataset.tab));
    tab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const next = tab.dataset.tab === 'create' ? 'join' : 'create';
      setTab(next, { focus: true });
    });
  });
  els.headerJoinBtn.addEventListener('click', () => {
    setTab('join');
    els.joinCode.focus();
    els.createForm.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => els.joinCode.focus({ preventScroll: true }), 350);
  });

  els.createForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    setFormError(els.createError, '');
    const hostName = els.createName.value.trim();
    const roomName = els.createRoom.value.trim();
    // The Duo / Group picker is cloud-only (the Node relay still makes two-person swarms).
    const checkedKind = els.createKinds.find((input) => input.checked);
    const kind = MODE === 'cloud' && checkedKind ? checkedKind.value : 'duo';
    if (!hostName) {
      setFormError(els.createError, 'Add your name so everyone knows who is buzzing.');
      els.createName.focus();
      return;
    }
    setLoading(els.createSubmit, true, 'Summoning bees…');
    try {
      const data = await transport.createRoom(hostName, roomName, kind);
      els.createForm.reset();
      await enterChat({ room: data.room, member: data.member, token: data.token });
    } catch (err) {
      setFormError(els.createError, formErrorMessage(err));
    } finally {
      setLoading(els.createSubmit, false);
    }
  });

  /** Landing-form error text: transport errors are already user-readable; the rest get a network hint. */
  function formErrorMessage(err) {
    const msg = (err && err.message) || '';
    if (!msg || msg === 'Failed to fetch' || /^NetworkError|Load failed/i.test(msg)) {
      return 'Could not reach the server. Check your connection and try again.';
    }
    return msg;
  }

  els.joinCode.addEventListener('input', () => {
    const raw = els.joinCode.value;
    const pos = els.joinCode.selectionStart;
    const upper = normalizeCode(raw);
    if (upper !== raw) {
      els.joinCode.value = upper;
      try { els.joinCode.setSelectionRange(Math.min(pos, upper.length), Math.min(pos, upper.length)); } catch { /* ignore */ }
    }
    setFormError(els.joinError, '');
    clearTimeout(state.previewTimer);
    if (upper.length === 6) state.previewTimer = setTimeout(() => previewCode(upper), 220);
    else hideInvitePreview();
  });
  els.joinCode.addEventListener('blur', () => {
    const code = normalizeCode(els.joinCode.value);
    if (code.length === 6) previewCode(code);
  });

  els.joinForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    setFormError(els.joinError, '');
    const code = normalizeCode(els.joinCode.value);
    const name = els.joinName.value.trim();
    if (code.length !== 6) { setFormError(els.joinError, 'A swarm code is exactly 6 characters.'); els.joinCode.focus(); return; }
    if (!name) { setFormError(els.joinError, 'Add your name so they know who just buzzed in.'); els.joinName.focus(); return; }
    setLoading(els.joinSubmit, true, 'Buzzing in…');
    try {
      const data = await transport.joinRoom(code, name);
      els.joinForm.reset();
      hideInvitePreview();
      await enterChat({ room: data.room, member: data.member, token: data.token });
    } catch (err) {
      setFormError(els.joinError, formErrorMessage(err));
      previewCode(code);
    } finally {
      setLoading(els.joinSubmit, false);
    }
  });

  // -------------------------------------------------------------------------
  // Boot
  // -------------------------------------------------------------------------

  async function loadGifCatalog() {
    try {
      const gifs = await transport.loadGifs();
      state.gifCatalog = Array.isArray(gifs) ? gifs : [];
    } catch { /* picker shows fallback text */ }
  }

  /**
   * Invite link shape for cloud mode: hosts with a rewrite rule (Netlify / Cloudflare Pages, see
   * public/_redirects) serve the app for /j/CODE, which the Android app also understands. Plain
   * static hosts (GitHub Pages) would 404 there, so those get ?j=CODE instead. Probe once at boot.
   */
  function probePathInvites() {
    if (MODE !== 'cloud') return;
    fetch(`${APP_BASE}j/PROBEZ`, { cache: 'no-store' })
      .then((res) => {
        const type = res.headers.get('content-type') || '';
        state.pathInvites = res.ok && /text\/html/i.test(type);
      })
      .catch(() => { state.pathInvites = false; })
      .then(() => {
        if (!state.pathInvites && state.room && !els.chat.hidden) renderInviteUI();
      });
  }

  function codeFromLocation() {
    // /j/CODE under any base path; the relay also accepts /join/CODE and /s/CODE.
    const pathRe = MODE === 'relay' ? /^\/(?:j|join|s)\/([A-Za-z0-9]{6})\/?$/ : /\/j\/([A-Za-z0-9]{6})\/?$/;
    const m = pathRe.exec(location.pathname);
    if (m) return normalizeCode(m[1]);
    // ?j=CODE or ?code=CODE for hosts without a rewrite rule (and for links people share from those).
    if (MODE === 'cloud') {
      let q = '';
      try {
        const params = new URLSearchParams(location.search);
        q = params.get('j') || params.get('code') || '';
      } catch { /* ignore */ }
      if (/^[A-Za-z0-9]{6}$/.test(q)) return normalizeCode(q);
    }
    return '';
  }

  async function boot() {
    transport = MODE === 'cloud' ? window.SwarmCloudTransport(CLOUD_CONFIG) : relayTransport;
    // Duo / Group choice only exists in cloud mode; the relay keeps making private duos.
    if (MODE === 'cloud' && els.kindPicker) show(els.kindPicker);
    // Clip + voice buttons only where the transport can upload them (cloud mode) and the browser can record.
    if (supportsClips()) {
      show(els.videoBtn);
      updateComposerState();
    }
    setTab('create');
    renderGifGrid();
    loadGifCatalog().then(() => { if (!els.gifLayer.hidden) renderGifGrid(); });
    const deepCode = codeFromLocation();
    const stored = loadSession();

    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register(`${APP_BASE}sw.js`).catch(() => { /* offline shell is a progressive enhancement */ });
      });
    }
    probePathInvites();

    if (stored && (!deepCode || deepCode === stored.code)) {
      // Resume the active swarm. Validate the stored session against the server first.
      state.session = stored;
      state.enterSeq += 1; // reserve a sequence so a landing action can't race this resume
      const seq = state.enterSeq;
      try {
        const data = await transport.resume(stored);
        if (seq !== state.enterSeq) return;
        await enterChat({
          room: data.room, member: data.member,
          token: data.token !== undefined ? data.token : stored.token,
        });
        return;
      } catch (err) {
        if (seq !== state.enterSeq) return;
        const status = err && err.status;
        if (status === 401 || status === 403 || status === 404 || status === 409) {
          forgetSwarm(stored.code);
          clearSession();
          state.session = null;
          showLanding({ tab: deepCode ? 'join' : 'create', code: deepCode, notice: 'Your old swarm is no longer available. Start a fresh one?' });
          return;
        }
        // Network hiccup: show landing but keep the session so a reload can resume.
        showLanding({ tab: deepCode ? 'join' : 'create', code: deepCode, notice: 'Could not reach your swarm. Check your connection, then reload.' });
        return;
      }
    }

    if (deepCode) {
      showLanding({ tab: 'join', code: deepCode });
    } else {
      showLanding({ tab: 'create' });
      if (stored) toast('You opened a new invite. Join it below — this will switch your active swarm on this device.');
    }
  }

  boot();
})();
