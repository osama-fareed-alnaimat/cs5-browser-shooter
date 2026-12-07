// =====================================================================
// config.js — every tunable value of the game lives here.
// =====================================================================

/**
 * ICE servers used by WebRTC to find a path between players.
 * STUN works for most home networks. If some players can't connect
 * (strict corporate / mobile / symmetric NAT), add a TURN server here.
 * See README.md → "Adding a TURN server".
 */
export const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  // Static TURN entries also work here (fill in your own credentials):
  // { urls: 'turn:global.relay.metered.ca:80', username: 'YOUR_USER', credential: 'YOUR_PASS' },
  // { urls: 'turn:global.relay.metered.ca:443?transport=tcp', username: 'YOUR_USER', credential: 'YOUR_PASS' },
];

/**
 * EASIEST TURN SETUP: paste a TURN credentials link here and every player
 * automatically gets relay servers (fixes "Connection failed" on mobile data,
 * school/work Wi-Fi and strict routers). Example with Metered (free tier):
 *   'https://YOUR-APP.metered.live/api/v1/turn/credentials?apiKey=YOUR_API_KEY'
 * The link must return a JSON array of ICE servers. Leave '' to use STUN only.
 */
export const TURN_CREDENTIALS_URL = '';

export const CONFIG = {
  ROOM_PREFIX: 'cs5-',                         // PeerJS id of a host = prefix + room code
  CODE_LENGTH: 5,
  CODE_CHARS: 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', // no 0/O/1/I to avoid typos
  MAX_PLAYERS: 5,
  TICK_RATE: 30,          // host simulation + snapshot rate (Hz)
  SEND_RATE: 30,          // client input send rate (Hz)
  INTERP_DELAY: 100,      // ms remote players are rendered in the past
  MAX_LAG_COMP: 200,      // ms max rewind for hit detection
  PING_INTERVAL: 2000,    // ms
  CONNECT_TIMEOUT: 20000, // ms before "connection failed"
  HOST_TIMEOUT: 10000,    // ms without snapshots before client assumes host is gone
  // PeerJS options. Uses the free PeerJS cloud signaling server by default.
  // To use your own PeerServer add: host, port, path, secure.
  PEER: { debug: 1, config: { iceServers: ICE_SERVERS } },

  START_COUNTDOWN: 22,    // s between pressing Start (the 22 s start sound plays to the end) and the match beginning
  FREEZE_TIME: 5,         // s
  ROUND_TIME: 120,        // s
  ROUND_END_TIME: 5,      // s pause after a round
  MATCH_END_TIME: 10,     // s summary screen
  BUY_TIME: 15,           // s after freeze time ends you can still buy (in spawn)
  FFA_RESPAWN: 3,         // s
  FFA_KILL_LIMIT: 20,
  FFA_BUY_TIME: 10,       // s after each respawn
  DEFAULT_ROUNDS_TO_WIN: 7,
  MIN_READY_TO_START: 2,
};

export const ECONOMY = { START: 800, MAX: 16000, KILL: 300, ROUND_WIN: 3250, ROUND_LOSS: 1900 };

export const MOVE = {
  RUN_SPEED: 6.0,
  WALK_SPEED: 3.0,
  CROUCH_SPEED: 2.4,
  ACCEL: 55,            // ground acceleration (m/s²)
  AIR_ACCEL: 10,
  GRAVITY: 18,
  JUMP_SPEED: 6.5,      // ~1.17 m jump height
  STAND_HEIGHT: 1.8,
  CROUCH_HEIGHT: 1.25,
  EYE_STAND: 1.62,
  EYE_CROUCH: 1.08,
  RADIUS: 0.35,
  STEP_HEIGHT: 0.56,
  HEAD_SIZE: 0.32,
};

/** Every headshot deals exactly this much damage, whatever the gun (knife still kills). */
export const HEADSHOT_DAMAGE = 50;

/**
 * Weapon stats. Times are in seconds, spread in radians.
 * slot: 1 primary, 2 pistol, 3 knife, 4 grenade
 * Body shots to kill a 100 HP player: pistol 4, SMG 5, rifle 3, sniper 2.
 * Headshots: 2 of any gun. Knife: 1 hit.
 */
export const WEAPONS = {
  knife: {
    name: 'Knife', slot: 3, price: 0, damage: 999, oneHitKill: true, mag: 0, fireInterval: 0.45, auto: true, // any knife hit kills
    range: 2.2, spread: 0, moveSpread: 0, recoil: 0, bloom: 0,
    model: { len: 0.32, w: 0.03, h: 0.05, color: 0xb8c0c8 },
  },
  pistol: {
    name: 'Pistol', slot: 2, price: 0, damage: 25, mag: 12, reserve: 36, fireInterval: 0.15, auto: false,
    reload: 1.6, range: 200, spread: 0.008, moveSpread: 0.03, recoil: 0.014, bloom: 0.012,
    model: { len: 0.22, w: 0.05, h: 0.12, color: 0x2b2b2b },
  },
  smg: {
    name: 'SMG', slot: 1, price: 1200, damage: 20, mag: 30, reserve: 120, fireInterval: 0.075, auto: true,
    reload: 2.2, range: 200, spread: 0.022, moveSpread: 0.02, recoil: 0.006, bloom: 0.006,
    falloff: { start: 12, end: 40, min: 0.55 }, // damage falls off with distance
    model: { len: 0.4, w: 0.06, h: 0.13, color: 0x3a3f44 },
  },
  rifle: {
    name: 'Rifle', slot: 1, price: 2700, damage: 34, mag: 30, reserve: 90, fireInterval: 0.1, auto: true,
    reload: 2.5, range: 250, spread: 0.004, moveSpread: 0.07, recoil: 0.01, bloom: 0.004,
    // fixed recoil pattern: [pitch kick, yaw kick] per bullet
    pattern: [
      [0.006, 0], [0.010, 0.001], [0.013, 0.002], [0.015, 0.000], [0.016, -0.003], [0.015, -0.004],
      [0.013, -0.002], [0.010, 0.004], [0.008, 0.006], [0.006, 0.006], [0.004, 0.002], [0.003, -0.005],
      [0.003, -0.007], [0.003, -0.004], [0.003, 0.005], [0.003, 0.007], [0.002, 0.003], [0.002, -0.004],
    ],
    model: { len: 0.6, w: 0.06, h: 0.14, color: 0x6b4a2b },
  },
  sniper: {
    name: 'Sniper', slot: 1, price: 4750, damage: 50, mag: 10, reserve: 30, fireInterval: 1.3, auto: false,
    reload: 3.0, range: 400, spread: 0.0005, unscopedSpread: 0.09, moveSpread: 0.12, recoil: 0.05, bloom: 0,
    scope: true, moveMult: 0.85,
    model: { len: 0.8, w: 0.06, h: 0.12, color: 0x2f4a2f },
  },
  grenade: {
    name: 'Grenade', slot: 4, price: 300, damage: 100, radius: 6.5, fuse: 2.0, throwSpeed: 17, maxCarry: 2,
    model: { len: 0.1, w: 0.1, h: 0.1, color: 0x3d5a2a },
  },
};

export const ARMOR = { name: 'Kevlar', price: 650, amount: 100, reduction: 0.5 };

/** Medkit: bought in the buy menu, used with H. */
export const MEDKIT = { name: 'Medkit', price: 400, heal: 50, maxCarry: 2, maxHp: 100 };

/** Order of items in the buy menu (keys 1-6) */
export const BUY_ITEMS = ['smg', 'rifle', 'sniper', 'armor', 'grenade', 'medkit'];

export const TEAM_COLORS = { CT: 0x3d6fd6, T: 0xd69a3d };
export const TEAM_NAMES = { CT: 'Counter-Terrorists', T: 'Terrorists' };
