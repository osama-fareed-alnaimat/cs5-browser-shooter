// =====================================================================
// audio.js — sounds via the Web Audio API. Gunshots use recorded samples
// from sounds/ (chosen and pitched per weapon); everything else, and the
// gunshot fallback if a file can't load, is synthesized. Menu music is a
// looping recording (sounds/menu.m4a); sounds/start.m4a plays when you enter a room.
// =====================================================================
let ctx = null, master = null, noiseBuf = null;

/** Recorded sound files. */
/** The start sound is cut to this length (with a fade-out), matching the start countdown. */
const START_SOUND_SECONDS = 22;

/** Each sound can list several files: the first one the browser can decode is used
 *  (shot.ogg is the gunshot; shot.m4a is a backup for browsers without Ogg support). */
const SAMPLE_URLS = { shot: ['sounds/shot.ogg', 'sounds/shot.m4a'], start: ['sounds/start.m4a'] };
const samples = {};      // name → trimmed AudioBuffer
const sampleLoads = {};  // name → Promise<AudioBuffer|null>
let samplesLoading = false;
/**
 * Per-weapon gunshot: sample = which recording, rate = pitch/speed,
 * len = max seconds played, gain = loudness. Change `sample` to swap sounds.
 */
const SHOT_STYLE = {
  pistol: { sample: 'shot',  rate: 1.15, len: 0.45, gain: 0.9 },
  smg:    { sample: 'shot',  rate: 1.35, len: 0.25, gain: 0.75 },
  rifle:  { sample: 'shot',  rate: 1.0,  len: 0.4,  gain: 1.0 },
  sniper: { sample: 'shot',  rate: 0.75, len: 1.2,  gain: 1.2 },
};

/** Decodes a recording and trims the silence at its start. */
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

/** Plays a recorded shot with a fade-out so rapid fire doesn't pile up. */
function playShotSample(w, vol) {
  const st = SHOT_STYLE[w] || SHOT_STYLE.rifle;
  const shotBuf = samples[st.sample];
  const t = ctx.currentTime;
  const src = ctx.createBufferSource();
  src.buffer = shotBuf;
  src.playbackRate.value = st.rate * (0.96 + Math.random() * 0.08); // slight variation
  const g = ctx.createGain();
  const dur = Math.min(st.len, shotBuf.duration / st.rate);
  g.gain.setValueAtTime(st.gain * vol, t);
  g.gain.setValueAtTime(st.gain * vol, t + dur * 0.6);
  g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
  src.connect(g).connect(master);
  src.start(t);
  src.stop(t + dur + 0.02);
}

function ac() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.45;
    master.connect(ctx.destination);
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
    const st = SHOT_STYLE[w];
    if (st && samples[st.sample] && ac()) { playShotSample(w, vol); return; }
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
  pickup() { tone(600, 0.05, 'square', 0.1); tone(900, 0.06, 'square', 0.1, 0, 0.05); },
  countdown() { tone(660, 0.12, 'square', 0.12); },
  /** Your recording (sounds/start.m4a): played when you enter a room and before a match starts. */
  joinRoom() {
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
let musicMuted = (() => { try { return localStorage.getItem('cs5-music-muted') === '1'; } catch { return false; } })();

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
    try { localStorage.setItem('cs5-music-muted', musicMuted ? '1' : '0'); } catch { /* ignored */ }
    if (musicMuted) { if (musicEl) { clearInterval(fadeTimer); musicEl.pause(); } }
    else if (musicWanted) this.play();
    return musicMuted;
  },
};
