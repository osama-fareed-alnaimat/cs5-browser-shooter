// =====================================================================
// host.js — authoritative game logic. Runs ONLY in the host's browser.
// Owns HP, damage, hit detection (with lag compensation), kills, money,
// inventories, rounds, timers, grenades, dropped weapons and snapshots.
// =====================================================================
import { CONFIG, ECONOMY, WEAPONS, ARMOR, MEDKIT, HEADSHOT_DAMAGE, MOVE, BUY_ITEMS } from './config.js';
import { SPAWNS, ALL_SPAWNS, raycastMap, rayAABB, inSpawnZone, MAP_BOUNDS, bodyBlocked, MAPS, setMap } from './map.js';
import { BotBrain, updateBot, botBuy, BOT_NAMES, BOT_TUNING } from './bots.js';

const now = () => performance.now();
const r2 = v => Math.round(v * 100) / 100;
const r3 = v => Math.round(v * 1000) / 1000;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const isVec = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

function sanitizeText(s, max) {
  return String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function defaultInv() {
  return { primary: null, secondary: 'pistol', grenades: 0, medkits: 0, slot: 2, ammo: { pistol: { mag: WEAPONS.pistol.mag, reserve: WEAPONS.pistol.reserve } } };
}

/** Runs fn at hz using a Worker timer (not throttled in background tabs), with setInterval fallback. */
function startTicker(fn, hz) {
  try {
    const src = 'let id=null;onmessage=e=>{clearInterval(id);if(e.data>0)id=setInterval(()=>postMessage(0),e.data);};';
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const w = new Worker(url);
    w.onmessage = fn;
    w.postMessage(1000 / hz);
    return { stop() { w.terminate(); URL.revokeObjectURL(url); } };
  } catch {
    const id = setInterval(fn, 1000 / hz);
    return { stop() { clearInterval(id); } };
  }
}

export class HostGame {
  /**
   * @param {import('./network.js').Network} net
   * @param {string} hostName
   * @param {{password:string, mode:string, roundsToWin:number}} settings
   */
  constructor(net, hostName, settings) {
    this.net = net;
    this.hostId = net.selfId;
    this.settings = {
      password: sanitizeText(settings.password, 32),
      mode: settings.mode === 'ffa' ? 'ffa' : 'teams',
      roundsToWin: clamp(Math.floor(+settings.roundsToWin) || CONFIG.DEFAULT_ROUNDS_TO_WIN, 1, 30),
      freeWeapons: !!settings.freeWeapons, // everything costs $0 and can be bought any time
      map: MAPS[settings.map] ? settings.map : 'classic', // chosen map (host can change it in the lobby)
    };
    this.players = new Map();
    this.phase = 'lobby';
    this.phaseEnd = 0;
    this.round = 0;
    this.score = { CT: 0, T: 0 };
    this.roundStartTime = 0;
    this.matchWinner = null;
    this.abortMatch = false;
    this.nades = [];
    this.drops = [];
    this.nextEntity = 1;
    this.lastPing = 0;
    this.lastTick = now();

    const host = this._newPlayer(this.hostId, sanitizeText(hostName, 16) || 'Host');
    host.ready = true;
    this.players.set(this.hostId, host);

    this.ticker = startTicker(() => this.tick(), CONFIG.TICK_RATE);
  }

  get teams() { return this.settings.mode === 'teams'; }

  destroy() {
    this.ticker && this.ticker.stop();
    this.ticker = null;
    clearTimeout(this.startTimer);
    this.startTimer = null;
  }

  _newPlayer(id, name) {
    return {
      id, name, pref: 'auto', team: this.teams ? 'CT' : 'FFA', ready: false, ping: 0,
      alive: false, hp: 100, armor: 0, money: ECONOMY.START, kills: 0, deaths: 0,
      pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, crouch: false,
      sp: 0, lastInTime: 0, lastCorrection: 0, history: [],
      inv: defaultInv(), lastShot: 0, reloadEnd: 0, respawnAt: 0, spawnTime: 0,
    };
  }

  /** Adds a computer-controlled player (lobby only). Returns false if the room is full. */
  addBot(difficulty = 'normal') {
    if (this.players.size >= CONFIG.MAX_PLAYERS || this.phase !== 'lobby') return false;
    let n = 0;
    while (this.players.has('bot-' + n)) n++;
    const id = 'bot-' + n;
    const used = new Set([...this.players.values()].map(p => p.name));
    const name = BOT_NAMES.find(b => !used.has(b)) || this._uniqueName('Bot');
    const p = this._newPlayer(id, name);
    p.isBot = true;
    p.ready = true;
    p.vel = { x: 0, y: 0, z: 0 };
    p.bot = new BotBrain(difficulty);
    this.players.set(id, p);
    this._system(`${name} (${p.bot.level}) joined the room.`);
    this.net.broadcast({ t: 'joined', name });
    this._broadcastLobby();
    return true;
  }

  _uniqueName(name) {
    const names = new Set([...this.players.values()].map(p => p.name));
    if (!names.has(name)) return name;
    for (let i = 2; ; i++) if (!names.has(`${name}${i}`)) return `${name}${i}`.slice(0, 18);
  }

  // =============================================================== connection events
  /** Returns a rejection reason, or null to accept. */
  onJoin(id, meta) {
    if (this.players.size >= CONFIG.MAX_PLAYERS) return `Room is full (${CONFIG.MAX_PLAYERS}/${CONFIG.MAX_PLAYERS} players).`;
    if (this.settings.password && String(meta.password || '') !== this.settings.password) return 'Wrong password.';
    const name = this._uniqueName(sanitizeText(meta.name, 16) || 'Player');
    this.players.set(id, this._newPlayer(id, name));
    return null;
  }

  onJoined(id) {
    const p = this.players.get(id);
    if (!p) return;
    this.net.sendTo(id, { t: 'welcome', id, hostId: this.hostId, settings: this._publicSettings() });
    this._system(`${p.name} joined the room.`);
    this.net.broadcast({ t: 'joined', name: p.name }, false, id); // join sound for everyone else
    if (this.phase !== 'lobby') {
      // late joiner: put on smaller team; FFA spawns right away, teams wait for next round
      if (this.teams) {
        const ct = this._teamList('CT').length, t = this._teamList('T').length;
        p.team = ct <= t ? 'CT' : 'T';
      } else p.team = 'FFA';
      this.net.sendTo(id, { t: 'start', mode: this.settings.mode, map: this.settings.map });
      if (!this.teams && (this.phase === 'live' || this.phase === 'freeze')) this._spawn(p, this._ffaSpawn(), true);
      else this._sendInv(p, true);
    }
    this._broadcastLobby();
  }

  onLeave(id) {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    this._system(`${p.name} left the room.`);
    this._broadcastLobby();
    if (this.phase === 'lobby') return;
    if (this.teams) this._checkRoundEnd();
    else if (this.players.size < 2 && this.phase !== 'over') this._matchOver(this._ffaLeader());
  }

  _publicSettings() {
    return { mode: this.settings.mode, roundsToWin: this.settings.roundsToWin, hasPassword: !!this.settings.password, freeWeapons: this.settings.freeWeapons, map: this.settings.map };
  }

  _broadcastLobby() {
    this.net.broadcast({
      t: 'lobby', hostId: this.hostId, phase: this.phase, settings: this._publicSettings(),
      players: [...this.players.values()].map(p => ({ id: p.id, name: p.name, pref: p.pref, team: p.team, ready: p.ready, ping: p.ping, bot: !!p.isBot })),
    });
  }

  _system(text) { this.net.broadcast({ t: 'chat', name: '', system: true, text }); }

  // =============================================================== messages
  onMessage(id, m) {
    const p = this.players.get(id);
    if (!p || !m || typeof m.t !== 'string') return;
    switch (m.t) {
      case 'chat': {
        const text = sanitizeText(m.text, 120);
        if (text) this.net.broadcast({ t: 'chat', name: p.name, team: p.team, text });
        break;
      }
      case 'team':
        if (this.phase === 'lobby' && ['CT', 'T', 'auto'].includes(m.team)) { p.pref = m.team; this._broadcastLobby(); }
        break;
      case 'ready':
        if (this.phase === 'lobby') { p.ready = !!m.ready; this._broadcastLobby(); }
        break;
      case 'start':
        if (id === this.hostId && this.phase === 'lobby') {
          const ready = [...this.players.values()].filter(q => q.ready).length;
          if (ready >= CONFIG.MIN_READY_TO_START) this.countdownStart();
          else this.net.sendTo(id, { t: 'msg', text: `Need at least ${CONFIG.MIN_READY_TO_START} ready players.` });
        }
        break;
      case 'kick':
        if (id === this.hostId && m.id !== this.hostId && this.players.has(m.id)) {
          if (this.players.get(m.id).isBot) { this.onLeave(m.id); break; }
          this.net.sendTo(m.id, { t: 'kicked' });
          this.net.kick(m.id);
        }
        break;
      case 'setmap':
        // host picks the map in the lobby
        if (id === this.hostId && this.phase === 'lobby' && !this.startTimer && MAPS[m.map]) { this.settings.map = m.map; this._broadcastLobby(); }
        break;
      case 'skipcountdown':
        // host pressed Continue during the map preview: start right away
        if (id === this.hostId && this.startTimer && this.phase === 'lobby') {
          clearTimeout(this.startTimer);
          this.startTimer = null;
          this._startMatch();
        }
        break;
      case 'addbot':
        if (id === this.hostId && !this.addBot(m.difficulty)) {
          this.net.sendTo(id, { t: 'msg', text: 'Room is full.' });
        }
        break;
      case 'botteam':
        // host can move a bot between teams in the lobby
        if (id === this.hostId && this.phase === 'lobby') {
          const b = this.players.get(m.id);
          if (b && b.isBot && ['CT', 'T', 'auto'].includes(m.team)) { b.pref = m.team; this._broadcastLobby(); }
        }
        break;
      case 'pong':
        if (Number.isFinite(m.ts)) p.ping = Math.round(clamp(now() - m.ts, 0, 9999));
        break;
      case 'in': this._onInput(p, m); break;
      case 'shoot': this._onShoot(p, m); break;
      case 'reload': this._onReload(p); break;
      case 'switch':
        if ([1, 2, 3, 4].includes(m.slot) && this._weaponIn(p, m.slot)) { p.inv.slot = m.slot; p.reloadEnd = 0; }
        break;
      case 'buy': this._onBuy(p, m.item); break;
      case 'drop': this._onDrop(p); break;
      case 'heal': this._onHeal(p); break;
      case 'nade': this._onNade(p, m); break;
    }
  }

  // =============================================================== match flow
  _teamList(team) { return [...this.players.values()].filter(p => p.team === team); }

  _balanceTeams() {
    const list = [...this.players.values()];
    for (const p of list) p.team = p.pref === 'auto' ? null : p.pref;
    for (const p of shuffle(list.filter(p => !p.team))) {
      p.team = this._teamList('CT').length <= this._teamList('T').length ? 'CT' : 'T';
    }
    // enforce max difference of 1 (move "auto" players first)
    for (let guard = 0; guard < 10; guard++) {
      const ct = this._teamList('CT'), t = this._teamList('T');
      if (Math.abs(ct.length - t.length) <= 1) break;
      const big = ct.length > t.length ? ct : t;
      const mover = big.find(p => p.pref === 'auto') || big[big.length - 1];
      mover.team = mover.team === 'CT' ? 'T' : 'CT';
    }
  }

  /** Tells everyone the match is about to start (start sound + countdown), then starts it. */
  countdownStart() {
    if (this.startTimer || this.phase !== 'lobby') return;
    const ms = CONFIG.START_COUNTDOWN * 1000;
    setMap(this.settings.map); // load the chosen map now so the preview shows it
    this.net.broadcast({ t: 'starting', ms, map: this.settings.map });
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      if (this.phase === 'lobby' && this.ticker) this._startMatch();
    }, ms);
  }

  _startMatch() {
    if (this.teams) this._balanceTeams();
    for (const p of this.players.values()) {
      if (!this.teams) p.team = 'FFA';
      p.kills = 0; p.deaths = 0; p.money = ECONOMY.START; p.armor = 0; p.alive = false;
      p.inv = defaultInv();
    }
    this.score = { CT: 0, T: 0 };
    this.round = 0;
    this.matchWinner = null;
    this.abortMatch = false;
    setMap(this.settings.map);
    this.net.broadcast({ t: 'start', mode: this.settings.mode, map: this.settings.map });
    this._broadcastLobby();
    if (this.teams) this._newRound();
    else {
      this.phase = 'freeze';
      this.phaseEnd = now() + 3000;
      this.drops = []; this.nades = [];
      const spots = shuffle([...ALL_SPAWNS]);
      let i = 0;
      for (const p of this.players.values()) this._spawn(p, spots[i++ % spots.length], true);
      this.net.broadcast({ t: 'round', n: 1, ph: 'freeze', mode: 'ffa' });
    }
  }

  _newRound() {
    const t = now();
    this.round++;
    this.phase = 'freeze';
    this.phaseEnd = t + CONFIG.FREEZE_TIME * 1000;
    this.drops = []; this.nades = [];
    for (const team of ['CT', 'T']) {
      const spots = shuffle([...SPAWNS[team]]);
      this._teamList(team).forEach((p, i) => this._spawn(p, spots[i % spots.length], !p.alive || this.round === 1));
    }
    this.net.broadcast({ t: 'round', n: this.round, ph: 'freeze', mode: 'teams' });
  }

  /** Spawns a player. resetInv: lose everything (died last round). */
  _spawn(p, spot, resetInv) {
    const t = now();
    if (resetInv) { p.inv = defaultInv(); p.armor = 0; }
    else {
      // survivors keep weapons; refill ammo
      for (const [w, a] of Object.entries(p.inv.ammo)) {
        if (w === p.inv.primary || w === p.inv.secondary) { a.mag = WEAPONS[w].mag; a.reserve = WEAPONS[w].reserve; }
      }
      p.inv.slot = p.inv.primary ? 1 : 2;
    }
    p.alive = true; p.hp = p.isBot ? BOT_TUNING.health : 100;
    p.pos = { x: spot.x, y: spot.y, z: spot.z };
    p.yaw = spot.yaw; p.pitch = 0; p.crouch = false;
    p.sp++;
    p.history = [];
    p.reloadEnd = 0; p.respawnAt = 0;
    p.lastInTime = t; p.spawnTime = t;
    this.net.sendTo(p.id, { t: 'spawn', p: [spot.x, spot.y, spot.z], yaw: spot.yaw, sp: p.sp });
    this._sendInv(p, true);
    if (p.isBot) {
      p.vel = { x: 0, y: 0, z: 0 };
      p.bot.reset();
      botBuy(this, p);
    }
  }

  _ffaSpawn() {
    // choose the spawn farthest from living players
    const alive = [...this.players.values()].filter(p => p.alive);
    let best = ALL_SPAWNS[0], bestD = -1;
    for (const s of shuffle([...ALL_SPAWNS])) {
      let d = Infinity;
      for (const p of alive) d = Math.min(d, Math.hypot(p.pos.x - s.x, p.pos.z - s.z));
      if (d > bestD) { bestD = d; best = s; }
    }
    return best;
  }

  _ffaLeader() {
    let best = null;
    for (const p of this.players.values()) if (!best || p.kills > best.kills) best = p;
    return best;
  }

  _endRound(winner, reason) {
    if (this.phase !== 'live' && this.phase !== 'freeze') return;
    this.phase = 'end';
    this.phaseEnd = now() + CONFIG.ROUND_END_TIME * 1000;
    this.score[winner]++;
    for (const p of this.players.values()) {
      this._addMoney(p, p.team === winner ? ECONOMY.ROUND_WIN : ECONOMY.ROUND_LOSS);
    }
    this.matchWinner = this.score[winner] >= this.settings.roundsToWin || this.abortMatch ? winner : null;
    this.net.broadcast({ t: 'roundend', winner, reason, sc: [this.score.CT, this.score.T] });
  }

  _checkRoundEnd() {
    if (!this.teams || this.phase === 'lobby' || this.phase === 'over') return;
    const ct = this._teamList('CT'), t = this._teamList('T');
    if (ct.length === 0 || t.length === 0) {
      // a whole team left: the match cannot continue
      this.abortMatch = true;
      const winner = ct.length ? 'CT' : 'T';
      if (this.phase === 'live' || this.phase === 'freeze') this._endRound(winner, 'forfeit');
      else this.matchWinner = winner;
      return;
    }
    if (this.phase !== 'live') return;
    const aliveCT = ct.filter(p => p.alive).length, aliveT = t.filter(p => p.alive).length;
    if (aliveCT === 0 && aliveT === 0) this._endRound('CT', 'draw');
    else if (aliveCT === 0) this._endRound('T', 'elimination');
    else if (aliveT === 0) this._endRound('CT', 'elimination');
  }

  _matchOver(winnerPlayer) {
    this.phase = 'over';
    this.phaseEnd = now() + CONFIG.MATCH_END_TIME * 1000;
    let winner;
    if (this.teams) winner = this.matchWinner || (this.score.CT >= this.score.T ? 'CT' : 'T');
    else winner = winnerPlayer ? winnerPlayer.name : '';
    const stats = [...this.players.values()]
      .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths)
      .map(p => ({ id: p.id, name: p.name, team: p.team, kills: p.kills, deaths: p.deaths }));
    this.net.broadcast({ t: 'matchend', mode: this.settings.mode, winner, sc: [this.score.CT, this.score.T], stats });
  }

  _toLobby() {
    this.phase = 'lobby';
    this.drops = []; this.nades = [];
    for (const p of this.players.values()) { p.ready = p.id === this.hostId; p.alive = false; }
    this.net.broadcast({ t: 'tolobby' });
    this._broadcastLobby();
  }

  _addMoney(p, amount) { p.money = clamp(p.money + amount, 0, ECONOMY.MAX); }

  _canFight() { return this.phase === 'live' || this.phase === 'end'; }

  _canBuy(p, t = now()) {
    if (!p.alive) return false;
    if (this.settings.freeWeapons) return this.phase !== 'over' && this.phase !== 'lobby';
    if (this.teams) {
      const window = this.phase === 'freeze' || (this.phase === 'live' && t - this.roundStartTime < CONFIG.BUY_TIME * 1000);
      return window && inSpawnZone(p.team, p.pos);
    }
    return (this.phase === 'live' || this.phase === 'freeze') && t - p.spawnTime < CONFIG.FFA_BUY_TIME * 1000;
  }

  // =============================================================== player actions
  _onInput(p, m) {
    if (Number.isFinite(m.y)) p.yaw = m.y;
    if (Number.isFinite(m.pi)) p.pitch = clamp(m.pi, -1.6, 1.6);
    if (!p.alive || m.sp !== p.sp || !isVec(m.p)) return;
    if (this.phase === 'freeze' || this.phase === 'over' || this.phase === 'lobby') return;
    const t = now();
    const dt = clamp((t - p.lastInTime) / 1000, 0.001, 1);
    const [x, y, z] = m.p;
    const dh = Math.hypot(x - p.pos.x, z - p.pos.z), dv = Math.abs(y - p.pos.y);
    const inBounds = x > MAP_BOUNDS.minX - 0.5 && x < MAP_BOUNDS.maxX + 0.5 && z > MAP_BOUNDS.minZ - 0.5 && z < MAP_BOUNDS.maxZ + 0.5 && y > -2 && y < 8;
    const crouch = !!m.c;
    const inWall = bodyBlocked(x, y + 0.05, z, MOVE.RADIUS * 0.6, (crouch ? MOVE.CROUCH_HEIGHT : MOVE.STAND_HEIGHT) - 0.1);
    // anti-cheat: reject impossible speed / teleport / wall clipping
    if (dh > MOVE.RUN_SPEED * 1.5 * dt + 0.75 || dv > 25 * dt + 1.2 || !inBounds || inWall) {
      if (t - p.lastCorrection > 250) {
        p.lastCorrection = t;
        this.net.sendTo(p.id, { t: 'setpos', p: [p.pos.x, p.pos.y, p.pos.z], sp: p.sp });
      }
      p.lastInTime = t;
      return;
    }
    p.pos.x = x; p.pos.y = y; p.pos.z = z;
    p.crouch = crouch;
    p.lastInTime = t;
  }

  _weaponIn(p, slot) {
    if (slot === 1) return p.inv.primary;
    if (slot === 2) return p.inv.secondary;
    if (slot === 3) return 'knife';
    if (slot === 4) return p.inv.grenades > 0 ? 'grenade' : null;
    return null;
  }

  _sendInv(p, force = false) {
    this.net.sendTo(p.id, { t: 'inv', inv: JSON.parse(JSON.stringify(p.inv)), fs: force });
  }

  _onReload(p) {
    const wid = this._weaponIn(p, p.inv.slot), w = WEAPONS[wid];
    const a = p.inv.ammo[wid];
    if (!w || !w.mag || !a || p.reloadEnd || a.mag >= w.mag || a.reserve <= 0) return;
    p.reloadEnd = now() + w.reload * 1000 - 150; // small tolerance for network jitter
  }

  _eye(p, crouch = p.crouch) { return p.pos.y + (crouch ? MOVE.EYE_CROUCH : MOVE.EYE_STAND); }

  /** Interpolated past state of a player (lag compensation). */
  _stateAt(q, t) {
    const h = q.history;
    const cur = { x: q.pos.x, y: q.pos.y, z: q.pos.z, c: q.crouch };
    if (!h.length || t >= h[h.length - 1].t) return cur;
    if (t <= h[0].t) return h[0];
    for (let i = h.length - 2; i >= 0; i--) {
      if (h[i].t <= t) {
        const a = h[i], b = h[i + 1], k = (t - a.t) / Math.max(1, b.t - a.t);
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k, c: k < 0.5 ? a.c : b.c };
      }
    }
    return cur;
  }

  /** Ray vs a player's head and body boxes. Returns {dist, head} or null. */
  _hitTest(o, d, s) {
    const H = s.c ? MOVE.CROUCH_HEIGHT : MOVE.STAND_HEIGHT, hs = MOVE.HEAD_SIZE / 2, r = MOVE.RADIUS;
    const head = rayAABB(o, d, [s.x - hs, s.y + H - MOVE.HEAD_SIZE, s.z - hs], [s.x + hs, s.y + H, s.z + hs]);
    const body = rayAABB(o, d, [s.x - r, s.y, s.z - r], [s.x + r, s.y + H - MOVE.HEAD_SIZE, s.z + r]);
    if (head >= 0 && (body < 0 || head <= body)) return { dist: head, head: true };
    if (body >= 0) return { dist: body, head: false };
    return null;
  }

  _onShoot(p, m) {
    const wid = m.w, w = WEAPONS[wid];
    if (!w || wid === 'grenade' || !p.alive || !this._canFight() || !isVec(m.d)) return;
    const t = now();
    if (this._weaponIn(p, p.inv.slot) !== wid || p.reloadEnd > t) { this._sendInv(p); return; }
    if (t - p.lastShot < w.fireInterval * 1000 * 0.6) return; // fire-rate check
    if (w.mag) {
      const a = p.inv.ammo[wid];
      if (!a || a.mag <= 0) { this._sendInv(p); return; }      // ammo check
      a.mag--;
    }
    p.lastShot = t;
    const len = Math.hypot(m.d[0], m.d[1], m.d[2]) || 1;
    const d = [m.d[0] / len, m.d[1] / len, m.d[2] / len];
    const o = [p.pos.x, this._eye(p), p.pos.z];
    const range = w.range || 200;
    const wallDist = raycastMap(o, d, range);

    // lag compensation: rewind other players by this client's ping (max 200ms)
    const rewindT = t - Math.min(p.ping, CONFIG.MAX_LAG_COMP);
    let best = null;
    for (const q of this.players.values()) {
      if (q === p || !q.alive) continue;
      if (this.teams && q.team === p.team) continue; // no friendly fire
      const h = this._hitTest(o, d, this._stateAt(q, rewindT));
      if (h && h.dist < wallDist && (!best || h.dist < best.dist)) best = { q, ...h };
    }
    const end = best ? best.dist : wallDist;
    if (wid !== 'knife') {
      this.net.broadcast({ t: 'fx', k: 'shot', id: p.id, w: wid, o: o.map(r2), e: o.map((v, i) => r2(v + d[i] * end)) }, true, p.id);
    } else {
      this.net.broadcast({ t: 'fx', k: 'knife', id: p.id, o: o.map(r2) }, true, p.id);
    }
    if (best) {
      let dmg = w.damage;
      if (w.falloff) {
        const f = w.falloff, k = clamp((best.dist - f.start) / (f.end - f.start), 0, 1);
        dmg *= 1 - k * (1 - f.min);
      }
      // knife kills with any hit; every other gun: headshots deal a flat HEADSHOT_DAMAGE
      if (w.oneHitKill) dmg = 9999;
      else if (best.head) dmg = HEADSHOT_DAMAGE;
      this._damage(best.q, dmg, p, wid, best.head, o);
    }
  }

  _damage(victim, dmg, attacker, wid, headshot, src) {
    if (!victim.alive) return;
    if (attacker && attacker.isBot && attacker !== victim) dmg *= BOT_TUNING.damageMult; // weak noob bots
    if (victim.armor > 0) {
      const absorbed = dmg * ARMOR.reduction;
      dmg -= absorbed;
      victim.armor = Math.max(0, victim.armor - absorbed);
    }
    dmg = Math.max(1, Math.round(dmg));
    victim.hp -= dmg;
    const killed = victim.hp <= 0;
    if (victim.isBot && attacker && attacker !== victim) victim.bot.alert = { id: attacker.id, t: now() };
    this.net.sendTo(victim.id, { t: 'hurt', from: [r2(src[0]), r2(src[2])], dmg });
    if (attacker && attacker !== victim) this.net.sendTo(attacker.id, { t: 'hitc', hs: headshot, k: killed });
    if (killed) this._kill(victim, attacker, wid, headshot);
  }

  _kill(victim, killer, wid, headshot) {
    victim.alive = false;
    victim.hp = 0;
    victim.deaths++;
    if (killer && killer !== victim) { killer.kills++; this._addMoney(killer, ECONOMY.KILL); }
    // drop primary weapon on death
    if (victim.inv.primary) this._dropWeapon(victim, victim.inv.primary, victim.pos, null);
    victim.inv = defaultInv();
    victim.armor = 0;
    victim.reloadEnd = 0;
    this.net.broadcast({
      t: 'kill', w: wid, hs: !!headshot,
      kid: killer ? killer.id : null, k: killer ? killer.name : '', kt: killer ? killer.team : '',
      vid: victim.id, v: victim.name, vt: victim.team,
    });
    if (!this.teams) {
      victim.respawnAt = now() + CONFIG.FFA_RESPAWN * 1000;
      if (killer && killer.kills >= CONFIG.FFA_KILL_LIMIT && this.phase !== 'over') this._matchOver(killer);
    } else this._checkRoundEnd();
  }

  _dropWeapon(p, wid, at, byId) {
    const a = p.inv.ammo[wid] || { mag: WEAPONS[wid].mag, reserve: WEAPONS[wid].reserve };
    this.drops.push({ id: this.nextEntity++, w: wid, x: at.x, y: at.y, z: at.z, ammo: { ...a }, by: byId, until: now() + 1200 });
    delete p.inv.ammo[wid];
    if (p.inv.primary === wid) p.inv.primary = null;
  }

  /** H key: use a medkit (+50 HP, up to 100). */
  _onHeal(p) {
    if (!p.alive || !(p.inv.medkits > 0)) return;
    if (p.hp >= MEDKIT.maxHp) { this.net.sendTo(p.id, { t: 'msg', text: 'You are already at full health.' }); return; }
    p.inv.medkits--;
    p.hp = Math.min(MEDKIT.maxHp, p.hp + MEDKIT.heal);
    this._sendInv(p);
    this.net.sendTo(p.id, { t: 'healed', hp: p.hp });
  }

  _onDrop(p) {
    if (!p.alive || p.inv.slot !== 1 || !p.inv.primary) return;
    const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw);
    let at = { x: p.pos.x + fx * 1.2, y: p.pos.y, z: p.pos.z + fz * 1.2 };
    if (bodyBlocked(at.x, at.y + 0.05, at.z, 0.2, 0.3)) at = { ...p.pos };
    this._dropWeapon(p, p.inv.primary, at, p.id);
    p.inv.slot = 2; p.reloadEnd = 0;
    this._sendInv(p, true);
  }

  _onBuy(p, item) {
    if (!BUY_ITEMS.includes(item)) return;
    const t = now();
    if (!this._canBuy(p, t)) { this.net.sendTo(p.id, { t: 'msg', text: 'You can\'t buy right now.' }); return; }
    const price = this.settings.freeWeapons ? 0 : item === 'armor' ? ARMOR.price : item === 'medkit' ? MEDKIT.price : WEAPONS[item].price;
    if (p.money < price) { this.net.sendTo(p.id, { t: 'msg', text: 'Not enough money.' }); return; }
    if (item === 'medkit') {
      if ((p.inv.medkits || 0) >= MEDKIT.maxCarry) { this.net.sendTo(p.id, { t: 'msg', text: 'You cannot carry more medkits.' }); return; }
      p.inv.medkits = (p.inv.medkits || 0) + 1;
    } else if (item === 'armor') {
      if (p.armor >= ARMOR.amount) { this.net.sendTo(p.id, { t: 'msg', text: 'You already have full armor.' }); return; }
      p.armor = ARMOR.amount;
    } else if (item === 'grenade') {
      if (p.inv.grenades >= WEAPONS.grenade.maxCarry) { this.net.sendTo(p.id, { t: 'msg', text: 'You can\'t carry more grenades.' }); return; }
      p.inv.grenades++;
    } else {
      if (p.inv.primary === item) { this.net.sendTo(p.id, { t: 'msg', text: 'You already have that weapon.' }); return; }
      if (p.inv.primary) this._dropWeapon(p, p.inv.primary, p.pos, p.id);
      p.inv.primary = item;
      p.inv.ammo[item] = { mag: WEAPONS[item].mag, reserve: WEAPONS[item].reserve };
      p.inv.slot = 1; p.reloadEnd = 0;
    }
    p.money -= price;
    this._sendInv(p, item !== 'armor' && item !== 'grenade' && item !== 'medkit');
    this.net.sendTo(p.id, { t: 'bought', item });
  }

  _onNade(p, m) {
    if (!p.alive || !this._canFight() || p.inv.grenades <= 0 || !isVec(m.d)) return;
    p.inv.grenades--;
    const len = Math.hypot(m.d[0], m.d[1], m.d[2]) || 1;
    const d = m.d.map(v => v / len);
    const s = WEAPONS.grenade.throwSpeed;
    this.nades.push({
      id: this.nextEntity++, owner: p.id,
      x: p.pos.x + d[0] * 0.5, y: this._eye(p) + d[1] * 0.5, z: p.pos.z + d[2] * 0.5,
      vx: d[0] * s, vy: d[1] * s + 2, vz: d[2] * s,
      explodeAt: now() + WEAPONS.grenade.fuse * 1000,
    });
    this.net.broadcast({ t: 'fx', k: 'throw', id: p.id }, true, p.id);
  }

  _updateNades(dt, t) {
    const g = WEAPONS.grenade;
    for (const n of this.nades) {
      const steps = 3, h = dt / steps;
      for (let i = 0; i < steps; i++) {
        n.vy -= 18 * h;
        for (const k of ['x', 'y', 'z']) {
          const vk = 'v' + k;
          n[k] += n[vk] * h;
          if (bodyBlocked(n.x, n.y - 0.07, n.z, 0.07, 0.14)) {
            n[k] -= n[vk] * h;
            n[vk] *= -0.42;                       // bounce
            if (k === 'y') { n.vx *= 0.75; n.vz *= 0.75; } // ground friction
          }
        }
      }
      if (t >= n.explodeAt) {
        n.dead = true;
        this.net.broadcast({ t: 'fx', k: 'boom', p: [r2(n.x), r2(n.y), r2(n.z)] });
        const owner = this.players.get(n.owner) || null;
        for (const q of this.players.values()) {
          if (!q.alive) continue;
          if (this.teams && owner && q !== owner && q.team === owner.team) continue;
          const c = [q.pos.x, q.pos.y + 0.9, q.pos.z];
          const o = [n.x, n.y + 0.1, n.z];
          const dist = Math.hypot(c[0] - o[0], c[1] - o[1], c[2] - o[2]);
          if (dist >= g.radius) continue;
          const d = [(c[0] - o[0]) / dist, (c[1] - o[1]) / dist, (c[2] - o[2]) / dist];
          if (raycastMap(o, d, dist) < dist - 0.3) continue; // behind cover
          const dmg = g.damage * (1 - dist / g.radius) * (q === owner ? 0.5 : 1);
          if (dmg >= 1) this._damage(q, dmg, owner, 'grenade', false, o);
        }
      }
    }
    this.nades = this.nades.filter(n => !n.dead);
  }

  // =============================================================== tick (30 Hz)
  tick() {
    const t = now();
    const dt = clamp((t - this.lastTick) / 1000, 0, 0.1);
    this.lastTick = t;
    if (this.phase === 'lobby') { this._pings(t); return; }

    // bot AI (moves bots, may shoot through _onShoot)
    for (const p of [...this.players.values()]) {
      if (p.isBot && p.alive) updateBot(this, p, dt, t);
    }

    // position history for lag compensation (keep 1 s)
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      p.history.push({ t, x: p.pos.x, y: p.pos.y, z: p.pos.z, c: p.crouch });
      while (p.history.length && p.history[0].t < t - 1000) p.history.shift();
    }

    // phase timers
    if (this.phase === 'freeze' && t >= this.phaseEnd) {
      this.phase = 'live';
      this.roundStartTime = t;
      this.phaseEnd = this.teams ? t + CONFIG.ROUND_TIME * 1000 : Infinity;
      this.net.broadcast({ t: 'roundgo' });
      if (this.teams) this._checkRoundEnd();
    } else if (this.phase === 'live' && this.teams && t >= this.phaseEnd) {
      this._endRound('CT', 'time');
    } else if (this.phase === 'end' && t >= this.phaseEnd) {
      if (this.matchWinner) this._matchOver(null);
      else this._newRound();
    } else if (this.phase === 'over' && t >= this.phaseEnd) {
      this._toLobby();
      return;
    }

    for (const p of this.players.values()) {
      // reload completion
      if (p.reloadEnd && t >= p.reloadEnd) {
        p.reloadEnd = 0;
        const wid = this._weaponIn(p, p.inv.slot), a = p.inv.ammo[wid], w = WEAPONS[wid];
        if (a && w && w.mag) { const take = Math.min(w.mag - a.mag, a.reserve); a.mag += take; a.reserve -= take; }
      }
      // FFA respawn
      if (!this.teams && !p.alive && p.respawnAt && t >= p.respawnAt && this.phase === 'live') this._spawn(p, this._ffaSpawn(), true);
      // weapon pickup (walk over a dropped weapon while having no primary)
      if (p.alive && !p.inv.primary) {
        for (const d of this.drops) {
          if (d.by === p.id && t < d.until) continue;
          if (Math.hypot(d.x - p.pos.x, d.z - p.pos.z) < 1.2 && Math.abs(d.y - p.pos.y) < 1.5) {
            p.inv.primary = d.w;
            p.inv.ammo[d.w] = { ...d.ammo };
            d.taken = true;
            this._sendInv(p);
            this.net.sendTo(p.id, { t: 'msg', text: `Picked up ${WEAPONS[d.w].name}`, sound: 'pickup' });
            break;
          }
        }
      }
    }
    this.drops = this.drops.filter(d => !d.taken);

    this._updateNades(dt, t);
    this._pings(t);

    // world snapshot (unreliable channel)
    this.net.broadcast({
      t: 'snap', time: Math.round(t), ph: this.phase,
      tl: Number.isFinite(this.phaseEnd) ? Math.max(0, (this.phaseEnd - t) / 1000) : -1,
      sc: [this.score.CT, this.score.T], r: this.round, mode: this.settings.mode,
      pl: [...this.players.values()].map(p => ({
        id: p.id, n: p.name, tm: p.team, sp: p.sp,
        p: [r2(p.pos.x), r2(p.pos.y), r2(p.pos.z)], y: r3(p.yaw), pi: r3(p.pitch), c: p.crouch ? 1 : 0,
        a: p.alive ? 1 : 0, hp: Math.max(0, Math.round(p.hp)), ar: Math.round(p.armor), m: p.money,
        k: p.kills, d: p.deaths, pg: p.ping, w: p.alive ? this._weaponIn(p, p.inv.slot) : null,
        bw: this._canBuy(p, t) ? 1 : 0,
      })),
      nd: this.nades.map(n => ({ id: n.id, p: [r2(n.x), r2(n.y), r2(n.z)] })),
      dr: this.drops.map(d => ({ id: d.id, w: d.w, p: [r2(d.x), r2(d.y), r2(d.z)] })),
    }, true);
  }

  _pings(t) {
    if (t - this.lastPing < CONFIG.PING_INTERVAL) return;
    this.lastPing = t;
    for (const p of this.players.values()) {
      if (p.id !== this.hostId && !p.isBot) this.net.sendTo(p.id, { t: 'ping', ts: t });
    }
    if (this.phase === 'lobby') this._broadcastLobby(); // refresh pings in lobby list
  }
}
