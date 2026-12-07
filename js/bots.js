// =====================================================================
// bots.js — computer-controlled players. Bots live inside HostGame (they
// are normal player records with isBot = true) and are driven from the
// host tick. They navigate a grid built automatically from the map boxes,
// aim with difficulty-based reaction time / error, shoot through the same
// host code as humans, reload and buy weapons.
// =====================================================================
import { MOVE, WEAPONS } from './config.js';
import { bodyBlocked, moveBody, raycastMap, MAP_BOUNDS, getMapVersion } from './map.js';
import { dirFromAngles } from './weapons.js';

/** "Noob" bots: easy to kill, weak and slow to notice you (applies to every difficulty). */
export const BOT_TUNING = {
  health: 30,        // humans have 100 → one rifle body shot + a little, or 2 pistol shots
  buyArmor: false,   // bots never wear armor
  damageMult: 0.4,   // bots deal only 40% of normal weapon damage
  weapons: ['smg', 'pistol'], // with free weapons, bots only pick weak guns (no rifle / sniper)
  viewRange: 30,     // metres: bots don't notice enemies farther away than this
  viewCone: 0.35,    // bots only notice enemies roughly in front of them (dot product, 0.35 ≈ ±70°)
  fightSpeed: 0.3,   // movement speed while shooting (fraction of normal)
  standStill: 0.7,   // chance a bot stands still instead of dodging while fighting
};

export const BOT_NAMES =['Bot Alpha', 'Bot Bravo', 'Bot Charlie', 'Bot Delta', 'Bot Echo', 'Bot Foxtrot', 'Bot Golf'];

export const DIFFICULTY = {
  //        reaction(s) aim error(m) turn(rad/s) head chance  pause after shots  move speed
  // Noob bots: they spray around you, react late, never aim for the head and stop often.
  easy:   { reaction: 2.0,  aimError: 2.0,  turnSpeed: 1.8, headChance: 0,    burstPause: 1.2,  speed: 0.6 },
  normal: { reaction: 1.5,  aimError: 1.5,  turnSpeed: 2.5, headChance: 0,    burstPause: 0.9,  speed: 0.7 },
  hard:   { reaction: 1.0,  aimError: 1.0,  turnSpeed: 3.5, headChance: 0.03, burstPause: 0.6,  speed: 0.8 },
};

// ------------------------------------------------------------------ navigation grid
const GRID = 2;          // metres between nodes
let NODES = null;        // [{x, z, n: [neighbour indices]}]
let NODES_VERSION = -1;  // map version the grid was built for

function segmentClear(ax, az, bx, bz, r) {
  const n = Math.ceil(Math.hypot(bx - ax, bz - az) / 0.25);
  for (let i = 0; i <= n; i++) {
    const k = i / n;
    if (bodyBlocked(ax + (bx - ax) * k, 0.06, az + (bz - az) * k, r, 1.7)) return false;
  }
  return true;
}

/** Builds the walkable node grid once (floor level only). */
function nav() {
  if (NODES && NODES_VERSION === getMapVersion()) return NODES; // rebuilt when the map changes
  NODES_VERSION = getMapVersion();
  NODES = [];
  const index = new Map();
  for (let x = MAP_BOUNDS.minX + 1; x <= MAP_BOUNDS.maxX - 1; x += GRID) {
    for (let z = MAP_BOUNDS.minZ + 1; z <= MAP_BOUNDS.maxZ - 1; z += GRID) {
      if (bodyBlocked(x, 0.06, z, 0.55, 1.7)) continue;
      index.set(x + ',' + z, NODES.length);
      NODES.push({ x, z, n: [] });
    }
  }
  for (const [i, a] of NODES.entries()) {
    for (const [dx, dz] of [[GRID, 0], [0, GRID], [GRID, GRID], [GRID, -GRID]]) {
      const j = index.get((a.x + dx) + ',' + (a.z + dz));
      if (j === undefined) continue;
      const b = NODES[j];
      if (segmentClear(a.x, a.z, b.x, b.z, 0.45)) { a.n.push(j); b.n.push(i); }
    }
  }
  return NODES;
}

/** Nearest node that can be walked to in a straight line (falls back to nearest). */
function nearestNode(x, z) {
  const nodes = nav();
  const sorted = nodes.map((n, i) => [i, (n.x - x) ** 2 + (n.z - z) ** 2]).sort((a, b) => a[1] - b[1]);
  for (let k = 0; k < Math.min(8, sorted.length); k++) {
    const n = nodes[sorted[k][0]];
    if (segmentClear(x, z, n.x, n.z, 0.3)) return sorted[k][0];
  }
  return sorted.length ? sorted[0][0] : -1;
}

/** Breadth-first search; returns a list of {x, z} points. */
function findPath(from, to) {
  const nodes = nav();
  const s = nearestNode(from.x, from.z), g = nearestNode(to.x, to.z);
  if (s < 0 || g < 0) return [];
  const prev = new Int32Array(nodes.length).fill(-2);
  prev[s] = -1;
  const queue = [s];
  for (let qi = 0; qi < queue.length; qi++) {
    const c = queue[qi];
    if (c === g) break;
    for (const nb of nodes[c].n) if (prev[nb] === -2) { prev[nb] = c; queue.push(nb); }
  }
  if (prev[g] === -2) return [];
  const path = [];
  for (let c = g; c !== -1; c = prev[c]) path.push({ x: nodes[c].x, z: nodes[c].z });
  return path.reverse();
}

// ------------------------------------------------------------------ brain
const wrap = a => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };
const approach = (cur, target, maxStep) => {
  const d = target - cur;
  return Math.abs(d) <= maxStep ? target : cur + Math.sign(d) * maxStep;
};

export class BotBrain {
  constructor(difficulty) {
    this.level = DIFFICULTY[difficulty] ? difficulty : 'normal';
    this.d = DIFFICULTY[this.level];
    this.reset();
  }
  reset() {
    this.path = []; this.repathAt = 0;
    this.target = null; this.seenAt = 0; this.nextShot = 0;
    this.aimOff = [0, 0, 0]; this.offAt = 0; this.aimHead = false;
    this.strafe = 0; this.strafeAt = 0;
    this.alert = null;
    this.stuckCheckAt = 0; this.stuckFrom = null;
  }
}

/** Buys the best affordable loadout (called right after a bot spawns). */
export function botBuy(game, p) {
  if (!p.isBot || !game._canBuy(p)) return;
  const free = game.settings.freeWeapons;
  const money = free ? Infinity : p.money;
  if (!p.inv.primary) {
    // noob bots only ever use weak guns
    const pick = BOT_TUNING.weapons[Math.floor(Math.random() * BOT_TUNING.weapons.length)];
    if (pick !== 'pistol' && money >= WEAPONS[pick].price) game._onBuy(p, pick);
  }
  if (BOT_TUNING.buyArmor && p.armor <= 0 && money >= 650) game._onBuy(p, 'armor');
  p.inv.slot = p.inv.primary ? 1 : 2;
}

/** Runs one host tick of AI for a living bot. */
export function updateBot(game, p, dt, t) {
  const b = p.bot, D = b.d;
  if (!p.vel) p.vel = { x: 0, y: 0, z: 0 };
  const frozen = game.phase === 'freeze' || game.phase === 'over' || game.phase === 'lobby';

  // always hold the best weapon
  const wantSlot = p.inv.primary ? 1 : 2;
  if (p.inv.slot !== wantSlot) { p.inv.slot = wantSlot; p.reloadEnd = 0; }
  const wid = game._weaponIn(p, p.inv.slot), w = WEAPONS[wid];
  const ammo = p.inv.ammo[wid];

  // ---- find the closest visible enemy
  const eye = [p.pos.x, p.pos.y + MOVE.EYE_STAND, p.pos.z];
  let best = null, bestDist = Infinity;
  for (const q of game.players.values()) {
    if (q === p || !q.alive || (game.teams && q.team === p.team)) continue;
    const c = [q.pos.x, q.pos.y + 1.3, q.pos.z];
    const dist = Math.hypot(c[0] - eye[0], c[1] - eye[1], c[2] - eye[2]);
    if (dist >= bestDist) continue;
    const dir = [(c[0] - eye[0]) / dist, (c[1] - eye[1]) / dist, (c[2] - eye[2]) / dist];
    // noobs have tunnel vision: short range and only in front of them — unless
    // they're already fighting this enemy or were just shot by them
    const known = q === b.target || (b.alert && b.alert.id === q.id && t - b.alert.t < 2000);
    if (!known) {
      if (dist > BOT_TUNING.viewRange) continue;
      const facing = -Math.sin(p.yaw) * dir[0] + -Math.cos(p.yaw) * dir[2];
      if (facing < BOT_TUNING.viewCone) continue;
    } else if (dist > 70) continue;
    if (raycastMap(eye, dir, dist) < dist - 0.2) continue;
    best = q; bestDist = dist;
  }
  if (best !== b.target) {
    b.target = best;
    // seeing a new enemy takes reaction time (less if it's the one that just shot us)
    const alerted = best && b.alert && b.alert.id === best.id && t - b.alert.t < 2000;
    b.seenAt = t - (alerted ? D.reaction * 500 : 0);
    b.aimHead = Math.random() < D.headChance;
    b.offAt = 0;
  }

  let wishX = 0, wishZ = 0, speedMult = 1;

  if (b.target) {
    const q = b.target;
    if (t >= b.offAt) {
      // new aim error every ~0.4 s; error shrinks the longer the bot tracks
      const tracked = Math.min(1, (t - b.seenAt) / 2000);
      const e = D.aimError * (1 - 0.25 * tracked); // aim improves only a little while tracking
      b.aimOff = [(Math.random() - 0.5) * 2 * e, (Math.random() - 0.5) * 2 * e * 0.7, (Math.random() - 0.5) * 2 * e];
      b.offAt = t + 400;
    }
    const H = q.crouch ? MOVE.CROUCH_HEIGHT : MOVE.STAND_HEIGHT;
    const aimY = q.pos.y + (b.aimHead ? H - MOVE.HEAD_SIZE / 2 : H * 0.6);
    const dx = q.pos.x + b.aimOff[0] - eye[0], dy = aimY + b.aimOff[1] - eye[1], dz = q.pos.z + b.aimOff[2] - eye[2];
    const wantYaw = Math.atan2(-dx, -dz), wantPitch = Math.atan2(dy, Math.hypot(dx, dz));
    p.yaw = wrap(p.yaw + Math.max(-D.turnSpeed * dt, Math.min(D.turnSpeed * dt, wrap(wantYaw - p.yaw))));
    p.pitch = approach(p.pitch, wantPitch, D.turnSpeed * dt);
    const err = Math.abs(wrap(wantYaw - p.yaw)) + Math.abs(wantPitch - p.pitch);

    // ---- shooting
    if (!frozen && game._canFight() && t - b.seenAt > D.reaction * 1000 && err < 0.06 && t >= b.nextShot && !p.reloadEnd) {
      if (w.mag && ammo && ammo.mag <= 0) game._onReload(p);
      else if (bestDist <= (w.range || 200)) {
        game._onShoot(p, { w: wid, d: dirFromAngles(p.yaw, p.pitch) });
        let pause = w.fireInterval * 1000;
        if (!w.auto) pause += 120 + D.burstPause * 1000;
        else if (Math.random() < 0.2) pause += D.burstPause * 1000 * 3; // short bursts
        b.nextShot = t + pause;
      }
    }

    // ---- strafe while fighting, close in when far away
    if (t >= b.strafeAt) {
      b.strafe = Math.random() < BOT_TUNING.standStill ? 0 : (Math.random() < 0.5 ? -1 : 1);
      b.strafeAt = t + 500 + Math.random() * 900;
    }
    const rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw);   // right vector
    const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw);  // forward vector
    wishX = rx * b.strafe; wishZ = rz * b.strafe;
    if (bestDist > 18 && wid !== 'sniper') { wishX += fx; wishZ += fz; }
    speedMult = BOT_TUNING.fightSpeed; // slow while shooting = easy target
    b.path = [];
  } else {
    // ---- no enemy in sight: reload, then hunt the nearest enemy
    if (w.mag && ammo && ammo.mag < w.mag * 0.5 && ammo.reserve > 0 && !p.reloadEnd) game._onReload(p);
    if (b.alert && t - b.alert.t < 1500) {
      // turn toward whoever just shot us
      const a = game.players.get(b.alert.id);
      if (a) p.yaw = wrap(p.yaw + Math.max(-D.turnSpeed * dt, Math.min(D.turnSpeed * dt, wrap(Math.atan2(-(a.pos.x - p.pos.x), -(a.pos.z - p.pos.z)) - p.yaw))));
    }
    if (!frozen && (t >= b.repathAt || !b.path.length)) {
      let goal = null, gd = Infinity;
      for (const q of game.players.values()) {
        if (q === p || !q.alive || (game.teams && q.team === p.team)) continue;
        const d = Math.hypot(q.pos.x - p.pos.x, q.pos.z - p.pos.z);
        if (d < gd) { gd = d; goal = q.pos; }
      }
      if (!goal) { const nodes = nav(); const n = nodes[Math.floor(Math.random() * nodes.length)]; goal = n; }
      b.path = findPath(p.pos, goal);
      b.repathAt = t + 1500 + Math.random() * 1000;
    }
    while (b.path.length && Math.hypot(b.path[0].x - p.pos.x, b.path[0].z - p.pos.z) < 0.9) b.path.shift();
    if (b.path.length) {
      const n = b.path[0];
      const dx = n.x - p.pos.x, dz = n.z - p.pos.z, l = Math.hypot(dx, dz) || 1;
      wishX = dx / l; wishZ = dz / l;
      const wantYaw = Math.atan2(-wishX, -wishZ);
      if (!(b.alert && t - b.alert.t < 1500)) p.yaw = wrap(p.yaw + Math.max(-D.turnSpeed * dt, Math.min(D.turnSpeed * dt, wrap(wantYaw - p.yaw))));
      p.pitch = approach(p.pitch, 0, 2 * dt);
    }
  }

  // ---- movement physics (same rules as the human player)
  if (frozen) { wishX = 0; wishZ = 0; }
  const wl = Math.hypot(wishX, wishZ);
  if (wl > 0) { wishX /= wl; wishZ /= wl; }
  const speed = MOVE.RUN_SPEED * D.speed * speedMult * (w.moveMult || 1);
  let dvx = wishX * speed - p.vel.x, dvz = wishZ * speed - p.vel.z;
  const dl = Math.hypot(dvx, dvz), maxd = MOVE.ACCEL * dt;
  if (dl > maxd) { dvx *= maxd / dl; dvz *= maxd / dl; }
  p.vel.x += dvx; p.vel.z += dvz;
  p.vel.y -= MOVE.GRAVITY * dt;
  const onGround = moveBody(p.pos, p.vel, dt, MOVE.RADIUS, MOVE.STAND_HEIGHT, true);
  if (p.pos.y < -10) { p.pos.y = 1; p.vel.y = 0; }

  // ---- stuck detection: jump and re-plan if barely moving while trying to
  if (t >= b.stuckCheckAt) {
    if (b.stuckFrom && wl > 0 && Math.hypot(p.pos.x - b.stuckFrom.x, p.pos.z - b.stuckFrom.z) < 0.4) {
      if (onGround) p.vel.y = MOVE.JUMP_SPEED;
      b.repathAt = 0;
      b.strafe = -b.strafe;
    }
    b.stuckFrom = { x: p.pos.x, z: p.pos.z };
    b.stuckCheckAt = t + 1000;
  }
}
