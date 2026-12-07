// =====================================================================
// network.js — PeerJS star topology.
//  * Host: owns PeerJS id "cs5-CODE", accepts up to 4 remote clients,
//    forwards every message to HostGame (host.js).
//  * Client: opens two DataConnections to the host:
//      "rel"   reliable + ordered  → events (chat, kills, buy, rounds…)
//      "unrel" unreliable/unordered → position input & world snapshots
//  * The host's own player talks to HostGame through a local loopback,
//    so host and clients run exactly the same client code.
//
// Message protocol (all JSON objects with a "t" field):
//  client → host: chat, team, ready, start, kick, pong, in, shoot, reload,
//                 switch, buy, drop, nade
//  host → client: welcome, reject, lobby, chat, start, spawn, inv, setpos,
//                 snap, round, roundgo, roundend, matchend, tolobby, kill,
//                 hurt, hitc, fx, msg, ping, kicked, bought
// =====================================================================
import { CONFIG, ICE_SERVERS, TURN_CREDENTIALS_URL } from './config.js';

/**
 * ICE servers for this session: the STUN/TURN list from config.js plus, if
 * TURN_CREDENTIALS_URL is set, TURN relay servers fetched from that link.
 * Loaded once and cached. hasTurn tells error messages whether a relay exists.
 */
let iceCache = null;
async function iceSetup() {
  if (iceCache) return iceCache;
  let servers = [...ICE_SERVERS];
  if (TURN_CREDENTIALS_URL) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      const res = await fetch(TURN_CREDENTIALS_URL, { signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const extra = await res.json();
      if (Array.isArray(extra)) servers = servers.concat(extra);
      else console.warn('TURN_CREDENTIALS_URL did not return a list of ICE servers');
    } catch (e) {
      console.warn('Could not load TURN servers from TURN_CREDENTIALS_URL:', e);
    }
  }
  const hasTurn = servers.some(s => [].concat(s.urls || s.url || []).some(u => /^turns?:/i.test(u)));
  iceCache = { servers, hasTurn };
  return iceCache;
}

async function peerOptions() {
  const { servers } = await iceSetup();
  return { ...CONFIG.PEER, config: { ...(CONFIG.PEER.config || {}), iceServers: servers } };
}

export function describePeerError(err) {
  switch (err && err.type) {
    case 'peer-unavailable': return 'Room code not found. Check the code and make sure the host is still in the lobby.';
    case 'network':
    case 'server-error':
    case 'socket-error':
    case 'socket-closed': return 'Could not reach the PeerJS signaling server. Check your internet connection and try again.';
    case 'browser-incompatible': return 'Your browser does not support WebRTC. Use a recent Chrome, Firefox, Edge or Safari.';
    case 'unavailable-id': return 'That room code is already taken. Please try again.';
    case 'webrtc': return 'Connection failed (WebRTC). Try another network, or ask the host to add a TURN server.';
    case 'disconnected': return 'Disconnected from the signaling server.';
    default: return 'Connection error: ' + ((err && (err.message || err.type)) || 'unknown');
  }
}

export class Network {
  constructor() {
    this.peer = null;
    this.isHost = false;
    this.selfId = null;
    this.code = null;
    this.host = null;          // HostGame instance (host only)
    this.clients = new Map();  // host only: peerId → {rel, unrel}
    this.hostConn = null;      // client only
    this.hostUnrel = null;
    this.closed = false;
    this.closeReason = null;
    this.onMessage = () => {}; // host→local player messages
    this.onClosed = () => {};  // connection to host lost
  }

  static randomCode() {
    let s = '';
    for (let i = 0; i < CONFIG.CODE_LENGTH; i++) s += CONFIG.CODE_CHARS[Math.floor(Math.random() * CONFIG.CODE_CHARS.length)];
    return s;
  }

  _checkPeerJS() {
    if (typeof window.Peer !== 'function') throw new Error('PeerJS failed to load. Check your internet connection / ad blocker and reload.');
  }

  // ------------------------------------------------------------- offline
  /** Practice mode: you are the host with no peers at all (works without internet). */
  createOffline() {
    this.isHost = true;
    this.offline = true;
    this.selfId = 'local-player';
    this.code = 'PRACTICE';
  }

  // ------------------------------------------------------------- host
  /** Creates the room. Resolves with the room code. */
  async createRoom() {
    this._checkPeerJS();
    const opts = await peerOptions(); // includes TURN relays when configured
    return new Promise((resolve, reject) => {
      let attempts = 0;
      const tryCreate = () => {
        const code = Network.randomCode();
        const peer = new window.Peer(CONFIG.ROOM_PREFIX + code, opts);
        let opened = false;
        const timer = setTimeout(() => {
          if (!opened) { peer.destroy(); reject(new Error('Timed out contacting the signaling server. Check your connection.')); }
        }, CONFIG.CONNECT_TIMEOUT);
        peer.on('open', id => {
          opened = true; clearTimeout(timer);
          this.peer = peer; this.isHost = true; this.selfId = id; this.code = code;
          this._setupHostPeer(peer);
          resolve(code);
        });
        peer.on('error', err => {
          if (opened) { console.warn('[host] peer error', err.type, err); return; }
          clearTimeout(timer);
          peer.destroy();
          if (err.type === 'unavailable-id' && ++attempts < 5) return tryCreate();
          reject(new Error(describePeerError(err)));
        });
      };
      tryCreate();
    });
  }

  _setupHostPeer(peer) {
    peer.on('connection', conn => {
      conn.on('open', () => {
        if (this.closed) { conn.close(); return; }
        if (conn.label === 'rel') this._acceptRel(conn);
        else if (conn.label === 'unrel') this._acceptUnrel(conn);
        else conn.close();
      });
      conn.on('error', e => console.warn('[host] conn error', e));
    });
    // stay registered on the signaling server so new players can join
    peer.on('disconnected', () => {
      if (this.closed) return;
      setTimeout(() => { try { if (!this.closed && peer.disconnected) peer.reconnect(); } catch { /* ignored */ } }, 1500);
    });
  }

  _acceptRel(conn) {
    const id = conn.peer;
    const reason = this.host ? this.host.onJoin(id, conn.metadata || {}) : 'Room is not ready.';
    if (reason) {
      try { conn.send({ t: 'reject', reason }); } catch { /* ignored */ }
      setTimeout(() => { conn.close(); const c = this.clients.get(id); if (c && !c.rel && c.unrel) { c.unrel.close(); this.clients.delete(id); } }, 800);
      return;
    }
    const c = this.clients.get(id) || {};
    c.rel = conn;
    this.clients.set(id, c);
    conn.on('data', d => this.host && this.host.onMessage(id, d));
    conn.on('close', () => this._dropClient(id));
    this.host.onJoined(id);
  }

  _acceptUnrel(conn) {
    const id = conn.peer;
    const c = this.clients.get(id) || {};
    c.unrel = conn;
    this.clients.set(id, c);
    conn.on('data', d => this.host && this.host.onMessage(id, d));
  }

  _dropClient(id) {
    const c = this.clients.get(id);
    if (!c) return;
    this.clients.delete(id);
    try { c.rel && c.rel.close(); } catch { /* ignored */ }
    try { c.unrel && c.unrel.close(); } catch { /* ignored */ }
    if (this.host && !this.closed) this.host.onLeave(id);
  }

  /** Host: send to one player (self = loopback). */
  sendTo(id, msg, unreliable = false) {
    if (id === this.selfId) { queueMicrotask(() => this.onMessage(msg)); return; }
    const c = this.clients.get(id);
    if (!c || !c.rel) return;
    const conn = unreliable && c.unrel && c.unrel.open ? c.unrel : c.rel;
    if (conn.open) { try { conn.send(msg); } catch (e) { console.warn('send failed', e); } }
  }

  /** Host: send to everyone (including the host's own player). */
  broadcast(msg, unreliable = false, exceptId = null) {
    if (exceptId !== this.selfId) this.sendTo(this.selfId, msg);
    for (const id of this.clients.keys()) if (id !== exceptId) this.sendTo(id, msg, unreliable);
  }

  kick(id) {
    setTimeout(() => this._dropClient(id), 300);
  }

  // ------------------------------------------------------------- client
  /** Joins a room. Resolves with the host's "welcome" message. */
  async joinRoom(code, name, password) {
    this._checkPeerJS();
    const opts = await peerOptions();
    const { hasTurn } = await iceSetup();
    // explain the failure depending on whether a TURN relay was available
    const unreachable = hasTurn
      ? 'Connection failed even through the TURN relay. Check the TURN credentials in js/config.js, or that the host is still in the room.'
      : 'Connection failed: your network and the host\'s network can\'t connect directly (common on mobile data, school/work Wi-Fi or strict routers). ' +
        'Try both players on the same Wi-Fi or a phone hotspot — or the game owner can add a free TURN relay in js/config.js (see README).';
    return new Promise((resolve, reject) => {
      const hostId = CONFIG.ROOM_PREFIX + code.toUpperCase();
      const peer = new window.Peer(opts);
      this.peer = peer; this.isHost = false;
      let settled = false;
      const fail = msg => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        this.destroy();
        reject(new Error(msg));
      };
      const timer = setTimeout(() => fail(unreachable), CONFIG.CONNECT_TIMEOUT);
      // fail fast when WebRTC itself gives up instead of waiting for the timeout
      const watchIce = conn => {
        const pc = conn && conn.peerConnection;
        if (!pc) return;
        pc.addEventListener('iceconnectionstatechange', () => {
          if (pc.iceConnectionState === 'failed') fail(unreachable);
        });
      };

      peer.on('error', err => { if (!settled) fail(describePeerError(err)); else console.warn('[client] peer error', err.type); });
      peer.on('open', id => {
        this.selfId = id;
        const rel = peer.connect(hostId, { label: 'rel', reliable: true, serialization: 'json', metadata: { name, password } });
        this.hostConn = rel;
        watchIce(rel);
        setTimeout(() => watchIce(rel), 0); // peerConnection may be created a tick later
        rel.on('open', () => {
          const unrel = peer.connect(hostId, { label: 'unrel', reliable: false, serialization: 'json' });
          this.hostUnrel = unrel;
          unrel.on('data', d => this.onMessage(d));
          unrel.on('error', e => console.warn('[client] unrel error', e));
        });
        rel.on('data', d => {
          if (!settled) {
            if (d && d.t === 'reject') return fail(d.reason || 'Rejected by host.');
            if (d && d.t === 'welcome') { settled = true; clearTimeout(timer); resolve(d); }
          }
          this.onMessage(d);
        });
        rel.on('close', () => {
          if (!settled) return fail('Connection closed by the host.');
          if (!this.closed) { const r = this.closeReason || 'Host left the game.'; this.destroy(); this.onClosed(r); }
        });
        rel.on('error', e => console.warn('[client] rel error', e));
      });
    });
  }

  /** Local player → host. On the host this is a loopback call. */
  send(msg, unreliable = false) {
    if (this.closed) return;
    if (this.isHost) { queueMicrotask(() => this.host && this.host.onMessage(this.selfId, msg)); return; }
    const conn = unreliable && this.hostUnrel && this.hostUnrel.open ? this.hostUnrel : this.hostConn;
    if (conn && conn.open) { try { conn.send(msg); } catch (e) { console.warn('send failed', e); } }
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    if (this.host) { this.host.destroy(); this.host = null; }
    for (const c of this.clients.values()) {
      try { c.rel && c.rel.close(); } catch { /* ignored */ }
      try { c.unrel && c.unrel.close(); } catch { /* ignored */ }
    }
    this.clients.clear();
    try { this.hostConn && this.hostConn.close(); } catch { /* ignored */ }
    try { this.hostUnrel && this.hostUnrel.close(); } catch { /* ignored */ }
    try { this.peer && this.peer.destroy(); } catch { /* ignored */ }
  }
}
