// =====================================================================
// main.js — entry point: menus, lobby, and the client game loop
// (rendering, prediction, remote interpolation, spectating, effects).
// The same client code runs for the host (via loopback) and for clients.
// =====================================================================
import * as THREE from 'three';
import { CONFIG, WEAPONS, MOVE, TEAM_COLORS, TEAM_NAMES, BUY_ITEMS, ARMOR } from './config.js';
import { Network } from './network.js';
import { HostGame } from './host.js';
import { buildMap, raycastMap, setMap, getMapId, mapLabels, MAPS, MAP_LIST, MAP_BOUNDS } from './map.js';
import { Input, LocalPlayer } from './player.js';
import { WeaponSystem } from './weapons.js';
import { HUD } from './hud.js';
import { buildSoldier, soldierLook, buildGunModel } from './models.js';
import { Sound, Music } from './audio.js';

const $ = id => document.getElementById(id);

// ------------------------------------------------------------------ storage
function loadName() { try { return localStorage.getItem('cs5-name') || ''; } catch { return ''; } }
function saveName(n) { try { localStorage.setItem('cs5-name', n); } catch { /* private mode */ } }

// ------------------------------------------------------------------ state
const S = {
  net: null,
  myId: null,
  hostId: null,
  code: '',
  lobby: null,          // last lobby message
  mode: 'teams',
  inGame: false,
  alive: false,
  snap: null,           // latest snapshot
  me: null,             // my entry in latest snapshot
  timeOffset: null,     // host clock - local clock
  lastSnapAt: 0,
  remotes: new Map(),   // id → remote render state
  drops: new Map(),
  nades: new Map(),
  effects: [],
  buyOpen: false,
  chatOpen: false,
  specIndex: 0,
  sendAcc: 0,
  deathPos: null,
  respawnAt: 0,
  frames: 0, fpsTime: 0, fps: 0,
  prevFire: false,
};

// ------------------------------------------------------------------ screens
const SCREENS = ['menu', 'create', 'practice', 'join', 'connecting', 'lobby', 'game'];
function show(name) {
  for (const s of SCREENS) $(s).classList.toggle('hidden', s !== name);
  // background music plays only on the home page
  $('btn-music').classList.toggle('hidden', name !== 'menu');
  if (name === 'menu') Music.play(); else Music.stop();
}
function updateMusicButton() { $('btn-music').textContent = Music.muted ? '🔇 Sound off' : '🔊 Sound on'; }
function menuError(msg) {
  $('menu-error').textContent = msg || '';
  $('menu-error').classList.toggle('hidden', !msg);
}

function getName() {
  const n = $('nickname').value.trim().slice(0, 16);
  if (!n) { menuError('Please enter a nickname first.'); $('nickname').focus(); return null; }
  saveName(n);
  return n;
}

// ------------------------------------------------------------------ menu wiring
function initMenu() {
  $('nickname').value = loadName();
  $('rounds').value = CONFIG.DEFAULT_ROUNDS_TO_WIN;

  $('btn-create').onclick = () => { if (getName()) { menuError(''); show('create'); } };
  $('btn-join').onclick = () => { if (getName()) { menuError(''); show('join'); $('join-code').focus(); } };
  for (const b of document.querySelectorAll('.btn-back')) b.onclick = () => show('menu');
  for (const sel of ['map', 'practice-map', 'lobby-map']) {
    for (const m of MAP_LIST) { const o = document.createElement('option'); o.value = m.id; o.textContent = m.name + ' — ' + m.description; $(sel).appendChild(o); }
  }
  $('lobby-map').onchange = () => S.net && S.net.send({ t: 'setmap', map: $('lobby-map').value });
  $('btn-practice').onclick = () => { if (getName()) { menuError(''); show('practice'); } };
  $('btn-practice-go').onclick = startPractice;
  $('btn-music').onclick = () => { Music.toggleMute(); updateMusicButton(); };
  updateMusicButton();
  $('btn-addbot').onclick = () => S.net && S.net.send({ t: 'addbot', difficulty: $('bot-diff').value });
  $('btn-continue').onclick = skipMapPreview;
  // Enter also skips the map preview (host / practice only)
  window.addEventListener('keydown', e => { if (e.key === 'Enter' && S.preview && !S.inGame && isHost()) { e.preventDefault(); skipMapPreview(); } });
  $('btn-create-go').onclick = createRoom;
  $('btn-join-go').onclick = joinRoom;
  $('join-code').addEventListener('keydown', e => { if (e.key === 'Enter') joinRoom(); });
  $('join-code').addEventListener('input', e => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });

  // invite link: ?room=CODE pre-fills the join screen
  const params = new URLSearchParams(location.search);
  const room = (params.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CONFIG.CODE_LENGTH);
  if (room) {
    $('join-code').value = room;
    if ($('nickname').value) show('join'); else menuError('Enter a nickname, then click "Join Room" to join room ' + room + '.');
  }

  // lobby
  $('btn-copy').onclick = copyInvite;
  $('btn-ready').onclick = () => {
    const me = S.lobby && S.lobby.players.find(p => p.id === S.myId);
    S.net.send({ t: 'ready', ready: !(me && me.ready) });
  };
  $('btn-start').onclick = () => S.net.send({ t: 'start' });
  $('btn-leave').onclick = () => leave('');
  for (const b of document.querySelectorAll('[data-team]')) b.onclick = () => S.net.send({ t: 'team', team: b.dataset.team });
  const sendLobbyChat = () => {
    const v = $('lobby-chat-input').value.trim();
    if (v) S.net.send({ t: 'chat', text: v });
    $('lobby-chat-input').value = '';
  };
  $('lobby-chat-send').onclick = sendLobbyChat;
  $('lobby-chat-input').addEventListener('keydown', e => { if (e.key === 'Enter') sendLobbyChat(); });

  // pause menu
  $('btn-resume').onclick = () => { $('pause').classList.add('hidden'); Input.lock(); };
  $('btn-quit').onclick = () => leave('');
  document.addEventListener('click', () => Sound.unlock(), { once: true });
  // If the tab is about to close during a match (e.g. Ctrl+W outside fullscreen), ask first.
  window.addEventListener('beforeunload', e => { if (S.inGame) { e.preventDefault(); e.returnValue = ''; } });
  // Leave the room cleanly only when the page really goes away.
  window.addEventListener('pagehide', () => { if (S.net) S.net.destroy(); });
}

function inviteLink() {
  return location.origin + location.pathname + '?room=' + S.code;
}
async function copyInvite() {
  const link = inviteLink();
  try {
    await navigator.clipboard.writeText(link);
    $('btn-copy').textContent = 'Copied!';
  } catch {
    window.prompt('Copy this invite link:', link);
  }
  setTimeout(() => { $('btn-copy').textContent = 'Copy invite link'; }, 1500);
}

function newNetwork() {
  const net = new Network();
  net.onMessage = onMessage;
  net.onClosed = reason => leave(reason);
  return net;
}

async function createRoom() {
  const name = getName(); if (!name) return show('menu');
  show('connecting');
  $('connecting-text').textContent = 'Creating room…';
  S.net = newNetwork();
  try {
    const code = await S.net.createRoom();
    S.code = code;
    S.net.host = new HostGame(S.net, name, {
      password: $('room-password').value,
      mode: $('mode').value,
      roundsToWin: $('rounds').value,
      freeWeapons: $('free-weapons').checked,
      map: $('map').value,
    });
    S.net.host.onJoined(S.net.selfId); // host's own welcome + lobby
  } catch (e) {
    S.net.destroy(); S.net = null;
    show('menu'); menuError(e.message);
  }
}

/** Offline practice: local host + bots, no PeerJS / internet players. */
function startPractice() {
  const name = getName(); if (!name) return show('menu');
  S.net = newNetwork();
  S.net.createOffline();
  S.code = S.net.code;
  const mode = $('practice-mode').value;
  const host = new HostGame(S.net, name, { password: '', mode, roundsToWin: $('practice-rounds').value, freeWeapons: $('practice-free').checked, map: $('practice-map').value });
  S.net.host = host;
  const count = Math.max(1, Math.min(CONFIG.MAX_PLAYERS - 1, +$('practice-bots').value || 3));
  for (let i = 0; i < count; i++) host.addBot($('practice-diff').value);
  host.onJoined(S.net.selfId);
  host.countdownStart(); // start sound + 3 s countdown, then the match
}

async function joinRoom() {
  const name = getName(); if (!name) return show('menu');
  const code = $('join-code').value.trim().toUpperCase();
  if (code.length !== CONFIG.CODE_LENGTH) { show('join'); $('join-error').textContent = `Room codes have ${CONFIG.CODE_LENGTH} characters.`; return; }
  $('join-error').textContent = '';
  show('connecting');
  $('connecting-text').textContent = `Connecting to room ${code}…`;
  S.net = newNetwork();
  S.code = code;
  try {
    await S.net.joinRoom(code, name, $('join-password').value);
  } catch (e) {
    S.net = null;
    show('join');
    $('join-error').textContent = e.message;
  }
}

/** Leave the room (or get kicked / lose the host) and return to the menu. */
function leave(reason) {
  Sound.stopJoinSound();
  if (S.net) { const n = S.net; S.net = null; n.destroy(); }
  exitGame();
  S.lobby = null; S.myId = null;
  HUD.clearChat();
  show('menu');
  menuError(reason || '');
  history.replaceState(null, '', location.pathname);
}

// ------------------------------------------------------------------ lobby UI
function renderLobby() {
  const L = S.lobby; if (!L) return;
  const isHost = S.myId === L.hostId;
  $('lobby-code').textContent = S.code;
  $('lobby-mode').textContent = (L.settings.mode === 'ffa' ? 'Free-for-all deathmatch (first to ' + CONFIG.FFA_KILL_LIMIT + ' kills)' : 'Team rounds · first to ' + L.settings.roundsToWin) + (L.settings.hasPassword ? ' · 🔒 password' : '') + (L.settings.freeWeapons ? ' · free weapons' : '');
  $('lobby-count').textContent = `${L.players.length}/${CONFIG.MAX_PLAYERS}`;
  const mapName = (MAPS[L.settings.map] || MAPS.classic).name;
  $('lobby-map-name').textContent = mapName;
  $('lobby-map').value = L.settings.map || 'classic';
  $('lobby-map').classList.toggle('hidden', !isHost || L.phase !== 'lobby');
  $('lobby-map-name').classList.toggle('hidden', isHost && L.phase === 'lobby');
  $('team-buttons').classList.toggle('hidden', L.settings.mode === 'ffa');
  const list = $('lobby-players');
  list.textContent = '';
  for (const p of L.players) {
    const row = document.createElement('div');
    row.className = 'lp-row';
    const name = document.createElement('span');
    name.className = 'lp-name';
    name.textContent = p.name + (p.id === L.hostId ? ' ★' : '') + (p.id === S.myId ? ' (you)' : '');
    const team = document.createElement('span');
    const t = L.phase === 'lobby' ? p.pref : p.team;
    team.className = 'lp-team ' + (t === 'CT' ? 'ct' : t === 'T' ? 't' : '');
    team.textContent = L.settings.mode === 'ffa' ? 'FFA' : t === 'auto' ? 'Auto' : t;
    const ready = document.createElement('span');
    ready.className = 'lp-ready ' + (p.ready ? 'yes' : 'no');
    ready.textContent = p.ready ? 'READY' : 'not ready';
    const ping = document.createElement('span');
    ping.className = 'lp-ping';
    ping.textContent = p.id === L.hostId ? 'host' : p.bot ? 'bot' : p.ping + ' ms';
    row.append(name, team, ready, ping);
    if (isHost && p.bot && L.settings.mode !== 'ffa' && L.phase === 'lobby') {
      // cycle a bot's team: Auto → CT → T
      const sw = document.createElement('button');
      sw.className = 'small';
      sw.textContent = 'Team';
      sw.onclick = () => S.net.send({ t: 'botteam', id: p.id, team: { auto: 'CT', CT: 'T', T: 'auto' }[p.pref] || 'auto' });
      row.appendChild(sw);
    }
    if (isHost && p.id !== S.myId) {
      const kick = document.createElement('button');
      kick.className = 'small danger';
      kick.textContent = p.bot ? 'Remove' : 'Kick';
      kick.onclick = () => S.net.send({ t: 'kick', id: p.id });
      row.appendChild(kick);
    }
    list.appendChild(row);
  }
  const me = L.players.find(p => p.id === S.myId);
  $('btn-ready').textContent = me && me.ready ? 'Not ready' : 'Ready';
  const readyCount = L.players.filter(p => p.ready).length;
  $('btn-start').classList.toggle('hidden', !isHost);
  $('btn-start').disabled = readyCount < CONFIG.MIN_READY_TO_START;
  $('btn-start').textContent = `Start (${readyCount} ready)`;
  $('lobby-hint').textContent = isHost
    ? (readyCount < CONFIG.MIN_READY_TO_START ? `Waiting for at least ${CONFIG.MIN_READY_TO_START} ready players…` : 'Ready to start!')
    : 'Waiting for the host to start…';
  $('lobby-ingame').classList.toggle('hidden', L.phase === 'lobby');
  $('bot-controls').classList.toggle('hidden', !isHost || L.phase !== 'lobby' || L.players.length >= CONFIG.MAX_PLAYERS);
  const offline = S.net && S.net.offline;
  $('btn-copy').classList.toggle('hidden', !!offline);
  $('lobby-code').textContent = offline ? 'PRACTICE' : S.code;
}

// ------------------------------------------------------------------ 3D setup
let renderer, scene, camera, local, weapons;
const tmpV = new THREE.Vector3();

function initGraphics() {
  if (renderer) return;
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  $('canvas-wrap').appendChild(renderer.domElement);

  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.05, 300);
  camera.rotation.order = 'YXZ';
  scene.add(camera);
  S.mapGroup = buildMap(scene);
  S.builtMap = getMapId();

  local = new LocalPlayer();
  weapons = new WeaponSystem(camera, {
    send: m => S.net && S.net.send(m),
    onShot: onLocalShot,
    sound: k => { if (k === 'reload') Sound.reload(); else if (k === 'empty') Sound.empty(); else if (k === 'throw') Sound.throwNade(); },
  });

  Input.init(renderer.domElement);
  renderer.domElement.addEventListener('click', () => { if (S.inGame && !Input.locked) { $('pause').classList.add('hidden'); Input.lock(); } });
  document.addEventListener('pointerlockchange', onLockChange);
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', e => { if (e.code === 'Tab') { e.preventDefault(); HUD.scoreboard(false); } });
  requestAnimationFrame(frame);
}

/** Loads a map for collision/spawns and rebuilds its 3D scene if it changed. */
function applyMap(id) {
  setMap(id);
  if (!renderer || S.builtMap === getMapId()) return;
  scene.remove(S.mapGroup);
  S.mapGroup.traverse(o => {
    if (o.geometry) o.geometry.dispose();
    if (o.material && o.material.map) o.material.map.dispose();
    if (o.material) o.material.dispose();
    if (o.dispose && o.isLight) o.dispose();
  });
  S.mapGroup = buildMap(scene);
  S.builtMap = getMapId();
  if (previewLabels) { scene.remove(previewLabels); previewLabels = null; } // labels are per map
}

function onLockChange() {
  if (!S.inGame) return;
  if (Input.locked) $('pause-title').textContent = 'Paused';
  const showPause = !Input.locked && !S.buyOpen && !S.chatOpen && $('summary').classList.contains('hidden');
  $('pause').classList.toggle('hidden', !showPause);
}

function enterGame(mode) {
  initGraphics();
  stopMapPreview();
  S.mode = mode;
  S.inGame = true;
  S.alive = false;
  S.snap = null; S.me = null; S.timeOffset = null;
  S.lastSnapAt = performance.now();
  weapons.reset();
  closeBuy(); closeChat();
  HUD.hideSummary();
  $('chatlog').textContent = '';
  show('game');
  $('pause').classList.remove('hidden');
  $('pause-title').textContent = 'Click to play';
}

function exitGame() {
  if (S.preview) stopMapPreview();
  S.inGame = false;
  S.alive = false;
  Input.unlock();
  closeBuy(); closeChat();
  HUD.scoreboard(false);
  HUD.hideSummary();
  for (const id of [...S.remotes.keys()]) removeRemote(id);
  for (const m of S.drops.values()) scene.remove(m);
  for (const m of S.nades.values()) scene.remove(m);
  S.drops.clear(); S.nades.clear();
  for (const fx of S.effects) fx.dispose();
  S.effects = [];
}

// ------------------------------------------------------------------ remote players
function makeNameTag(text) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.font = 'bold 30px system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 6; g.strokeStyle = 'rgba(0,0,0,0.7)';
  g.strokeText(text, 128, 32);
  g.fillStyle = '#fff'; g.fillText(text, 128, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sprite.scale.set(1.6, 0.4, 1);
  sprite.position.y = 2.15;
  sprite.renderOrder = 10;
  return sprite;
}

function getRemote(id) {
  let r = S.remotes.get(id);
  if (r) return r;
  const soldier = buildSoldier(soldierLook('', id));
  scene.add(soldier.group);
  r = { id, soldier, group: soldier.group, buf: [], tag: null, tagName: '', team: null, step: 0, walk: 0, lastPos: null, cur: null };
  S.remotes.set(id, r);
  return r;
}

function removeRemote(id) {
  const r = S.remotes.get(id);
  if (!r) return;
  scene.remove(r.group);
  r.soldier.dispose();
  if (r.tag) { r.tag.material.map.dispose(); r.tag.material.dispose(); }
  S.remotes.delete(id);
}

function lerpAngle(a, b, k) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
}

/** State of a remote at renderTime (100 ms in the past) by interpolating buffered snapshots. */
function sampleRemote(r, rt) {
  const b = r.buf;
  if (!b.length) return null;
  if (rt <= b[0].t) return b[0];
  for (let i = b.length - 1; i >= 0; i--) {
    if (b[i].t <= rt) {
      const a = b[i], c = b[i + 1];
      if (!c) return a;
      const k = (rt - a.t) / Math.max(1, c.t - a.t);
      if (Math.hypot(c.x - a.x, c.z - a.z) > 4) return k < 0.5 ? a : c; // teleport/respawn: don't slide
      return { x: a.x + (c.x - a.x) * k, y: a.y + (c.y - a.y) * k, z: a.z + (c.z - a.z) * k, yaw: lerpAngle(a.yaw, c.yaw, k), pitch: a.pitch + (c.pitch - a.pitch) * k, c: k < 0.5 ? a.c : c.c, a: k < 0.5 ? a.a : c.a, w: c.w };
    }
  }
  return b[b.length - 1];
}

function updateRemotes(dt, rt, myTeam, hideId) {
  for (const r of S.remotes.values()) {
    const s = sampleRemote(r, rt);
    r.cur = s;
    while (r.buf.length > 2 && r.buf[1].t < rt - 500) r.buf.shift();
    const vis = !!s && !!s.a && r.id !== hideId;
    r.group.visible = vis;
    if (!s) continue;
    r.group.position.set(s.x, s.y, s.z);
    r.group.rotation.y = s.yaw;
    const sd = r.soldier;
    sd.body.scale.y = s.c ? MOVE.CROUCH_HEIGHT / MOVE.STAND_HEIGHT : 1;
    sd.head.rotation.x = s.pitch * 0.5;
    sd.setWeapon(s.w);
    sd.gunSocket.rotation.x = s.pitch;
    sd.armR.rotation.x = -1.15 + s.pitch * 0.8;
    sd.armL.rotation.x = -1.15 + s.pitch * 0.8;
    // walk cycle: legs swing with the distance moved
    const speed = r.lastPos ? Math.hypot(s.x - r.lastPos.x, s.z - r.lastPos.z) / Math.max(dt, 0.001) : 0;
    const moving = Math.min(1, speed / MOVE.RUN_SPEED);
    r.walk += dt * (4 + 7 * moving);
    const swing = Math.sin(r.walk) * 0.55 * moving;
    sd.legL.rotation.x += (swing - sd.legL.rotation.x) * Math.min(1, dt * 12);
    sd.legR.rotation.x += (-swing - sd.legR.rotation.x) * Math.min(1, dt * 12);
    if (r.tag) r.tag.visible = S.mode === 'teams' && r.team === myTeam && vis;
    // remote footsteps
    if (vis && r.lastPos) {
      const moved = Math.hypot(s.x - r.lastPos.x, s.z - r.lastPos.z);
      if (moved / Math.max(dt, 0.001) > 4.2 && Math.abs(s.y - r.lastPos.y) < 0.05) {
        r.step += moved;
        if (r.step > 2.3) {
          r.step = 0;
          const d = Math.hypot(s.x - local.pos.x, s.z - local.pos.z);
          if (d < 25) Sound.footstep(0.6 * (1 - d / 25));
        }
      }
    }
    r.lastPos = { x: s.x, y: s.y, z: s.z };
  }
}

// ------------------------------------------------------------------ snapshots
function onSnap(s) {
  const t = performance.now();
  S.lastSnapAt = t;
  const sample = s.time - t;
  S.timeOffset = S.timeOffset == null ? sample : S.timeOffset + (sample - S.timeOffset) * 0.05;
  // drop out-of-order snapshots
  if (S.snap && s.time <= S.snap.time) return;
  S.snap = s;
  S.mode = s.mode;
  const seen = new Set();
  for (const p of s.pl) {
    if (p.id === S.myId) {
      S.me = p;
      weapons.setSleeve(soldierLook(p.tm, p.id).uniform); // first-person arms wear your team uniform
      // the host decides life/death; ignore stale snapshots from before our latest spawn
      if (p.sp === local.sp) {
        if (S.alive && !p.a) onDeath(null);
        S.alive = !!p.a;
      }
      continue;
    }
    seen.add(p.id);
    const r = getRemote(p.id);
    r.buf.push({ t: s.time, x: p.p[0], y: p.p[1], z: p.p[2], yaw: p.y, pitch: p.pi, c: p.c, a: p.a, w: p.w });
    if (r.buf.length > 60) r.buf.splice(0, r.buf.length - 60); // bounded even while the tab is hidden
    if (r.team !== p.tm) { r.team = p.tm; r.soldier.setColors(soldierLook(p.tm, p.id)); }
    if (r.tagName !== p.n) {
      if (r.tag) { r.group.remove(r.tag); r.tag.material.map.dispose(); r.tag.material.dispose(); }
      r.tag = makeNameTag(p.n); r.tagName = p.n; r.group.add(r.tag);
    }
  }
  for (const id of [...S.remotes.keys()]) if (!seen.has(id)) removeRemote(id);
  syncEntities(S.drops, s.dr, makeDropMesh);
  syncEntities(S.nades, s.nd, makeNadeMesh);
}

function makeDropMesh(d) {
  const g = buildGunModel(d.w, { shadows: true });
  g.rotation.z = Math.PI / 2; // lying on its side
  return g;
}
function makeNadeMesh() {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), new THREE.MeshLambertMaterial({ color: WEAPONS.grenade.model.color }));
  mesh.castShadow = true;
  return mesh;
}
function syncEntities(map, list, factory) {
  const seen = new Set();
  for (const e of list) {
    seen.add(e.id);
    let m = map.get(e.id);
    if (!m) { m = factory(e); map.set(e.id, m); scene.add(m); }
    m.position.set(e.p[0], e.p[1] + (map === S.drops ? 0.15 : 0), e.p[2]);
  }
  for (const [id, m] of map) if (!seen.has(id)) {
    scene.remove(m);
    if (m.geometry) { m.geometry.dispose(); m.material.dispose(); } // grenades; gun models share cached geometry
    map.delete(id);
  }
}

// ------------------------------------------------------------------ effects
function addTracer(from, to, color = 0xffe9a0) {
  const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...from), new THREE.Vector3(...to)]);
  const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85 });
  const line = new THREE.Line(geo, mat);
  scene.add(line);
  S.effects.push({ life: 0.08, max: 0.08, update(k) { mat.opacity = 0.85 * k; }, dispose() { scene.remove(line); geo.dispose(); mat.dispose(); } });
  // impact spark
  const spark = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.08), new THREE.MeshBasicMaterial({ color: 0xfff2b0, transparent: true }));
  spark.position.set(...to);
  scene.add(spark);
  S.effects.push({ life: 0.12, max: 0.12, update(k) { spark.material.opacity = k; spark.scale.setScalar(1 + (1 - k) * 2); }, dispose() { scene.remove(spark); spark.geometry.dispose(); spark.material.dispose(); } });
}

function addExplosion(p) {
  const mat = new THREE.MeshBasicMaterial({ color: 0xffa040, transparent: true, opacity: 0.9 });
  const ball = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), mat);
  ball.position.set(...p);
  const light = new THREE.PointLight(0xffaa55, 30, 14);
  light.position.set(p[0], p[1] + 0.5, p[2]);
  scene.add(ball, light);
  S.effects.push({
    life: 0.45, max: 0.45,
    update(k) { ball.scale.setScalar(0.5 + (1 - k) * 3.5); mat.opacity = 0.9 * k; light.intensity = 30 * k; },
    dispose() { scene.remove(ball, light); ball.geometry.dispose(); mat.dispose(); light.dispose(); },
  });
}

function updateEffects(dt) {
  for (const fx of S.effects) { fx.life -= dt; fx.update(Math.max(0, fx.life / fx.max)); }
  const keep = [];
  for (const fx of S.effects) { if (fx.life > 0) keep.push(fx); else fx.dispose(); }
  S.effects = keep;
}

function muzzleFrom(o, d) {
  // start tracers slightly right/below the eye so they are visible in first person
  const yaw = local.yaw;
  return [o[0] + d[0] * 0.6 + Math.cos(yaw) * 0.15, o[1] - 0.12 + d[1] * 0.6, o[2] + d[2] * 0.6 - Math.sin(yaw) * 0.15];
}

function onLocalShot(w, o, d) {
  Sound.shot(w, 1);
  if (w === 'knife') return;
  const range = WEAPONS[w].range || 200;
  const dist = raycastMap(o, d, range);
  addTracer(muzzleFrom(o, d), [o[0] + d[0] * dist, o[1] + d[1] * dist, o[2] + d[2] * dist]);
}

function distVol(p) {
  const d = Math.hypot(p[0] - local.pos.x, p[2] - local.pos.z);
  return Math.max(0.08, 1 - d / 60);
}

// ------------------------------------------------------------------ messages from host
function onMessage(m) {
  if (!m || typeof m.t !== 'string') return;
  switch (m.t) {
    case 'welcome':
      S.myId = m.id; S.hostId = m.hostId;
      show('lobby');
      if (!S.net.offline) Sound.joinRoom(); // your recording, played when you enter a room (practice plays it at the countdown)
      break;
    case 'lobby':
      S.lobby = m;
      S.hostId = m.hostId;
      if (!S.inGame && !S.preview) { show('lobby'); renderLobby(); }
      break;
    case 'joined':
      if (S.myId) Sound.joinRoom(); // someone else entered the room
      break;
    case 'chat':
      HUD.addChat(m);
      if (!m.system) Sound.chat();
      break;
    case 'start':
      if (S.preview) Sound.stopJoinSound(); // preview was skipped: fade out the start sound
      initGraphics();
      applyMap(m.map);
      enterGame(m.mode);
      break;
    case 'spawn':
      local.spawn(m.p, m.yaw, m.sp);
      S.alive = true;
      S.respawnAt = 0;
      weapons.reset();
      HUD.spectate('');
      break;
    case 'inv': weapons.setInventory(m.inv, m.fs); break;
    case 'setpos':
      if (m.sp === local.sp) { local.pos = { x: m.p[0], y: m.p[1], z: m.p[2] }; local.vel = { x: 0, y: 0, z: 0 }; }
      break;
    case 'snap': if (S.inGame) onSnap(m); break;
    case 'round':
      HUD.center(m.mode === 'ffa' ? 'Free-for-all' : `Round ${m.n}`, m.mode === 'ffa' ? `First to ${CONFIG.FFA_KILL_LIMIT} kills wins` : 'Buy time — press B to open the buy menu', 3000);
      Sound.countdown();
      break;
    case 'roundgo':
      HUD.center('GO!', '', 1000);
      Sound.roundStart();
      closeBuyIfNotAllowed();
      break;
    case 'roundend': {
      const myTeam = S.me ? S.me.tm : '';
      const reasons = { elimination: 'All enemies eliminated', time: 'Time ran out', forfeit: 'The other team left', draw: 'Everyone died' };
      HUD.center(`${TEAM_NAMES[m.winner]} win the round`, reasons[m.reason] || '', 4000);
      Sound.roundEnd(m.winner === myTeam);
      break;
    }
    case 'matchend':
      closeBuy(); closeChat();
      Input.unlock();
      $('pause').classList.add('hidden');
      HUD.summary(m, S.myId);
      Sound.roundEnd(m.mode === 'ffa' ? (S.me && m.winner === S.me.n) : (S.me && m.winner === S.me.tm));
      break;
    case 'tolobby':
      exitGame();
      show('lobby');
      renderLobby();
      break;
    case 'starting':
      // host pressed Start: play the start sound and count down before the match
      Sound.joinRoom();
      initGraphics();
      applyMap(m.map);
      showStartCountdown(m.ms);
      break;
    case 'kill':
      HUD.killfeed(m);
      if (m.vid === S.myId) onDeath(m);
      if (m.kid === S.myId && m.vid !== S.myId) Sound.kill();
      break;
    case 'hurt': {
      HUD.flash();
      Sound.hurt();
      const dx = m.from[0] - local.pos.x, dz = m.from[1] - local.pos.z;
      if (Math.hypot(dx, dz) > 0.3) HUD.damageDirection(lerpAngle(0, Math.atan2(-dx, -dz) - local.yaw, 1));
      break;
    }
    case 'hitc':
      HUD.hitmarker(m.hs, m.k);
      Sound.hit(m.hs);
      break;
    case 'fx':
      if (m.k === 'shot' && m.id !== S.myId) { addTracer(m.o, m.e); Sound.shot(m.w, distVol(m.o)); }
      else if (m.k === 'knife' && m.id !== S.myId) Sound.shot('knife', distVol(m.o));
      else if (m.k === 'boom') { addExplosion(m.p); Sound.explosion(distVol(m.p)); }
      else if (m.k === 'throw') Sound.throwNade();
      break;
    case 'msg':
      HUD.sub(m.text, 2000);
      if (m.sound === 'pickup') Sound.pickup();
      break;
    case 'healed':
      Sound.heal();
      HUD.sub('+50 HP', 1200);
      break;
    case 'bought':
      Sound.buy();
      if (S.buyOpen) HUD.buyMenu(true, S.me ? S.me.m : 0, buy, freeWeapons());
      break;
    case 'ping':
      if (S.net) S.net.send({ t: 'pong', ts: m.ts });
      break;
    case 'kicked':
      if (S.net) S.net.closeReason = 'You were kicked by the host.';
      break;
  }
}

let countdownTimer = 0;
/**
 * "Match starting in N": while the start sound plays, the camera flies around
 * the map so players can look at it, with the countdown at the top.
 */
function showStartCountdown(ms) {
  const box = $('start-countdown');
  const end = performance.now() + ms;
  startMapPreview(ms);
  clearInterval(countdownTimer);
  const tick = () => {
    const left = Math.ceil((end - performance.now()) / 1000);
    if (left <= 0 || S.inGame || !S.net) { clearInterval(countdownTimer); box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    $('start-countdown-num').textContent = String(left);
  };
  tick();
  countdownTimer = setInterval(tick, 100);
}

// ------------------------------------------------------------------ map preview (flyover)
let previewLabels = null;
function makeMapLabel(text, color, x, y, z) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 128;
  const g = c.getContext('2d');
  g.font = 'bold 64px system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 10; g.strokeStyle = 'rgba(0,0,0,0.75)';
  g.strokeText(text, 256, 64);
  g.fillStyle = color; g.fillText(text, 256, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.scale.set(8, 2, 1);
  s.position.set(x, y, z);
  s.renderOrder = 20;
  return s;
}

function startMapPreview(ms) {
  initGraphics();
  S.preview = { start: performance.now(), end: performance.now() + ms };
  if (!previewLabels) {
    previewLabels = new THREE.Group();
    for (const [text, color, x, z] of mapLabels()) previewLabels.add(makeMapLabel(text, color, x, 5, z));
    scene.add(previewLabels);
  }
  previewLabels.visible = true;
  weapons.viewModel.visible = false;
  // only the host can skip the preview for everyone
  $('btn-continue').classList.toggle('hidden', !isHost());
  $('continue-wait').classList.toggle('hidden', isHost());
  $('hud').classList.add('hidden');
  show('game');
}

function isHost() { return !!(S.net && S.net.isHost); }

/** Continue: the host ends the map preview and starts the match for everyone now. */
function skipMapPreview() {
  if (!S.preview || !isHost() || !S.net) return;
  $('btn-continue').disabled = true;
  S.net.send({ t: 'skipcountdown' });
  setTimeout(() => { $('btn-continue').disabled = false; }, 1000);
}

function stopMapPreview() {
  S.preview = null;
  if (previewLabels) previewLabels.visible = false;
  $('hud').classList.remove('hidden');
}

/** Slow orbit around the map that descends and zooms in over the countdown. */
function updateMapPreview(now) {
  const p = S.preview;
  const k = Math.min(1, (now - p.start) / Math.max(1, p.end - p.start)); // 0 → 1
  const angle = -Math.PI / 2 + k * Math.PI * 2 * 0.9;                     // almost a full lap
  const size = Math.max(MAP_BOUNDS.maxX - MAP_BOUNDS.minX, MAP_BOUNDS.maxZ - MAP_BOUNDS.minZ) / 64; // 1 = classic size
  const radius = (40 - 14 * k) * size, height = (30 - 14 * k) * size;
  camera.fov = 60;
  camera.updateProjectionMatrix();
  camera.position.set(Math.cos(angle) * radius, height, Math.sin(angle) * radius * 0.75);
  camera.lookAt(0, 0, 0);
}

function onDeath(k) {
  if (!S.alive && !k) return;
  S.alive = false;
  S.deathPos = { ...local.pos };
  closeBuy();
  weapons.scoped = false;
  if (k) HUD.center(k.k && k.kid !== S.myId ? `Killed by ${k.k}` : 'You died', S.mode === 'ffa' ? `Respawning in ${CONFIG.FFA_RESPAWN} s` : 'Spectating teammates until the round ends', 2500);
  if (S.mode === 'ffa') S.respawnAt = performance.now() + CONFIG.FFA_RESPAWN * 1000;
}

// ------------------------------------------------------------------ buy / chat / keys
function canBuyNow() { return S.alive && S.me && S.me.bw === 1; }
function openBuy() {
  if (!canBuyNow()) { HUD.sub(S.mode === 'teams' ? 'You can only buy in your spawn during buy time.' : 'Buy time is over (10 s after spawning).'); return; }
  S.buyOpen = true;
  HUD.buyMenu(true, S.me.m, buy, freeWeapons());
}
function freeWeapons() { return !!(S.lobby && S.lobby.settings.freeWeapons); }
function closeBuy() { S.buyOpen = false; HUD.buyMenu(false); }
function closeBuyIfNotAllowed() { if (S.buyOpen && !canBuyNow()) closeBuy(); }
function buy(item) { if (S.net) S.net.send({ t: 'buy', item }); }

function openChat() {
  S.chatOpen = true;
  Input.enabled = false; Input.clear();
  const i = $('chat-input');
  i.classList.remove('hidden');
  i.value = '';
  setTimeout(() => i.focus(), 0);
}
function closeChat() {
  S.chatOpen = false;
  Input.enabled = true;
  $('chat-input').classList.add('hidden');
  $('chat-input').blur();
}

function onKeyDown(e) {
  if (!S.inGame) return;
  if (S.chatOpen) {
    if (e.key === 'Enter') {
      const v = $('chat-input').value.trim();
      if (v && S.net) S.net.send({ t: 'chat', text: v });
      closeChat();
      Input.lock();
      e.preventDefault();
    } else if (e.key === 'Escape') closeChat();
    return;
  }
  switch (e.code) {
    case 'Enter': e.preventDefault(); openChat(); break;
    case 'Tab': e.preventDefault(); HUD.scoreboard(true, S.snap, S.myId); break;
    case 'KeyB': if (S.buyOpen) closeBuy(); else openBuy(); break;
    case 'Escape': if (S.buyOpen) closeBuy(); break;
    case 'KeyR': if (S.alive) weapons.reload(); break;
    case 'KeyG': if (S.alive && weapons.slot === 1 && S.net) S.net.send({ t: 'drop' }); break;
    case 'KeyH': if (S.alive && S.net) S.net.send({ t: 'heal' }); break;
    case 'Digit1': case 'Digit2': case 'Digit3': case 'Digit4': case 'Digit5': case 'Digit6': {
      const n = +e.code.slice(5);
      if (S.buyOpen) buy(BUY_ITEMS[n - 1]);
      else if (S.alive && n <= 4) weapons.switchTo(n);
      break;
    }
    case 'ControlLeft': case 'ControlRight': e.preventDefault(); break;
    case 'Space': e.preventDefault(); break;
  }
}

// ------------------------------------------------------------------ spectating
function spectateTarget() {
  if (!S.snap || !S.me) return null;
  const mates = S.snap.pl.filter(p => p.id !== S.myId && p.a && (S.mode === 'ffa' ? false : p.tm === S.me.tm)).map(p => p.id).sort();
  if (!mates.length) return null;
  S.specIndex = ((S.specIndex % mates.length) + mates.length) % mates.length;
  return S.remotes.get(mates[S.specIndex]) || null;
}

// ------------------------------------------------------------------ main loop
let last = performance.now();
function frame(tms) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (tms - last) / 1000);
  last = tms;
  if (S.preview && renderer && !S.inGame) {
    updateMapPreview(performance.now());
    renderer.render(scene, camera);
    return;
  }
  if (!S.inGame || !renderer) return;

  // host vanished without closing the connection
  if (performance.now() - S.lastSnapAt > CONFIG.HOST_TIMEOUT) { leave('Host left the game (connection lost).'); return; }

  const phase = S.snap ? S.snap.ph : 'freeze';
  const frozen = phase === 'freeze' || phase === 'over';
  const fightPhase = phase === 'live' || phase === 'end';
  const playing = Input.locked && !S.chatOpen;

  // ---- local player
  const w = weapons.stats;
  const fovTarget = weapons.scoped ? 20 : weapons.aiming ? 60 : 75;
  if (S.alive) {
    local.look(camera.fov / 75);
    local.update(dt, playing && !frozen, w.moveMult || 1, () => Sound.footstep(0.5));
    weapons.update(dt, local, {
      canFire: playing && fightPhase && !S.buyOpen,
      fire: playing && Input.mouse[0],
      alt: playing && Input.mouse[2],
    });
    if (Input.wheel) { weapons.cycle(Input.wheel > 0 ? 1 : -1); Input.wheel = 0; }
  } else { Input.dx = Input.dy = 0; Input.wheel = 0; }
  camera.fov += (fovTarget - camera.fov) * Math.min(1, dt * 18);
  camera.updateProjectionMatrix();

  // ---- send input at 30 Hz (unreliable)
  S.sendAcc += dt;
  if (S.sendAcc >= 1 / CONFIG.SEND_RATE) {
    S.sendAcc = 0;
    if (S.net && S.alive) {
      const r = v => Math.round(v * 1000) / 1000;
      S.net.send({ t: 'in', sp: local.sp, p: [r(local.pos.x), r(local.pos.y), r(local.pos.z)], y: r(local.yaw), pi: r(local.pitch), c: local.crouch ? 1 : 0 }, true);
    }
  }

  // ---- remote interpolation (render 100 ms in the past)
  const renderTime = performance.now() + (S.timeOffset || 0) - CONFIG.INTERP_DELAY;
  const myTeam = S.me ? S.me.tm : '';
  let spec = null;
  if (!S.alive && S.mode === 'teams') {
    if (Input.mouse[0] && !S.prevFire) S.specIndex++;
    spec = spectateTarget();
  }
  S.prevFire = Input.mouse[0];
  updateRemotes(dt, renderTime, myTeam, spec && spec.cur ? spec.id : null);
  for (const m of S.drops.values()) m.rotation.y += dt * 1.5;

  // ---- camera
  if (S.alive) {
    const e = local.eyePos();
    camera.position.set(e.x, e.y, e.z);
    camera.rotation.set(local.pitch, local.yaw, 0);
    HUD.spectate('');
  } else if (spec && spec.cur) {
    const c = spec.cur;
    camera.position.set(c.x, c.y + (c.c ? MOVE.EYE_CROUCH : MOVE.EYE_STAND), c.z);
    camera.rotation.set(c.pitch, c.yaw, 0);
    HUD.spectate(`Spectating ${spec.tagName} — click to switch`);
  } else {
    // free overview above the death position
    const d = S.deathPos || { x: 0, y: 0, z: 0 };
    tmpV.set(d.x, 0, d.z);
    camera.position.lerp(tmpV.clone().add(new THREE.Vector3(0, 9, 7)), Math.min(1, dt * 2));
    camera.lookAt(tmpV);
    const left = S.respawnAt ? Math.max(0, Math.ceil((S.respawnAt - performance.now()) / 1000)) : 0;
    HUD.spectate(S.mode === 'ffa' ? `Respawning in ${left}…` : (phase === 'freeze' ? 'Waiting for the next round…' : 'You are dead — waiting for the round to end'));
  }
  weapons.viewModel.visible = S.alive && !weapons.scoped;

  updateEffects(dt);

  // ---- HUD
  if (S.snap && S.me) {
    const me = S.me;
    HUD.vitals(S.alive ? me.hp : 0, me.ar);
    HUD.money(me.m);
    HUD.timer(phase, S.snap.tl);
    HUD.scores(S.mode, S.snap.sc, S.snap.r, me.k, CONFIG.FFA_KILL_LIMIT);
    HUD.buyHint(S.alive && me.bw && !S.buyOpen ? 'Press B to buy' : '');
    if (S.buyOpen) { if (!canBuyNow()) closeBuy(); else $('buy-money').textContent = freeWeapons() ? 'Free weapons' : '$' + me.m; }
    HUD.netinfo(`${S.fps} FPS · ${S.net && S.net.isHost ? 'host' : me.pg + ' ms'}`);
  }
  HUD.ammo(weapons.current, weapons.ammo(), weapons.reloading);
  HUD.slots(weapons);
  HUD.crosshair(weapons.lastSpread * 500, S.alive && !weapons.scoped);
  HUD.scope(S.alive && weapons.scoped);
  if (!$('scoreboard').classList.contains('hidden')) HUD.scoreboard(true, S.snap, S.myId);

  renderer.render(scene, camera);

  S.frames++;
  if (tms - S.fpsTime > 1000) { S.fps = S.frames; S.frames = 0; S.fpsTime = tms; }
}

// ------------------------------------------------------------------ boot
// read-only handle for debugging from the browser console
window.CS5 = { state: S, get local() { return local; }, get weapons() { return weapons; } };

show('menu');
initMenu(); // may switch to the join screen when opened from an invite link
