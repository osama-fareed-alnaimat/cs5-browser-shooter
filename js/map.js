// =====================================================================
// map.js — map geometry. The BOXES list is the single source of truth:
// it is used for rendering AND for collision / raycasts on every peer
// (client prediction and host hit detection).
// Coordinates: X = east/west (CT spawn at +X, T spawn at -X), Y = up.
// =====================================================================
import * as THREE from 'three';
import { MOVE } from './config.js';

/** @type {{min:number[],max:number[],kind:string}[]} */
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

// ---------- Layout ----------
// floor + outer walls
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
  box(-7, z1, -4, z2, 3, 4, 'wall'); // door lintels
  box(4, z1, 7, z2, 3, 4, 'wall');
}

// spawn room walls (x = ±20..21) with three doorways (one per lane)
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

// raised platform in the middle with steps on both sides
box(-3, -3, 3, 3, 0, 1.1, 'platform');
box(-4.2, -1.5, -3, 1.5, 0, 0.55, 'step');
box(3, -1.5, 4.2, 1.5, 0, 0.55, 'step');

// middle lane crates
crate(-12, -3.5); crate(-12, 2.5); crate(12, 3.5); crate(12, -2.5);
crate(-8, 4.6, 1.0, 1.0); crate(8, -4.6, 1.0, 1.0);
crate(-15.5, 0, 1.4, 1.0); crate(15.5, 0, 1.4, 1.0); crate(15.5, 0, 1.0, 0.9, 1.0);

// north lane (z 7..20)
box(-1, 11, 1, 16, 0, 3, 'wall');
crate(-10, 12.5, 1.4); crate(-10, 12.5, 1.0, 0.9, 1.0); crate(-8.6, 13.2);
crate(9.5, 16); crate(13, 9.5); crate(5, 18.5); crate(-14, 18.2);
// south lane (z -20..-7)
box(-1, -16, 1, -11, 0, 3, 'wall');
crate(10, -12.5, 1.4); crate(10, -12.5, 1.0, 0.9, 1.0); crate(8.6, -13.2);
crate(-9.5, -16); crate(-13, -9.5); crate(-5, -18.5); crate(14, -18.2);
// spawn cover
crate(26, -9.5); crate(27, 10); crate(30.5, 0, 1.2, 1.0);
crate(-26, 9.5); crate(-27, -10); crate(-30.5, 0, 1.2, 1.0);

export const SPAWNS = {
  CT: [[25, -3], [25, 3], [28, -6], [28, 0.0], [28, 6]].map(([x, z]) => ({ x, y: 0, z, yaw: Math.PI / 2 })),
  T: [[-25, -3], [-25, 3], [-28, -6], [-28, 0.0], [-28, 6]].map(([x, z]) => ({ x, y: 0, z, yaw: -Math.PI / 2 })),
};
/** All spawn points, used by free-for-all */
export const ALL_SPAWNS = [
  ...SPAWNS.CT, ...SPAWNS.T,
  { x: 0, y: 1.1, z: 0, yaw: 0 }, { x: -10, y: 0, z: 16, yaw: Math.PI }, { x: 10, y: 0, z: -16, yaw: 0 },
  { x: 14, y: 0, z: 13, yaw: Math.PI / 2 }, { x: -14, y: 0, z: -13, yaw: -Math.PI / 2 },
];

export const MAP_BOUNDS = { minX: -32, maxX: 32, minZ: -20, maxZ: 20 };

/** True if a position is inside the given team's spawn room (buy zone). */
export function inSpawnZone(team, pos) {
  if (team === 'CT') return pos.x > 21;
  if (team === 'T') return pos.x < -21;
  return false;
}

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

/** Builds meshes + lights for the map and adds them to the scene. */
export function buildMap(scene) {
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
    floor: new THREE.MeshLambertMaterial({ map: floorTex }),
    outer: new THREE.MeshLambertMaterial({ map: wallTex, color: 0xc8b088 }),
    wall: new THREE.MeshLambertMaterial({ map: wallTex }),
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

  // sky + lights
  scene.background = new THREE.Color(0x9cc6e8);
  scene.fog = new THREE.Fog(0x9cc6e8, 60, 140);
  scene.add(new THREE.HemisphereLight(0xdfefff, 0x8a7458, 0.9));
  const sun = new THREE.DirectionalLight(0xfff1d6, 1.6);
  sun.position.set(18, 40, 12);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -38; sc.right = 38; sc.top = 26; sc.bottom = -26; sc.near = 1; sc.far = 100;
  sun.shadow.bias = -0.0008;
  scene.add(sun);
  return group;
}
