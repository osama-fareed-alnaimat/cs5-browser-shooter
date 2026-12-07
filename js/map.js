// =====================================================================
// map.js — maps (see MAPS) and shared geometry. The BOXES list is the single source of truth:
// it is used for rendering AND for collision / raycasts on every peer
// (client prediction and host hit detection).
// Coordinates: X = east/west (CT spawn at +X, T spawn at -X), Y = up.
// =====================================================================
import * as THREE from 'three';
import { MOVE } from './config.js';

/** @type {{min:number[],max:number[],kind:string}[]} Active map's boxes (mutated in place by setMap). */
export const BOXES = [];

function box(x1, z1, x2, z2, y1, y2, kind) {
  BOXES.push({
    min: [Math.min(x1, x2), y1, Math.min(z1, z2)],
    max: [Math.max(x1, x2), y2, Math.max(z1, z2)],
    kind,
  });
}
function crate(x, z, size = 1.2, h = 1.0, y0 = 0) {
  box(x - size / 2, z - size / 2, x + size / 2, z + size / 2, y0, y0 + h, 'crate');
}
const spawnList = (pts, yaw) => pts.map(([x, z]) => ({ x, y: 0, z, yaw }));

// =====================================================================
// MAPS — every map: layout, spawns, buy zones, preview labels, colours.
// =====================================================================
export const MAPS = {
  // ------------------------------------------------------------ Classic
  classic: {
    name: 'Classic', description: 'Three lanes with a raised middle platform',
    bounds: { minX: -32, maxX: 32, minZ: -20, maxZ: 20 },
    build() {
      box(-33, -21, 33, 21, -1, 0, 'floor');
      box(-33, 20, 33, 21, 0, 7, 'outer');
      box(-33, -21, 33, -20, 0, 7, 'outer');
      box(-33, -20, -32, 20, 0, 7, 'outer');
      box(32, -20, 33, 20, 0, 7, 'outer');
      // lane dividers along X (z = ±6..7) with two doorways each
      for (const s of [1, -1]) {
        const z1 = 6 * s, z2 = 7 * s;
        box(-18, z1, -7, z2, 0, 4, 'wall');
        box(-4, z1, 4, z2, 0, 4, 'wall');
        box(7, z1, 18, z2, 0, 4, 'wall');
        box(-7, z1, -4, z2, 3, 4, 'wall');
        box(4, z1, 7, z2, 3, 4, 'wall');
      }
      // spawn room walls (x = ±20..21) with three doorways
      for (const s of [1, -1]) {
        const x1 = 20 * s, x2 = 21 * s;
        box(x1, -20, x2, -15, 0, 4, 'wall');
        box(x1, -11, x2, -3, 0, 4, 'wall');
        box(x1, 3, x2, 11, 0, 4, 'wall');
        box(x1, 15, x2, 20, 0, 4, 'wall');
        box(x1, -15, x2, -11, 3, 4, 'wall');
        box(x1, -3, x2, 3, 3, 4, 'wall');
        box(x1, 11, x2, 15, 3, 4, 'wall');
      }
      // raised platform in the middle with steps
      box(-3, -3, 3, 3, 0, 1.1, 'platform');
      box(-4.2, -1.5, -3, 1.5, 0, 0.55, 'step');
      box(3, -1.5, 4.2, 1.5, 0, 0.55, 'step');
      crate(-12, -3.5); crate(-12, 2.5); crate(12, 3.5); crate(12, -2.5);
      crate(-8, 4.6, 1.0, 1.0); crate(8, -4.6, 1.0, 1.0);
      crate(-15.5, 0, 1.4, 1.0); crate(15.5, 0, 1.4, 1.0); crate(15.5, 0, 1.0, 0.9, 1.0);
      box(-1, 11, 1, 16, 0, 3, 'wall');
      crate(-10, 12.5, 1.4); crate(-10, 12.5, 1.0, 0.9, 1.0); crate(-8.6, 13.2);
      crate(9.5, 16); crate(13, 9.5); crate(5, 18.5); crate(-14, 18.2);
      box(-1, -16, 1, -11, 0, 3, 'wall');
      crate(10, -12.5, 1.4); crate(10, -12.5, 1.0, 0.9, 1.0); crate(8.6, -13.2);
      crate(-9.5, -16); crate(-13, -9.5); crate(-5, -18.5); crate(14, -18.2);
      crate(26, -9.5); crate(27, 10); crate(30.5, 0, 1.2, 1.0);
      crate(-26, 9.5); crate(-27, -10); crate(-30.5, 0, 1.2, 1.0);
    },
    spawns: {
      CT: spawnList([[25, -3], [25, 3], [28, -6], [28, 0], [28, 6]], Math.PI / 2),
      T: spawnList([[-25, -3], [-25, 3], [-28, -6], [-28, 0], [-28, 6]], -Math.PI / 2),
    },
    extraSpawns: [
      { x: 0, y: 1.1, z: 0, yaw: 0 }, { x: -10, y: 0, z: 16, yaw: Math.PI }, { x: 10, y: 0, z: -16, yaw: 0 },
      { x: 14, y: 0, z: 13, yaw: Math.PI / 2 }, { x: -14, y: 0, z: -13, yaw: -Math.PI / 2 },
    ],
    buyZone: { CT: p => p.x > 21, T: p => p.x < -21 },
    labels: [['CT SPAWN', '#7fa6ff', 26.5, 0], ['T SPAWN', '#ffc069', -26.5, 0], ['MIDDLE', '#ffffff', 0, 0],
      ['NORTH LANE', '#dddddd', 0, 14], ['SOUTH LANE', '#dddddd', 0, -14]],
    look: { sky: 0x9cc6e8, wall: 0xffffff, outer: 0xc8b088, floor: 0xffffff },
  },

  // ------------------------------------------------------------ Sandstorm (original desert map)
  // Two bomb sites (A north-east, B south-east), T spawn west, CT spawn east.
  // Routes: Long A (north), Short A via the catwalk gap, Mid with mid-doors,
  // Tunnels to B (south) with a lower-tunnel link to mid.
  sandstorm: {
    name: 'Sandstorm', description: 'Desert town with two bomb sites, long, short, mid and tunnels',
    bounds: { minX: -40, maxX: 40, minZ: -28, maxZ: 28 },
    build() {
      box(-41, -29, 41, 29, -1, 0, 'floor');
      box(-41, 28, 41, 29, 0, 8, 'outer');
      box(-41, -29, 41, -28, 0, 8, 'outer');
      box(-41, -28, -40, 28, 0, 8, 'outer');
      box(40, -28, 41, 28, 0, 8, 'outer');
      // --- buildings (6 m tall)
      box(-28, 6, -8, 20, 0, 6, 'wall');        // block between mid and long
      box(-8, 6, 4, 14, 0, 6, 'wall');          // mid north wall (west of catwalk)
      box(8, 6, 13, 14, 0, 6, 'wall');          // mid north wall (east of catwalk)
      box(-8, 18, 10, 20, 0, 4, 'wall');        // wall between short and long
      box(13, 6, 26, 12, 0, 6, 'wall');         // A-side block next to CT
      box(-28, -18, -6, -6, 0, 6, 'wall');      // block between mid and tunnels (west)
      box(-2, -18, 13, -6, 0, 6, 'wall');       // block between mid and tunnels (east) — gap = lower tunnel
      box(13, -12, 26, -6, 0, 6, 'wall');       // B-side block next to CT
      // --- mid doors (x 13..14) with a gap in the centre and a lintel
      box(13, -6, 14, -2, 0, 5, 'wall');
      box(13, 2, 14, 6, 0, 5, 'wall');
      box(13, -2, 14, 2, 3.2, 5, 'wall');
      // --- long doors (x -20..-19) with a gap
      box(-20, 20, -19, 22.2, 0, 5, 'wall');
      box(-20, 25, -19, 28, 0, 5, 'wall');
      box(-20, 22.2, -19, 25, 3.2, 5, 'wall');
      // --- bomb site A: raised platform with steps
      box(28, 18, 36, 26, 0, 1.1, 'platform');
      box(26.8, 20, 28, 24, 0, 0.55, 'step');
      crate(22, 16, 1.4); crate(22, 16, 1.0, 0.9, 1.0); crate(32, 14, 1.2); crate(38, 21, 1.2); crate(20, 25, 1.2);
      crate(33, 22, 1.2, 1.0, 1.1);
      // --- bomb site B: platform with steps
      box(30, -26, 38, -18, 0, 1.0, 'platform');
      box(28.8, -24, 30, -20, 0, 0.5, 'step');
      crate(22, -15, 1.4); crate(22, -15, 1.0, 0.9, 1.0); crate(24, -24, 1.2); crate(35, -14, 1.2); crate(34, -22, 1.2, 1.0, 1.0);
      // --- spawns
      crate(-35, -7, 1.2); crate(-33, 8, 1.4); crate(-38, 1, 1.2, 1.0);
      crate(37, -4.5, 1.2); crate(37, 4.5, 1.4); crate(20, 3, 1.2); crate(22, -3, 1.2);
      // --- mid
      crate(-16, -2.5, 1.4); crate(-16, -2.5, 1.0, 0.9, 1.0); crate(-4, 3.5, 1.2); crate(4, -3.5, 1.2); crate(6, 1.5, 1.4, 1.3);
      // --- short, long, tunnels
      crate(0, 16, 1.2); crate(12, 16, 1.4);
      crate(-6, 26, 1.4); crate(4, 22, 1.2); crate(12, 26, 1.2);
      crate(-20, -23, 1.2); crate(-8, -26, 1.2); crate(4, -21, 1.4); crate(4, -21, 1.0, 0.9, 1.0);
    },
    spawns: {
      CT: spawnList([[31, -3], [31, 3], [34, 0], [34, -5.5], [34, 5.5]], Math.PI / 2),
      T: spawnList([[-34, -4], [-34, 0], [-34, 4], [-36.5, -2], [-36.5, 2]], -Math.PI / 2),
    },
    extraSpawns: [
      { x: -10, y: 0, z: 0, yaw: -Math.PI / 2 }, { x: -4, y: 0, z: 24, yaw: -Math.PI / 2 }, { x: -4, y: 0, z: 16, yaw: -Math.PI / 2 },
      { x: 24, y: 0, z: 20, yaw: Math.PI / 2 }, { x: 24, y: 0, z: -20, yaw: Math.PI / 2 },
      { x: -14, y: 0, z: -23, yaw: -Math.PI / 2 }, { x: 18, y: 0, z: 0, yaw: Math.PI / 2 },
    ],
    buyZone: { CT: p => p.x > 28 && Math.abs(p.z) < 8, T: p => p.x < -28 && Math.abs(p.z) < 10 },
    labels: [['T SPAWN', '#ffc069', -34, 0], ['CT SPAWN', '#7fa6ff', 34, 0], ['MID', '#ffffff', -6, 0],
      ['LONG A', '#ffe3a8', -10, 24], ['SHORT A', '#ffe3a8', 1, 16], ['SITE A', '#ff8a7a', 30, 22],
      ['TUNNELS', '#ffe3a8', -12, -23], ['SITE B', '#ff8a7a', 30, -20]],
    look: { sky: 0xeed6a8, wall: 0xffe0b8, outer: 0xd9a86c, floor: 0xffe6c4 },
  },
};

/** Maps offered in the menus, in order. */
export const MAP_LIST = Object.entries(MAPS).map(([id, m]) => ({ id, name: m.name, description: m.description }));

export const SPAWNS = { CT: [], T: [] };
/** All spawn points, used by free-for-all */
export const ALL_SPAWNS = [];
export const MAP_BOUNDS = { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
let currentMapId = null;
let mapVersion = 0;

/** Switches the active map (collision, spawns, bounds). Returns true if it changed. */
export function setMap(id) {
  if (!MAPS[id]) id = 'classic';
  if (id === currentMapId) return false;
  const def = MAPS[id];
  BOXES.length = 0;
  def.build();
  SPAWNS.CT.length = 0; SPAWNS.CT.push(...def.spawns.CT);
  SPAWNS.T.length = 0; SPAWNS.T.push(...def.spawns.T);
  ALL_SPAWNS.length = 0; ALL_SPAWNS.push(...def.spawns.CT, ...def.spawns.T, ...def.extraSpawns);
  Object.assign(MAP_BOUNDS, def.bounds);
  currentMapId = id;
  mapVersion++;
  return true;
}
export function getMapId() { return currentMapId; }
/** Changes every time the map changes (bots use it to rebuild navigation). */
export function getMapVersion() { return mapVersion; }
export function mapLabels() { return MAPS[currentMapId].labels; }

/** True if a position is inside the given team's buy zone (spawn area). */
export function inSpawnZone(team, pos) {
  const z = MAPS[currentMapId].buyZone[team];
  return z ? z(pos) : false;
}

setMap('classic');

// ---------- Collision / raycasts (shared) ----------

/** Ray vs AABB (slab method). Returns hit distance or -1. o,d are [x,y,z]. */
export function rayAABB(o, d, min, max) {
  let tmin = 0, tmax = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) {
      if (o[i] < min[i] || o[i] > max[i]) return -1;
    } else {
      let t1 = (min[i] - o[i]) / d[i], t2 = (max[i] - o[i]) / d[i];
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return -1;
    }
  }
  return tmin;
}

/** Distance to the first map box hit along the ray, or maxDist. */
export function raycastMap(o, d, maxDist = 1000) {
  let best = maxDist;
  for (const b of BOXES) {
    const t = rayAABB(o, d, b.min, b.max);
    if (t >= 0 && t < best) best = t;
  }
  return best;
}

function overlapBox(px, py, pz, r, h, b) {
  return px + r > b.min[0] && px - r < b.max[0] &&
         py + h > b.min[1] && py < b.max[1] &&
         pz + r > b.min[2] && pz - r < b.max[2];
}

/** True if a body (feet at py, radius r, height h) overlaps any map box. */
export function bodyBlocked(px, py, pz, r, h) {
  for (const b of BOXES) if (overlapBox(px, py, pz, r, h, b)) return true;
  return false;
}

/**
 * Moves a body with axis-separated AABB collision and auto step-up.
 * pos/vel are {x,y,z} and are modified in place. Returns onGround.
 */
export function moveBody(pos, vel, dt, r, h, allowStep) {
  let onGround = false;
  pos.y += vel.y * dt;
  for (const b of BOXES) {
    if (!overlapBox(pos.x, pos.y, pos.z, r, h, b)) continue;
    if (vel.y <= 0) { pos.y = b.max[1]; onGround = true; }
    else pos.y = b.min[1] - h - 0.001;
    vel.y = 0;
  }
  for (const axis of [0, 2]) {
    const key = axis === 0 ? 'x' : 'z';
    pos[key] += vel[key] * dt;
    for (const b of BOXES) {
      if (!overlapBox(pos.x, pos.y, pos.z, r, h, b)) continue;
      const rise = b.max[1] - pos.y;
      if (allowStep && onGround && rise > 0 && rise <= MOVE.STEP_HEIGHT &&
          !bodyBlocked(pos.x, b.max[1] + 0.001, pos.z, r, h)) {
        pos.y = b.max[1];
        continue;
      }
      if (vel[key] > 0) pos[key] = b.min[axis] - r - 0.001;
      else pos[key] = b.max[axis] + r + 0.001;
      vel[key] = 0;
    }
  }
  return onGround;
}

// ---------- Rendering ----------

function makeTexture(draw, size = 128) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
function speckle(g, s, n, alpha) {
  for (let i = 0; i < n; i++) {
    g.fillStyle = `rgba(0,0,0,${Math.random() * alpha})`;
    g.fillRect(Math.random() * s, Math.random() * s, 2, 2);
  }
}

/** Scales a BoxGeometry's UVs so textures tile at `tile` metres. */
function worldUV(geo, sx, sy, sz, tile) {
  const uv = geo.attributes.uv;
  // face order: +x, -x, +y, -y, +z, -z (4 vertices each)
  const dims = [[sz, sy], [sz, sy], [sx, sz], [sx, sz], [sx, sy], [sx, sy]];
  for (let f = 0; f < 6; f++) {
    for (let v = 0; v < 4; v++) {
      const i = f * 4 + v;
      uv.setXY(i, uv.getX(i) * dims[f][0] / tile, uv.getY(i) * dims[f][1] / tile);
    }
  }
}

/**
 * Builds meshes + lights for the active map and adds them to the scene.
 * Returns the group so it can be removed when the map changes.
 */
export function buildMap(scene) {
  const look = MAPS[currentMapId].look;
  const floorTex = makeTexture((g, s) => {
    g.fillStyle = '#b59f78'; g.fillRect(0, 0, s, s);
    speckle(g, s, 500, 0.12);
    g.strokeStyle = 'rgba(60,45,25,0.35)'; g.lineWidth = 2; g.strokeRect(1, 1, s - 2, s - 2);
  });
  const wallTex = makeTexture((g, s) => {
    g.fillStyle = '#d8c49a'; g.fillRect(0, 0, s, s);
    speckle(g, s, 400, 0.08);
    g.strokeStyle = 'rgba(90,70,40,0.35)'; g.lineWidth = 2;
    for (let y = 0; y <= s; y += s / 4) { g.beginPath(); g.moveTo(0, y); g.lineTo(s, y); g.stroke(); }
    for (let row = 0; row < 4; row++) {
      const off = row % 2 ? s / 4 : 0;
      for (let x = off; x < s; x += s / 2) { g.beginPath(); g.moveTo(x, row * s / 4); g.lineTo(x, (row + 1) * s / 4); g.stroke(); }
    }
  });
  const crateTex = makeTexture((g, s) => {
    g.fillStyle = '#9a6a35'; g.fillRect(0, 0, s, s);
    g.strokeStyle = '#5e3c18'; g.lineWidth = 10; g.strokeRect(5, 5, s - 10, s - 10);
    g.lineWidth = 8; g.beginPath(); g.moveTo(8, 8); g.lineTo(s - 8, s - 8); g.stroke();
    g.strokeStyle = 'rgba(60,35,10,0.4)'; g.lineWidth = 2;
    for (let y = 20; y < s; y += 18) { g.beginPath(); g.moveTo(10, y); g.lineTo(s - 10, y); g.stroke(); }
  });

  const mats = {
    floor: new THREE.MeshLambertMaterial({ map: floorTex, color: look.floor }),
    outer: new THREE.MeshLambertMaterial({ map: wallTex, color: look.outer }),
    wall: new THREE.MeshLambertMaterial({ map: wallTex, color: look.wall }),
    crate: new THREE.MeshLambertMaterial({ map: crateTex }),
    platform: new THREE.MeshLambertMaterial({ map: wallTex, color: 0x9a9a9a }),
    step: new THREE.MeshLambertMaterial({ map: wallTex, color: 0x8a8a8a }),
  };

  const group = new THREE.Group();
  for (const b of BOXES) {
    const sx = b.max[0] - b.min[0], sy = b.max[1] - b.min[1], sz = b.max[2] - b.min[2];
    const geo = new THREE.BoxGeometry(sx, sy, sz);
    if (b.kind !== 'crate') worldUV(geo, sx, sy, sz, b.kind === 'floor' ? 2 : 2);
    const mesh = new THREE.Mesh(geo, mats[b.kind] || mats.wall);
    mesh.position.set((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
    mesh.receiveShadow = true;
    mesh.castShadow = b.kind !== 'floor' && b.kind !== 'outer';
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
  }
  scene.add(group);

  // sky + lights (inside the group so a map change removes them too)
  scene.background = new THREE.Color(look.sky);
  scene.fog = new THREE.Fog(look.sky, 70, 170);
  group.add(new THREE.HemisphereLight(0xdfefff, 0x8a7458, 0.9));
  const sun = new THREE.DirectionalLight(0xfff1d6, 1.6);
  sun.position.set(18, 40, 12);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  const B = MAP_BOUNDS;
  sc.left = B.minX - 6; sc.right = B.maxX + 6; sc.top = B.maxZ + 6; sc.bottom = B.minZ - 6; sc.near = 1; sc.far = 120;
  sun.shadow.bias = -0.0008;
  group.add(sun);
  return group;
}
