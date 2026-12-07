// =====================================================================
// models.js — detailed low-poly models built from boxes / cylinders:
//  * buildGunModel(id)   — pistol, SMG, rifle, sniper, knife, grenade
//  * buildHands()        — first-person gloves + sleeves
//  * buildSoldier(look)  — animated third-person soldier
// All units are metres. Guns point along -Z with the grip at the origin.
// =====================================================================
import * as THREE from 'three';

const C = {
  black: 0x17181a, gunmetal: 0x2c3036, steel: 0x6b737c, bright: 0xc9d0d8,
  wood: 0x7b4a26, woodDark: 0x5a3519, olive: 0x4f5a2c, tan: 0xa98d5f, rubber: 0x222222,
  glove: 0x2a2724, skin: 0xd8a67e,
};

const matCache = new Map();
/** Shared materials; overlay = drawn on top of the world (first-person view model). */
function mat(color, overlay) {
  const key = color + (overlay ? 'o' : '');
  if (!matCache.has(key)) {
    const m = new THREE.MeshLambertMaterial({ color });
    if (overlay) { m.depthTest = false; m.depthWrite = false; }
    matCache.set(key, m);
  }
  return matCache.get(key);
}

const geoCache = new Map();
function boxGeo(w, h, l) {
  const k = `b${w},${h},${l}`;
  if (!geoCache.has(k)) geoCache.set(k, new THREE.BoxGeometry(w, h, l));
  return geoCache.get(k);
}
function cylGeo(r, l, seg = 10) {
  const k = `c${r},${l},${seg}`;
  if (!geoCache.has(k)) { const g = new THREE.CylinderGeometry(r, r, l, seg); g.rotateX(Math.PI / 2); geoCache.set(k, g); }
  return geoCache.get(k);
}

/** Small builder: adds parts to a group. */
function builder(group, overlay, shadows) {
  const add = (geo, color, x, y, z, rx = 0) => {
    const m = new THREE.Mesh(geo, mat(color, overlay));
    m.position.set(x, y, z);
    m.rotation.x = rx;
    if (overlay) m.renderOrder = 999;
    if (shadows) m.castShadow = true;
    group.add(m);
    return m;
  };
  return {
    box: (w, h, l, x, y, z, color, rx) => add(boxGeo(w, h, l), color, x, y, z, rx),
    cyl: (r, l, x, y, z, color) => add(cylGeo(r, l), color, x, y, z),
  };
}

/**
 * Builds a weapon model.
 * @param {string} id weapon id
 * @param {{overlay?: boolean, shadows?: boolean}} opts
 */
export function buildGunModel(id, opts = {}) {
  const g = new THREE.Group();
  const { box, cyl } = builder(g, !!opts.overlay, !!opts.shadows);
  switch (id) {
    case 'pistol':
      box(0.036, 0.034, 0.19, 0, 0.045, -0.075, C.steel);         // slide
      box(0.037, 0.006, 0.17, 0, 0.064, -0.075, C.gunmetal);       // slide top
      for (let i = 0; i < 4; i++) box(0.038, 0.02, 0.004, 0, 0.045, 0.0 + i * 0.008, C.gunmetal); // serrations
      box(0.032, 0.022, 0.16, 0, 0.018, -0.07, C.black);           // frame
      box(0.034, 0.105, 0.048, 0, -0.04, 0.008, C.black, 0.22);    // grip
      box(0.036, 0.09, 0.03, 0, -0.04, 0.012, C.rubber, 0.22);     // grip panel
      box(0.006, 0.02, 0.04, 0, 0.0, -0.04, C.black);              // trigger guard
      cyl(0.008, 0.02, 0, 0.045, -0.175, C.black);                 // muzzle
      box(0.006, 0.008, 0.006, 0, 0.07, -0.16, C.bright);          // front sight
      box(0.02, 0.008, 0.006, 0, 0.07, 0.01, C.black);             // rear sight
      break;
    case 'smg':
      box(0.05, 0.07, 0.3, 0, 0.02, -0.12, C.gunmetal);            // receiver
      box(0.052, 0.012, 0.26, 0, 0.06, -0.12, C.black);            // top rail
      cyl(0.014, 0.12, 0, 0.025, -0.33, C.black);                  // barrel
      cyl(0.022, 0.1, 0, 0.025, -0.42, C.black);                   // suppressor-style shroud
      box(0.03, 0.17, 0.038, 0, -0.1, -0.1, C.black, -0.05);       // long straight magazine
      box(0.034, 0.1, 0.045, 0, -0.06, 0.03, C.rubber, 0.25);      // grip
      box(0.03, 0.07, 0.03, 0, -0.04, -0.22, C.rubber);            // fore grip
      box(0.02, 0.03, 0.2, 0, 0.02, 0.13, C.black);                // folded stock
      box(0.012, 0.02, 0.012, 0, 0.075, -0.22, C.bright);          // front sight
      break;
    case 'rifle':
      box(0.055, 0.08, 0.34, 0, 0.02, -0.08, C.gunmetal);          // receiver
      box(0.058, 0.03, 0.12, 0, 0.07, -0.05, C.black);             // rear sight block
      box(0.062, 0.07, 0.26, 0, 0.015, -0.38, C.wood);             // handguard
      box(0.05, 0.02, 0.24, 0, 0.055, -0.38, C.woodDark);          // upper handguard
      cyl(0.012, 0.3, 0, 0.03, -0.64, C.black);                    // barrel
      cyl(0.006, 0.22, 0, 0.065, -0.5, C.steel);                   // gas tube
      box(0.012, 0.05, 0.012, 0, 0.065, -0.66, C.black);           // front sight post
      cyl(0.017, 0.05, 0, 0.03, -0.8, C.black);                    // muzzle brake
      box(0.04, 0.16, 0.06, 0, -0.1, -0.13, C.black, 0.32);        // curved magazine (upper)
      box(0.04, 0.08, 0.06, 0, -0.2, -0.09, C.black, 0.55);        // curved magazine (lower)
      box(0.035, 0.1, 0.045, 0, -0.06, 0.05, C.woodDark, 0.3);     // pistol grip
      box(0.05, 0.09, 0.28, 0, -0.01, 0.22, C.wood);               // stock
      box(0.052, 0.11, 0.03, 0, -0.02, 0.36, C.rubber);            // butt pad
      break;
    case 'sniper':
      box(0.055, 0.075, 0.42, 0, 0.02, -0.12, C.olive);            // receiver / chassis
      cyl(0.014, 0.5, 0, 0.03, -0.58, C.black);                    // long barrel
      box(0.045, 0.045, 0.07, 0, 0.03, -0.86, C.black);            // muzzle brake
      cyl(0.024, 0.34, 0, 0.11, -0.12, C.black);                   // scope tube
      cyl(0.034, 0.07, 0, 0.11, -0.3, C.black);                    // objective bell
      cyl(0.03, 0.05, 0, 0.11, 0.06, C.black);                     // eyepiece
      box(0.02, 0.05, 0.02, 0, 0.075, -0.2, C.gunmetal);           // scope mounts
      box(0.02, 0.05, 0.02, 0, 0.075, -0.02, C.gunmetal);
      box(0.06, 0.012, 0.012, 0.035, 0.035, 0.05, C.steel);        // bolt handle
      box(0.03, 0.08, 0.05, 0, -0.06, -0.08, C.black);             // magazine
      box(0.035, 0.11, 0.045, 0, -0.07, 0.07, C.olive, 0.3);       // grip
      box(0.05, 0.11, 0.32, 0, -0.01, 0.28, C.olive);              // stock
      box(0.04, 0.03, 0.14, 0, 0.05, 0.28, C.olive);               // cheek rest
      box(0.012, 0.12, 0.012, 0.02, -0.07, -0.5, C.black, 0.4);    // bipod legs (folded)
      box(0.012, 0.12, 0.012, -0.02, -0.07, -0.5, C.black, 0.4);
      break;
    case 'knife':
      box(0.028, 0.034, 0.11, 0, 0, 0.04, C.rubber);               // handle
      for (let i = 0; i < 3; i++) box(0.03, 0.036, 0.006, 0, 0, 0.0 + i * 0.03, C.black); // grip rings
      box(0.08, 0.014, 0.016, 0, 0.004, -0.018, C.steel);          // cross guard
      box(0.008, 0.036, 0.17, 0, 0.004, -0.11, C.bright);          // blade
      box(0.007, 0.022, 0.05, 0, 0.0, -0.215, C.bright);           // tip
      box(0.009, 0.008, 0.15, 0, 0.022, -0.1, C.steel);            // spine
      break;
    case 'grenade':
      cyl(0.034, 0.09, 0, 0, 0, C.olive).rotation.x = Math.PI / 2; // body (upright)
      box(0.02, 0.02, 0.02, 0, 0.055, 0, C.steel);                 // fuse head
      box(0.012, 0.075, 0.016, 0.03, 0.02, 0, C.steel);            // spoon
      box(0.025, 0.004, 0.025, -0.02, 0.07, 0, C.bright);          // pin ring
      break;
  }
  return g;
}

/** First-person gloves and sleeves, positioned to hold a gun whose grip is at the origin. */
export function buildHands(sleeveColor, opts = { overlay: true }) {
  const g = new THREE.Group();
  const { box } = builder(g, opts.overlay, false);
  // right hand on the grip
  box(0.06, 0.07, 0.08, 0.005, -0.04, 0.02, C.glove);
  box(0.062, 0.066, 0.15, 0.015, -0.075, 0.1, sleeveColor, -0.4);
  // left hand forward under the gun
  const left = new THREE.Group();
  const lb = builder(left, opts.overlay, false);
  lb.box(0.06, 0.06, 0.08, 0, 0, 0, C.glove);
  lb.box(0.062, 0.066, 0.16, -0.04, -0.045, 0.1, sleeveColor, -0.3);
  g.add(left);
  g.userData.leftHand = left;
  return g;
}

/** Where the support hand goes for each weapon (z along the gun). */
export const LEFT_HAND_Z = { pistol: -0.03, smg: -0.22, rifle: -0.36, sniper: -0.42, knife: null, grenade: null };

/**
 * Third-person soldier with team uniform, vest, helmet and animatable legs/arms.
 * Returns { group, body, legL, legR, armR, armL, gunSocket, head, setColors(look), setWeapon(id) }.
 * look = { uniform, vest, helmet }
 */
export function buildSoldier(look) {
  const group = new THREE.Group();
  const body = new THREE.Group();          // scaled for crouching
  group.add(body);
  const mats = {
    uniform: new THREE.MeshLambertMaterial({ color: look.uniform }),
    vest: new THREE.MeshLambertMaterial({ color: look.vest }),
    helmet: new THREE.MeshLambertMaterial({ color: look.helmet }),
  };
  const part = (parent, geo, material, x, y, z) => {
    const m = new THREE.Mesh(geo, material);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const boot = mat(0x1d1b19), skin = mat(C.skin), glove = mat(C.glove), black = mat(C.black), goggle = mat(0x2b3a44);

  // legs: pivot at the hip so they can swing
  const makeLeg = x => {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.92, 0);
    part(pivot, boxGeo(0.17, 0.46, 0.2), mats.uniform, 0, -0.23, 0);     // thigh
    part(pivot, boxGeo(0.155, 0.38, 0.18), mats.uniform, 0, -0.65, 0);   // shin
    part(pivot, boxGeo(0.17, 0.12, 0.27), boot, 0, -0.86, -0.04);         // boot
    part(pivot, boxGeo(0.18, 0.1, 0.21), mats.vest, 0, -0.44, -0.01);     // knee pad
    body.add(pivot);
    return pivot;
  };
  const legL = makeLeg(-0.11), legR = makeLeg(0.11);

  // torso
  part(body, boxGeo(0.46, 0.2, 0.26), mats.uniform, 0, 0.98, 0);          // hips / belt area
  part(body, boxGeo(0.48, 0.05, 0.27), black, 0, 1.07, 0);                // belt
  part(body, boxGeo(0.46, 0.42, 0.26), mats.uniform, 0, 1.3, 0);          // chest
  part(body, boxGeo(0.5, 0.36, 0.32), mats.vest, 0, 1.3, 0);              // vest
  part(body, boxGeo(0.12, 0.1, 0.05), mats.vest, -0.12, 1.2, -0.18);       // pouches
  part(body, boxGeo(0.12, 0.1, 0.05), mats.vest, 0.12, 1.2, -0.18);
  part(body, boxGeo(0.1, 0.06, 0.1), skin, 0, 1.53, 0);                   // neck

  // head
  const head = new THREE.Group();
  head.position.set(0, 1.62, 0);
  part(head, boxGeo(0.22, 0.24, 0.22), skin, 0, 0, 0);                    // face
  part(head, boxGeo(0.26, 0.11, 0.27), mats.helmet, 0, 0.1, 0.005);        // helmet
  part(head, boxGeo(0.28, 0.03, 0.29), mats.helmet, 0, 0.05, 0.005);       // helmet rim
  part(head, boxGeo(0.2, 0.05, 0.02), goggle, 0, 0.02, -0.115);           // goggles
  part(head, boxGeo(0.2, 0.08, 0.02), black, 0, -0.07, -0.112);           // face mask
  body.add(head);

  // arms reaching forward to hold the gun (pivot at the shoulders)
  const makeArm = (x, reach) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, 1.44, 0);
    pivot.rotation.x = -1.15;
    part(pivot, boxGeo(0.13, 0.3, 0.14), mats.uniform, 0, -0.15, 0);      // upper arm
    part(pivot, boxGeo(0.12, reach, 0.12), mats.uniform, 0, -0.3 - reach / 2, 0.02); // forearm
    part(pivot, boxGeo(0.1, 0.09, 0.1), glove, 0, -0.34 - reach, 0.02);   // hand
    body.add(pivot);
    return pivot;
  };
  const armR = makeArm(0.22, 0.24), armL = makeArm(-0.22, 0.34);
  armL.rotation.z = 0.35;

  // gun socket in front of the chest
  const gunSocket = new THREE.Group();
  gunSocket.position.set(0.12, 1.3, -0.4);
  body.add(gunSocket);

  let currentGun = null, currentId = null;
  return {
    group, body, legL, legR, armL, armR, head, gunSocket,
    setColors(l) { mats.uniform.color.setHex(l.uniform); mats.vest.color.setHex(l.vest); mats.helmet.color.setHex(l.helmet); },
    setWeapon(id) {
      if (id === currentId) return;
      currentId = id;
      if (currentGun) gunSocket.remove(currentGun);
      currentGun = id ? buildGunModel(id, { shadows: true }) : null;
      if (currentGun) gunSocket.add(currentGun);
    },
    dispose() { for (const m of Object.values(mats)) m.dispose(); },
  };
}

/** Uniform colours per team; free-for-all players get a colour per id. */
export function soldierLook(team, id = '') {
  if (team === 'CT') return { uniform: 0x3e5878, vest: 0x26374d, helmet: 0x2f4560 };
  if (team === 'T') return { uniform: 0x8c6d43, vest: 0x5c4425, helmet: 0x6e5432 };
  const palette = [[0x3f7a4f, 0x2a5236], [0x7a3f6e, 0x52294a], [0x4a4f8c, 0x30335e], [0x8c4a3f, 0x5e302a], [0x3f7a80, 0x2a5257]];
  let h = 0; for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const [u, v] = palette[h % palette.length];
  return { uniform: u, vest: v, helmet: v };
}
