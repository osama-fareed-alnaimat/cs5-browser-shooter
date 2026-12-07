// =====================================================================
// player.js — keyboard/mouse input (pointer lock) and the local player's
// predicted movement (acceleration, gravity, jumping, crouching, AABB
// collision against the shared map boxes).
// =====================================================================
import { MOVE } from './config.js';
import { moveBody, bodyBlocked } from './map.js';

export const Input = {
  keys: new Set(),
  mouse: [false, false, false],
  locked: false,
  dx: 0, dy: 0, wheel: 0,
  sensitivity: 0.0022,
  enabled: true,      // false while typing in chat
  target: null,

  init(target) {
    this.target = target;
    window.addEventListener('keydown', e => { if (this.enabled) this.keys.add(e.code); });
    window.addEventListener('keyup', e => this.keys.delete(e.code));
    window.addEventListener('blur', () => { this.keys.clear(); this.mouse = [false, false, false]; });
    document.addEventListener('mousedown', e => { if (this.locked) this.mouse[e.button] = true; });
    document.addEventListener('mouseup', e => { this.mouse[e.button] = false; });
    document.addEventListener('mousemove', e => {
      if (!this.locked) return;
      // ignore huge spikes some browsers produce when locking
      if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return;
      this.dx += e.movementX; this.dy += e.movementY;
    });
    document.addEventListener('wheel', e => { if (this.locked) this.wheel += Math.sign(e.deltaY); }, { passive: true });
    document.addEventListener('contextmenu', e => { if (this.locked || e.target === target) e.preventDefault(); });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === target;
      if (!this.locked) this.mouse = [false, false, false];
    });
  },
  /**
   * Starts playing: fullscreen + keyboard lock + pointer lock.
   * Keyboard lock (Chrome/Edge, fullscreen only) lets the game receive
   * shortcuts like Ctrl+W, so crouch-walking no longer closes the tab.
   */
  lock() {
    if (!this.target) return;
    const el = document.documentElement;
    if (!document.fullscreenElement && el.requestFullscreen) {
      el.requestFullscreen({ navigationUI: 'hide' }).then(() => this._keyboardLock()).catch(() => {});
    } else this._keyboardLock();
    if (this.locked) return;
    try { const r = this.target.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch { /* ignored */ }
  },
  _keyboardLock() {
    try {
      const kb = navigator.keyboard;
      if (kb && kb.lock) {
        kb.lock(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyT', 'KeyN', 'KeyF', 'KeyC', 'KeyB', 'KeyG',
          'Tab', 'Space', 'ControlLeft', 'ControlRight', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5']).catch(() => {});
      }
    } catch { /* not supported */ }
  },
  /** Stops playing: releases the mouse, keyboard lock and fullscreen. */
  unlock() {
    if (document.pointerLockElement) document.exitPointerLock();
    try { navigator.keyboard && navigator.keyboard.unlock && navigator.keyboard.unlock(); } catch { /* ignored */ }
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  },
  down(code) { return this.enabled && this.keys.has(code); },
  clear() { this.keys.clear(); },
};

export class LocalPlayer {
  constructor() {
    this.pos = { x: 0, y: 0, z: 0 };
    this.vel = { x: 0, y: 0, z: 0 };
    this.yaw = 0; this.pitch = 0;
    this.crouch = false;
    this.height = MOVE.STAND_HEIGHT;
    this.eye = MOVE.EYE_STAND;
    this.onGround = false;
    this.speed2d = 0;
    this.stepDist = 0;
    this.sp = 0;            // spawn counter from host (stale-packet guard)
  }

  spawn(p, yaw, sp) {
    this.pos = { x: p[0], y: p[1], z: p[2] };
    this.vel = { x: 0, y: 0, z: 0 };
    this.yaw = yaw; this.pitch = 0;
    this.crouch = false; this.height = MOVE.STAND_HEIGHT; this.eye = MOVE.EYE_STAND;
    this.sp = sp;
  }

  /** Applies accumulated mouse movement to view angles. */
  look(sensScale = 1) {
    this.yaw -= Input.dx * Input.sensitivity * sensScale;
    this.pitch -= Input.dy * Input.sensitivity * sensScale;
    this.pitch = Math.max(-1.55, Math.min(1.55, this.pitch));
    Input.dx = 0; Input.dy = 0;
  }

  /**
   * Simulates one frame.
   * @param {number} dt seconds
   * @param {boolean} canMove whether movement keys are honoured (false in freeze time)
   * @param {number} speedMult weapon movement multiplier
   * @param {Function} onStep called on each footstep
   */
  update(dt, canMove, speedMult, onStep) {
    let f = 0, s = 0;
    if (canMove) {
      if (Input.down('KeyW') || Input.down('ArrowUp')) f += 1;
      if (Input.down('KeyS') || Input.down('ArrowDown')) f -= 1;
      if (Input.down('KeyD') || Input.down('ArrowRight')) s += 1;
      if (Input.down('KeyA') || Input.down('ArrowLeft')) s -= 1;
    }
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    // forward = (-sin, -cos), right = (cos, -sin)
    let wx = -sin * f + cos * s, wz = -cos * f - sin * s;
    const wl = Math.hypot(wx, wz);
    if (wl > 0) { wx /= wl; wz /= wl; }

    // crouch (Ctrl or C); stand up only if there is head room
    const wantCrouch = canMove && (Input.down('ControlLeft') || Input.down('ControlRight') || Input.down('KeyC'));
    if (wantCrouch) this.crouch = true;
    else if (this.crouch && !bodyBlocked(this.pos.x, this.pos.y, this.pos.z, MOVE.RADIUS, MOVE.STAND_HEIGHT)) this.crouch = false;
    this.height = this.crouch ? MOVE.CROUCH_HEIGHT : MOVE.STAND_HEIGHT;
    const eyeTarget = this.crouch ? MOVE.EYE_CROUCH : MOVE.EYE_STAND;
    this.eye += (eyeTarget - this.eye) * Math.min(1, dt * 14);

    const walking = canMove && (Input.down('ShiftLeft') || Input.down('ShiftRight'));
    const speed = (this.crouch ? MOVE.CROUCH_SPEED : walking ? MOVE.WALK_SPEED : MOVE.RUN_SPEED) * speedMult;

    // accelerate horizontal velocity toward the wished velocity
    if (this.onGround || wl > 0) {
      const accel = this.onGround ? MOVE.ACCEL : MOVE.AIR_ACCEL;
      let dvx = wx * speed - this.vel.x, dvz = wz * speed - this.vel.z;
      const dl = Math.hypot(dvx, dvz), maxd = accel * dt;
      if (dl > maxd) { dvx *= maxd / dl; dvz *= maxd / dl; }
      this.vel.x += dvx; this.vel.z += dvz;
    }

    if (canMove && Input.down('Space') && this.onGround) {
      this.vel.y = MOVE.JUMP_SPEED;
      this.onGround = false;
    }
    this.vel.y -= MOVE.GRAVITY * dt;
    this.onGround = moveBody(this.pos, this.vel, dt, MOVE.RADIUS, this.height, true);

    // safety: fell out of the world
    if (this.pos.y < -20) { this.pos.y = 2; this.vel.y = 0; }

    this.speed2d = Math.hypot(this.vel.x, this.vel.z);
    if (this.onGround && this.speed2d > 4.2) {
      this.stepDist += this.speed2d * dt;
      if (this.stepDist > 2.3) { this.stepDist = 0; onStep && onStep(); }
    }
  }

  eyePos() { return { x: this.pos.x, y: this.pos.y + this.eye, z: this.pos.z }; }
}
