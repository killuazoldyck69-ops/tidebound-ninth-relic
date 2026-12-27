// Tiny synthesized sound: no audio files, everything is WebAudio.
// Layered oscillators + filtered noise through one master gain, so mute and
// volume apply to every effect. Preferences persist (best-effort) locally.
let ctx = null;
let master = null;
let noiseBuffer = null;

const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode */ } },
};
let muted = store.get('tidebound-muted') === '1';
const savedVolume = store.get('tidebound-volume');
let volume = savedVolume == null ? 0.8 : Math.min(1, Math.max(0, Number(savedVolume) || 0));

function ensure() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : volume;
    // A gentle compressor keeps stacked hits from clipping harshly.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.ratio.value = 6;
    master.connect(comp).connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function applyGain() {
  if (master && ctx) master.gain.setTargetAtTime(muted ? 0 : volume, ctx.currentTime, 0.02);
}

// Slight random detune so repeated effects never sound mechanically identical.
const vary = (freq) => freq * (1 + (Math.random() - 0.5) * 0.03);

function tone(freq, dur, type = 'sine', gain = 0.08, delay = 0, slide = 0) {
  const ac = ensure(); if (!ac) return;
  const t = ac.currentTime + delay;
  const osc = ac.createOscillator();
  const g = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(vary(freq), t);
  if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t + dur);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(g).connect(master);
  osc.start(t); osc.stop(t + dur + 0.05);
}

function noise(dur, gain = 0.05, delay = 0, filterFreq = 1200, type = 'bandpass') {
  const ac = ensure(); if (!ac) return;
  if (!noiseBuffer) {
    noiseBuffer = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  const t = ac.currentTime + delay;
  const src = ac.createBufferSource(); src.buffer = noiseBuffer; src.loop = true;
  const filter = ac.createBiquadFilter(); filter.type = type; filter.frequency.value = filterFreq; filter.Q.value = 0.8;
  const g = ac.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(filter).connect(g).connect(master);
  src.start(t); src.stop(t + dur + 0.05);
}

const arp = (notes, step, type = 'triangle', gain = 0.08) =>
  notes.forEach((f, i) => tone(f, 0.45, type, gain, i * step));

export const sfx = {
  play() { noise(0.18, 0.035, 0, 900); tone(520, 0.16, 'triangle', 0.09); tone(780, 0.22, 'sine', 0.06, 0.05); tone(1040, 0.18, 'sine', 0.03, 0.1); },
  draw() { noise(0.12, 0.03, 0, 2400, 'highpass'); tone(880, 0.09, 'sine', 0.035, 0.02, 160); },
  attack() { noise(0.16, 0.07, 0, 700, 'lowpass'); tone(220, 0.22, 'sawtooth', 0.07, 0, -140); tone(110, 0.3, 'triangle', 0.1, 0.03); },
  hurt() { tone(160, 0.25, 'square', 0.05, 0, -60); noise(0.14, 0.04, 0, 500, 'lowpass'); },
  spell() { tone(660, 0.3, 'sine', 0.07, 0, 440); tone(990, 0.35, 'sine', 0.05, 0.08, 220); tone(1320, 0.3, 'triangle', 0.035, 0.16, 180); noise(0.3, 0.02, 0, 3200, 'highpass'); },
  heal() { arp([523, 659, 784, 1047], 0.1, 'sine', 0.055); },
  win() { arp([523, 659, 784, 1047, 1319], 0.14, 'triangle', 0.09); noise(0.7, 0.02, 0.2, 3600, 'highpass'); },
  lose() { arp([392, 330, 262, 196], 0.17, 'triangle', 0.08); tone(98, 0.9, 'sine', 0.06, 0.3, -30); },
  click() { tone(700, 0.06, 'sine', 0.035); },
  press() { tone(440, 0.05, 'triangle', 0.022, 0, -80); },
  select() { tone(620, 0.09, 'triangle', 0.05, 0, 240); tone(930, 0.1, 'sine', 0.03, 0.04); },
  deselect() { tone(760, 0.09, 'triangle', 0.04, 0, -260); },
  invalid() { tone(185, 0.14, 'square', 0.04); tone(147, 0.18, 'square', 0.04, 0.09); },
  turn() { tone(392, 0.14, 'sine', 0.05); tone(587, 0.18, 'sine', 0.045, 0.09); },
  shield() { tone(330, 0.16, 'triangle', 0.06, 0, 110); noise(0.1, 0.025, 0, 1800); },
  toggleMute() {
    muted = !muted;
    store.set('tidebound-muted', muted ? '1' : '0');
    ensure(); applyGain();
    if (!muted) sfx.click();
    return muted;
  },
  setVolume(value) {
    volume = Math.min(1, Math.max(0, Number(value) || 0));
    if (volume > 0) muted = false;
    store.set('tidebound-volume', String(volume));
    store.set('tidebound-muted', muted ? '1' : '0');
    ensure(); applyGain();
    return volume;
  },
  get muted() { return muted; },
  get volume() { return volume; },
};
