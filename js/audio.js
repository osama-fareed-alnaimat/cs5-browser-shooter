// =====================================================================
// audio.js — sounds via the Web Audio API.
//  * Gunshots are designed in code like professional game audio: layered
//    crack + blast + boom + mechanical click, through a compressor and a
//    reverb (see GUN_SOUNDS / playGunshot).
//  * Other effects are synthesized; menu music (sounds/menu.m4a) and the
//    room/start sound (sounds/start.m4a) are recordings.
// =====================================================================
let ctx = null, master = null, noiseBuf = null;

/** The start sound is cut to this length (with a fade-out), matching the start countdown. */
const START_SOUND_SECONDS = 22;

/** Recorded sound files (each can list fallbacks; the first one that decodes is used). */
const SAMPLE_URLS = { start: ['sounds/start.m4a'] };
const samples = {};      // name → AudioBuffer
const sampleLoads = {};  // name → Promise<AudioBuffer|null>
let samplesLoading = false;

// ---------------------------------------------------------------- gunshot design
/** Overall gunshot loudness (lower = quieter). */
const SHOT_VOLUME = 0.24;
/**
 * Layer recipe per weapon (times in seconds, frequencies in Hz, levels 0-1+):
 *  crack: short bright snap          → [level, duration, high-pass freq]
 *  blast: gritty noise burst sweeping down in pitch → [level, duration, start freq, end freq]
 *  boom:  low sine drop for weight   → [level, duration, start freq, end freq]
 *  mech:  metallic action click      → [level, delay after shot]
 *  verb:  how much reverb tail
 */
const GUN_SOUNDS = {
  pistol: { gain: 0.9,  crack: [0.55, 0.012, 3000], blast: [0.85, 0.12, 5000, 700], boom: [0.6, 0.16, 160, 55],  mech: [0.12, 0.05], verb: 0.25 },
  smg:    { gain: 0.75, crack: [0.45, 0.008, 3500], blast: [0.75, 0.07, 4500, 900], boom: [0.45, 0.09, 150, 60], mech: [0.1, 0.03],  verb: 0.18 },
  rifle:  { gain: 1.0,  crack: [0.7,  0.012, 2500], blast: [1.0,  0.16, 4000, 500], boom: [0.85, 0.2, 130, 45],  mech: [0.12, 0.06], verb: 0.28 },
  sniper: { gain: 1.2,  crack: [1.0,  0.02,  2000], blast: [1.1,  0.35, 3500, 300], boom: [1.1, 0.45, 110, 35],  mech: [0.3, 0.55],  verb: 0.45 },
};
const GUNS = new Set(Object.keys(GUN_SOUNDS));
let gunBus = null;       // { dry, reverb } inputs of the gunshot mixing chain
let gritCurve = null;    // soft-clip distortion curve for the blast layer

/** Decodes a recording and trims the silence at its start (tight, instant attack). */
async function loadSample(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const raw = await ctx.decodeAudioData(await res.arrayBuffer());
  // find the first sample louder than 15% of the peak
  const ch = raw.getChannelData(0);
  let peak = 0;
  for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]));
  let start = 0;
  while (start < ch.length && Math.abs(ch[start]) < peak * 0.15) start++;
  start = Math.max(0, start - Math.floor(raw.sampleRate * 0.005));
  const buf = ctx.createBuffer(raw.numberOfChannels, Math.max(1, raw.length - start), raw.sampleRate);
  for (let c = 0; c < raw.numberOfChannels; c++) buf.getChannelData(c).set(raw.getChannelData(c).subarray(start));
  buf.peak = peak || 1; // used to normalise quiet recordings
  return buf;
}

function loadShotSamples() {
  if (samplesLoading || !ctx) return;
  samplesLoading = true;
  for (const [name, urls] of Object.entries(SAMPLE_URLS)) {
    sampleLoads[name] = (async () => {
      for (const url of urls) {
        try {
          const b = await loadSample(url);
          samples[name] = b;
          return b;
        } catch (e) {
          console.warn('Could not load', url, e);
        }
      }
      console.warn(`No playable file for "${name}" - using a synthesized sound instead.`);
      return null;
    })();
  }
}

/**
 * Plays a whole recording once at full volume: the recording is normalised
 * so its loudest point hits `level` (0-1), and it bypasses the effects mixer.
 */
async function playFullSample(name, level = 0.95, maxSec = Infinity) {
  if (!ac()) return false;
  if (ctx.state !== 'running') { try { await ctx.resume(); } catch { /* ignored */ } }
  const buf = samples[name] || await sampleLoads[name];
  if (!buf) return false;
  stopFullSample(0.15); // never stack two copies
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const g = ctx.createGain();
  g.gain.value = Math.min(6, level / buf.peak);
  src.connect(g).connect(ctx.destination);
  // play at most maxSec seconds, fading out over the last second so it ends smoothly
  const dur = Math.min(buf.duration, maxSec);
  if (dur < buf.duration) {
    const t = ctx.currentTime, v = g.gain.value;
    g.gain.setValueAtTime(v, t + Math.max(0, dur - 1));
    g.gain.linearRampToValueAtTime(0, t + dur);
    src.start(t);
    src.stop(t + dur + 0.02);
  } else src.start();
  fullPlaying = { src, g };
  src.onended = () => { if (fullPlaying && fullPlaying.src === src) fullPlaying = null; };
  return true;
}

let fullPlaying = null;
/** Fades out the recording started by playFullSample (if still playing). */
function stopFullSample(fadeSec = 0.8) {
  if (!fullPlaying || !ctx) return;
  const { src, g } = fullPlaying;
  fullPlaying = null;
  const t = ctx.currentTime;
  g.gain.cancelScheduledValues(t);
  g.gain.setValueAtTime(g.gain.value, t);
  g.gain.linearRampToValueAtTime(0, t + fadeSec);
  try { src.stop(t + fadeSec + 0.02); } catch { /* already stopped */ }
}

/** Stereo reverb impulse: decaying noise with a short pre-delay (a medium-sized room). */
function makeImpulse(seconds, decay) {
  const rate = ctx.sampleRate, len = Math.floor(rate * seconds), pre = Math.floor(rate * 0.012);
  const ir = ctx.createBuffer(2, len, rate);
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c);
    for (let i = pre; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - (i - pre) / (len - pre), decay);
  }
  return ir;
}

/**
 * Gunshot mixing chain:
 *   dry  → compressor (punch, even loudness) → SHOT_VOLUME → speakers
 *   send → reverb (room echo, darkened)      → compressor
 */
function makeGunBus() {
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -12; comp.knee.value = 6; comp.ratio.value = 4;
  comp.attack.value = 0.001; comp.release.value = 0.15;
  const out = ctx.createGain(); out.gain.value = SHOT_VOLUME;
  comp.connect(out).connect(ctx.destination);
  const reverb = ctx.createConvolver();
  reverb.buffer = makeImpulse(1.6, 3.2);
  const dark = ctx.createBiquadFilter(); dark.type = 'lowpass'; dark.frequency.value = 4500;
  reverb.connect(dark).connect(comp);
  // soft-clip curve that gives the blast layer some grit
  const k = 6, n = 1024;
  gritCurve = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; gritCurve[i] = ((1 + k) * x) / (1 + k * Math.abs(x)); }
  return { dry: comp, reverb };
}

/** One filtered noise layer with a fast attack and exponential decay. */
function noiseLayer(out, t, level, dur, type, f1, f2 = f1, grit = false) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = type; f.Q.value = type === 'bandpass' ? 4 : 0.7;
  f.frequency.setValueAtTime(f1, t);
  if (f2 !== f1) f.frequency.exponentialRampToValueAtTime(f2, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(level, t + 0.0015);
  g.gain.exponentialRampToValueAtTime(0.0003, t + dur);
  let node = src.connect(f);
  if (grit) { const ws = ctx.createWaveShaper(); ws.curve = gritCurve; node = node.connect(ws); }
  node.connect(g).connect(out);
  src.start(t, Math.random() * 0.6);
  src.stop(t + dur + 0.02);
}

/**
 * Plays a designed gunshot for weapon w. vol is 1 for your own shots and
 * lower for other players' shots: distant shots are also muffled (low-pass)
 * and have relatively more echo, like real distance.
 */
function playGunshot(w, vol) {
  const S = GUN_SOUNDS[w] || GUN_SOUNDS.rifle;
  const t = ctx.currentTime + 0.005;
  const v = 0.94 + Math.random() * 0.12;            // small variation so shots never sound identical
  const far = Math.max(0, Math.min(1, 1 - vol));

  // per-shot voice: level → distance filter → dry + reverb send
  const voice = ctx.createGain();
  voice.gain.value = S.gain * vol * vol; // squared so distance really drops the level
  const distance = ctx.createBiquadFilter();
  distance.type = 'lowpass';
  distance.frequency.value = 1200 + 15000 * (1 - far) * (1 - far);
  voice.connect(distance);
  distance.connect(gunBus.dry);
  const send = ctx.createGain();
  send.gain.value = S.verb * (1 + far * 1.5);
  distance.connect(send).connect(gunBus.reverb);

  const [cL, cD, cF] = S.crack;
  noiseLayer(voice, t, cL, cD, 'highpass', cF * v);                          // 1. crack
  const [bL, bD, bHi, bLo] = S.blast;
  noiseLayer(voice, t, bL, bD * v, 'lowpass', bHi * v, bLo * v, true);       // 2. blast (with grit)

  const [oL, oD, oHi, oLo] = S.boom;                                         // 3. boom
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(oHi * v, t);
  osc.frequency.exponentialRampToValueAtTime(oLo, t + oD);
  const og = ctx.createGain();
  og.gain.setValueAtTime(0.0001, t);
  og.gain.linearRampToValueAtTime(oL, t + 0.004);
  og.gain.exponentialRampToValueAtTime(0.0003, t + oD);
  osc.connect(og).connect(voice);
  osc.start(t); osc.stop(t + oD + 0.02);

  const [mL, mDelay] = S.mech;                                               // 4. mechanical click
  if (mL > 0 && vol > 0.5) {
    noiseLayer(voice, t + mDelay, mL, 0.025, 'bandpass', 4200 * v);
    if (w === 'sniper') noiseLayer(voice, t + mDelay + 0.18, mL, 0.03, 'bandpass', 3000); // bolt back + forward
  }
}

function ac() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.45;
    master.connect(ctx.destination);
    gunBus = makeGunBus();
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    loadShotSamples();
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

/** Filtered noise burst with exponential decay. */
function noise(dur, freq, type, vol, delay = 0, q = 0.8) {
  const c = ac(); if (!c || vol <= 0.001) return;
  const t = c.currentTime + delay;
  const src = c.createBufferSource(); src.buffer = noiseBuf;
  const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
  const g = c.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t, Math.random() * 0.5);
  src.stop(t + dur + 0.02);
}

/** Oscillator tone with optional pitch slide. */
function tone(freq, dur, type, vol, slideTo = 0, delay = 0) {
  const c = ac(); if (!c || vol <= 0.001) return;
  const t = c.currentTime + delay;
  const o = c.createOscillator(); o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
  o.connect(g).connect(master);
  o.start(t); o.stop(t + dur + 0.02);
}

export const Sound = {
  unlock() { ac(); },

  /** Gunshot; vol lets remote shots be quieter with distance. */
  shot(w, vol = 1) {
    if (GUNS.has(w) && ac()) { playGunshot(w, vol); return; }
    switch (w) {
      case 'pistol':
        noise(0.13, 2600, 'lowpass', 0.7 * vol); tone(220, 0.07, 'square', 0.12 * vol, 70); break;
      case 'smg':
        noise(0.08, 3200, 'lowpass', 0.55 * vol); tone(160, 0.05, 'square', 0.1 * vol, 60); break;
      case 'rifle':
        noise(0.17, 1700, 'lowpass', 0.9 * vol); tone(130, 0.12, 'sawtooth', 0.18 * vol, 45); break;
      case 'sniper':
        noise(0.5, 1100, 'lowpass', 1.2 * vol); tone(90, 0.35, 'sawtooth', 0.3 * vol, 30);
        noise(0.08, 3000, 'bandpass', 0.3 * vol, 0.55); noise(0.06, 2400, 'bandpass', 0.3 * vol, 0.8); break; // bolt
      case 'knife':
        noise(0.09, 4500, 'highpass', 0.25 * vol); break;
      default:
        noise(0.1, 2000, 'lowpass', 0.6 * vol);
    }
  },
  reload() {
    noise(0.05, 2500, 'bandpass', 0.35, 0, 3);
    noise(0.05, 1800, 'bandpass', 0.35, 0.35, 3);
    tone(900, 0.04, 'square', 0.08, 0, 0.9);
  },
  empty() { tone(1500, 0.03, 'square', 0.1); },
  throwNade() { noise(0.15, 900, 'bandpass', 0.3); },
  footstep(vol = 0.5) { noise(0.07, 380 + Math.random() * 120, 'lowpass', 0.35 * vol); },
  hit(headshot) {
    tone(headshot ? 1500 : 1000, 0.07, 'sine', 0.22);
    if (headshot) tone(2200, 0.12, 'sine', 0.15, 0, 0.05);
  },
  hurt() { tone(220, 0.16, 'sawtooth', 0.15, 90); noise(0.1, 600, 'lowpass', 0.3); },
  kill() { tone(700, 0.08, 'triangle', 0.2); tone(1050, 0.12, 'triangle', 0.2, 0, 0.08); },
  buy() { tone(1200, 0.05, 'sine', 0.15); tone(1600, 0.07, 'sine', 0.15, 0, 0.06); },
  heal() { tone(520, 0.12, 'sine', 0.16); tone(780, 0.16, 'sine', 0.16, 0, 0.1); tone(1040, 0.22, 'sine', 0.14, 0, 0.2); },
  pickup() { tone(600, 0.05, 'square', 0.1); tone(900, 0.06, 'square', 0.1, 0, 0.05); },
  countdown() { tone(660, 0.12, 'square', 0.12); },
  /** Your recording (sounds/start.m4a): played when you enter a room and before a match starts. */
  joinRoom() {
    if (musicMuted) return; // pre-game sound is off
    playFullSample('start', 0.95, START_SOUND_SECONDS).then(ok => { if (!ok) this.roundStart(); });
  },
  /** Fades the start sound out (when the match begins or you leave). */
  stopJoinSound() { stopFullSample(0.8); },
  roundStart() { tone(523, 0.15, 'square', 0.13); tone(659, 0.15, 'square', 0.13, 0, 0.15); tone(784, 0.3, 'square', 0.13, 0, 0.3); },
  roundEnd(win) {
    const notes = win ? [523, 659, 784, 1047] : [392, 349, 311, 262];
    notes.forEach((n, i) => tone(n, 0.35, 'triangle', 0.16, 0, i * 0.14));
  },
  explosion(vol = 1) {
    noise(1.0, 500, 'lowpass', 1.4 * vol); tone(70, 0.7, 'sine', 0.7 * vol, 28);
  },
  chat() { tone(880, 0.05, 'sine', 0.08); },
};

// ---------------------------------------------------------------- menu music
const MUSIC_URL = 'sounds/menu.m4a';
const MUSIC_VOLUME = 0.45;
let musicEl = null, musicWanted = false, fadeTimer = 0;
// Pre-game sound (home music, room-join sound, countdown sound) is OFF by default;
// the home-page button turns it on and the choice is remembered.
let musicMuted = (() => { try { return localStorage.getItem('cs5-pregame-sound') !== 'on'; } catch { return true; } })();

function fadeTo(target, ms, done) {
  clearInterval(fadeTimer);
  const from = musicEl.volume, steps = Math.max(1, Math.round(ms / 50));
  let i = 0;
  fadeTimer = setInterval(() => {
    i++;
    musicEl.volume = Math.min(1, Math.max(0, from + (target - from) * (i / steps)));
    if (i >= steps) { clearInterval(fadeTimer); done && done(); }
  }, 50);
}

/** Looping background music for the home page. Browsers block autoplay until the
 *  first click/key press, so playback retries on the first user gesture. */
export const Music = {
  play() {
    musicWanted = true;
    if (musicMuted) return;
    if (!musicEl) {
      musicEl = new Audio(MUSIC_URL);
      musicEl.loop = true;
      musicEl.volume = 0;
      musicEl.addEventListener('error', () => console.warn('Could not load', MUSIC_URL));
    }
    if (!musicEl.paused) { fadeTo(MUSIC_VOLUME, 400); return; }
    const p = musicEl.play();
    if (p && p.then) {
      p.then(() => fadeTo(MUSIC_VOLUME, 800)).catch(() => {
        const retry = () => {
          window.removeEventListener('pointerdown', retry);
          window.removeEventListener('keydown', retry);
          if (musicWanted && !musicMuted) this.play();
        };
        window.addEventListener('pointerdown', retry);
        window.addEventListener('keydown', retry);
      });
    }
  },
  stop() {
    musicWanted = false;
    if (musicEl && !musicEl.paused) fadeTo(0, 200, () => { if (!musicWanted) musicEl.pause(); });
  },
  get muted() { return musicMuted; },
  toggleMute() {
    musicMuted = !musicMuted;
    try { localStorage.setItem('cs5-pregame-sound', musicMuted ? 'off' : 'on'); } catch { /* ignored */ }
    if (musicMuted) { if (musicEl) { clearInterval(fadeTimer); musicEl.pause(); } }
    else if (musicWanted) this.play();
    return musicMuted;
  },
};
