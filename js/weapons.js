// =====================================================================
// weapons.js — client-side weapon handling: inventory (synced from the
// host), predicted firing / ammo / reload, spread, recoil pattern,
// sniper scope and the first-person view model.
// The host re-checks every shot (fire rate, ammo, hit detection).
// =====================================================================
import * as THREE from 'three';
import { WEAPONS, MOVE } from './config.js';

/** View direction from yaw/pitch (yaw 0 looks toward -Z). */
export function dirFromAngles(yaw, pitch) {
  const cp = Math.cos(pitch);
  return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
}

/** Random direction inside a cone of half-angle `spread` around d. */
export function applySpread(d, spread) {
  if (spread <= 0) return d;
  const up = Math.abs(d[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0];
  let rx = d[1] * up[2] - d[2] * up[1], ry = d[2] * up[0] - d[0] * up[2], rz = d[0] * up[1] - d[1] * up[0];
  const rl = Math.hypot(rx, ry, rz); rx /= rl; ry /= rl; rz /= rl;
  const ux = ry * d[2] - rz * d[1], uy = rz * d[0] - rx * d[2], uz = rx * d[1] - ry * d[0];
  const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * spread;
  const ca = Math.cos(a) * r, sa = Math.sin(a) * r;
  const out = [d[0] + rx * ca + ux * sa, d[1] + ry * ca + uy * sa, d[2] + rz * ca + uz * sa];
  const l = Math.hypot(out[0], out[1], out[2]);
  return [out[0] / l, out[1] / l, out[2] / l];
}

export class WeaponSystem {
  /**
   * @param {THREE.Camera} camera
   * @param {{send:Function, onShot:Function, sound:Function}} hooks
   */
  constructor(camera, hooks) {
    this.hooks = hooks;
    this.inv = { primary: null, secondary: 'pistol', grenades: 0, slot: 2, ammo: { pistol: { mag: 12, reserve: 36 } } };
    this.slot = 2;
    this.reset();
    this.viewModel = new THREE.Group();
    this.viewModel.scale.setScalar(0.55);
    camera.add(this.viewModel);
    this.modelFor = null;
    this.bob = 0;
    this._refreshModel();
  }

  reset() {
    this.cooldown = 0; this.reloadTimer = 0; this.drawTimer = 0;
    this.bloom = 0; this.recoilIndex = 0; this.recoilAcc = 0; this.sinceShot = 10;
    this.scoped = false; this.aiming = false; this.triggerHeld = true; this.rightHeld = false;
    this.kick = 0; this.lastSpread = 0;
  }

  weaponIn(slot) {
    if (slot === 1) return this.inv.primary;
    if (slot === 2) return this.inv.secondary;
    if (slot === 3) return 'knife';
    if (slot === 4) return this.inv.grenades > 0 ? 'grenade' : null;
    return null;
  }
  get current() { return this.weaponIn(this.slot) || 'knife'; }
  get stats() { return WEAPONS[this.current]; }
  ammo() { return this.inv.ammo[this.current]; }
  get reloading() { return this.reloadTimer > 0; }

  /** Inventory update from host. force = host decided the slot (spawn/buy/drop). */
  setInventory(inv, force) {
    const hadPrimary = this.inv.primary;
    this.inv = JSON.parse(JSON.stringify(inv));
    if (force) {
      this.slot = inv.slot;
      this.reloadTimer = 0; this.scoped = false; this.drawTimer = 0.3;
    } else if (!this.inv.primary || this.inv.primary !== hadPrimary) {
      if (!this.weaponIn(this.slot)) this._setSlot(this.inv.primary ? 1 : 2, true);
    }
    if (!this.weaponIn(this.slot)) this._setSlot(2, true);
    this._refreshModel();
  }

  switchTo(slot) {
    if (slot === this.slot || !this.weaponIn(slot)) return;
    this._setSlot(slot, true);
  }

  cycle(dir) {
    for (let i = 1; i <= 4; i++) {
      const s = ((this.slot - 1 + dir * i) % 4 + 4) % 4 + 1;
      if (this.weaponIn(s)) { this.switchTo(s); return; }
    }
  }

  _setSlot(slot, notify) {
    this.slot = slot;
    this.reloadTimer = 0; this.drawTimer = 0.3; this.scoped = false; this.recoilIndex = 0;
    if (notify) this.hooks.send({ t: 'switch', slot });
    this._refreshModel();
  }

  reload() {
    const w = this.stats, a = this.ammo();
    if (!w.mag || !a || this.reloadTimer > 0 || a.mag >= w.mag || a.reserve <= 0) return;
    this.reloadTimer = w.reload;
    this.scoped = false;
    this.hooks.send({ t: 'reload' });
    this.hooks.sound('reload');
  }

  /** Current spread cone (radians) — also drives the dynamic crosshair. */
  spread(player) {
    const w = this.stats;
    let s = w.scope ? (this.scoped ? w.spread : w.unscopedSpread) : (w.spread || 0);
    s += (w.moveSpread || 0) * Math.min(1, player.speed2d / MOVE.RUN_SPEED);
    if (!player.onGround) s += 0.08;
    if (player.crouch) s *= 0.75;
    if (this.aiming) s *= 0.7;
    return s + this.bloom;
  }

  /**
   * @param {number} dt
   * @param {import('./player.js').LocalPlayer} player
   * @param {{canFire:boolean, fire:boolean, alt:boolean}} ctx
   */
  update(dt, player, ctx) {
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.drawTimer = Math.max(0, this.drawTimer - dt);
    this.sinceShot += dt;
    this.bloom = Math.max(0, this.bloom - dt * 0.2);
    if (this.sinceShot > 0.35) this.recoilIndex = 0;

    // recoil recovery: view drifts back down after shooting
    if (this.recoilAcc > 0 && this.sinceShot > 0.12) {
      const r = Math.min(this.recoilAcc, dt * 0.35);
      player.pitch -= r; this.recoilAcc -= r;
    }

    // reload progress
    if (this.reloadTimer > 0) {
      this.reloadTimer -= dt;
      if (this.reloadTimer <= 0) {
        this.reloadTimer = 0;
        const w = this.stats, a = this.ammo();
        if (a && w.mag) { const take = Math.min(w.mag - a.mag, a.reserve); a.mag += take; a.reserve -= take; }
      }
    }

    // right mouse: sniper scope toggle / aim down sights for others
    const w = this.stats;
    if (ctx.alt && !this.rightHeld && w.scope && this.reloadTimer <= 0) this.scoped = !this.scoped;
    this.rightHeld = ctx.alt;
    this.aiming = !w.scope && ctx.alt && !!w.mag;
    if (this.reloadTimer > 0) this.scoped = false;

    // trigger
    if (!ctx.fire) this.triggerHeld = false;
    if (ctx.canFire && ctx.fire && this.cooldown <= 0 && this.drawTimer <= 0 && this.reloadTimer <= 0) {
      if (w.auto || !this.triggerHeld) { this.triggerHeld = true; this._fire(player); }
    }

    this.lastSpread = this.spread(player);
    this._animate(dt, player);
  }

  _fire(player) {
    const id = this.current, w = WEAPONS[id];
    if (id === 'grenade') {
      this.hooks.send({ t: 'nade', d: dirFromAngles(player.yaw, player.pitch + 0.1) });
      this.inv.grenades--;
      this.hooks.sound('throw');
      this.cooldown = 0.5;
      this._setSlot(this.inv.grenades > 0 ? 4 : (this.inv.primary ? 1 : 2), true);
      return;
    }
    const a = this.ammo();
    if (w.mag) {
      if (!a || a.mag <= 0) {
        this.hooks.sound('empty');
        this.cooldown = 0.25;
        this.reload();
        return;
      }
      a.mag--;
    }
    this.cooldown = w.fireInterval;
    const eye = player.eyePos();
    const dir = applySpread(dirFromAngles(player.yaw, player.pitch), this.spread(player));
    this.hooks.send({ t: 'shoot', w: id, d: dir.map(v => Math.round(v * 10000) / 10000) });
    this.hooks.onShot(id, [eye.x, eye.y, eye.z], dir);

    // recoil (rifle uses a fixed pattern, others a simple kick)
    let up = w.recoil || 0, side = (Math.random() - 0.5) * (w.recoil || 0) * 0.6;
    if (w.pattern) { const p = w.pattern[Math.min(this.recoilIndex, w.pattern.length - 1)]; up = p[0]; side = p[1]; }
    player.pitch = Math.min(1.5, player.pitch + up);
    player.yaw += side;
    this.recoilAcc += up;
    this.recoilIndex++;
    this.sinceShot = 0;
    this.bloom = Math.min(0.08, this.bloom + (w.bloom || 0));
    this.kick = 1;
  }

  // ---------------------------------------------------------------- view model
  _refreshModel() {
    const id = this.current;
    if (this.modelFor === id) return;
    this.modelFor = id;
    for (const c of [...this.viewModel.children]) { this.viewModel.remove(c); c.geometry.dispose(); c.material.dispose(); }
    const m = WEAPONS[id].model;
    const mat = col => new THREE.MeshLambertMaterial({ color: col, depthTest: false, depthWrite: false });
    const add = (w, h, l, x, y, z, col) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), mat(col));
      mesh.position.set(x, y, z);
      mesh.renderOrder = 999;
      this.viewModel.add(mesh);
    };
    if (id === 'knife') {
      add(0.035, 0.05, 0.1, 0, -0.02, 0.05, 0x222222);   // handle
      add(0.012, 0.04, m.len, 0, 0, -m.len / 2, m.color); // blade
    } else if (id === 'grenade') {
      add(0.09, 0.11, 0.09, 0, 0, 0, m.color);
      add(0.03, 0.03, 0.03, 0, 0.07, 0, 0x888888);
    } else {
      add(m.w, m.h * 0.6, m.len, 0, 0, -m.len / 2, m.color);                 // body
      add(m.w * 0.9, m.h * 0.8, 0.07, 0, -m.h * 0.55, -0.02, 0x1d1d1d);        // grip
      add(m.w * 0.5, m.w * 0.5, m.len * 0.35, 0, 0.01, -m.len - m.len * 0.15, 0x111111); // barrel
      if (id !== 'pistol') add(m.w * 0.8, m.h * 0.7, 0.06, 0, -m.h * 0.5, -m.len * 0.45, 0x1d1d1d); // magazine
      if (id === 'sniper') add(0.04, 0.04, 0.25, 0, m.h * 0.4, -m.len * 0.4, 0x0a0a0a); // scope
    }
  }

  _animate(dt, player) {
    this._refreshModel();
    this.kick *= Math.exp(-dt * 16);
    const moving = player.onGround ? Math.min(1, player.speed2d / MOVE.RUN_SPEED) : 0;
    this.bob += dt * (6 + 6 * moving);
    const bx = Math.sin(this.bob) * 0.012 * moving, by = Math.abs(Math.cos(this.bob)) * 0.012 * moving;
    let y = -0.13 + by - this.drawTimer * 0.3;
    if (this.reloadTimer > 0) {
      const w = this.stats;
      y -= Math.sin((1 - this.reloadTimer / w.reload) * Math.PI) * 0.1;
    }
    const aimX = this.aiming ? 0.0 : 0.13;
    this.viewModel.position.set(aimX + bx, this.aiming ? y + 0.05 : y, -0.3 + this.kick * 0.04);
    this.viewModel.rotation.set(this.kick * 0.12, 0, 0);
    this.viewModel.visible = !this.scoped;
  }
}
