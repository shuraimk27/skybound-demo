/* Skybound: Eclipse — procedural audio.
   Everything is synthesised at runtime: no files, no CDN. A slow pad and a
   bell arpeggio that layers up as the ember wakes, plus crisp one-shot SFX. */

(function () {
  'use strict';

  const A = {
    ctx: null,
    master: null,
    musicBus: null,
    sfxBus: null,
    muted: false,
    started: false,
    noiseBuf: null,
    castNoise: null,
    castGain: null,
    hum: null,
    humGain: null,
    timer: null,
    step: 0,
    nextTime: 0,
    mood: { intensity: 0, near: 0, level: 0, playing: false, tide: 0 },
  };

  // D minor, A minor, C minor — one mood per level.
  const PROG = [
    [146.83, 174.61, 220.0, 293.66],
    [110.0, 130.81, 164.81, 220.0],
    [130.81, 146.83, 196.0, 233.08],
  ];
  const EIGHTH = 0.27; // ~74 bpm in eighth notes

  function now() { return A.ctx ? A.ctx.currentTime : 0; }

  function init() {
    if (A.started) {
      if (A.ctx && A.ctx.state === 'suspended') A.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      A.ctx = new AC();
    } catch (e) { return; }
    A.started = true;

    A.master = A.ctx.createGain();
    A.master.gain.value = A.muted ? 0 : 0.85;
    A.master.connect(A.ctx.destination);

    const comp = A.ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 24;
    comp.ratio.value = 6;
    comp.attack.value = 0.004;
    comp.release.value = 0.25;
    comp.connect(A.master);

    A.musicBus = A.ctx.createGain();
    A.musicBus.gain.value = 0.5;
    A.musicBus.connect(comp);

    A.sfxBus = A.ctx.createGain();
    A.sfxBus.gain.value = 0.9;
    A.sfxBus.connect(comp);

    // one shared noise buffer
    const len = Math.floor(A.ctx.sampleRate * 1.2);
    A.noiseBuf = A.ctx.createBuffer(1, len, A.ctx.sampleRate);
    const d = A.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    // casting loop: filtered noise + low hum, gain at zero until used
    const src = A.ctx.createBufferSource();
    src.buffer = A.noiseBuf;
    src.loop = true;
    const bp = A.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1400;
    bp.Q.value = 0.6;
    A.castGain = A.ctx.createGain();
    A.castGain.gain.value = 0;
    src.connect(bp).connect(A.castGain).connect(A.sfxBus);
    src.start();
    A.castNoise = src;

    const hum = A.ctx.createOscillator();
    hum.type = 'sine';
    hum.frequency.value = 96;
    A.humGain = A.ctx.createGain();
    A.humGain.gain.value = 0;
    hum.connect(A.humGain).connect(A.sfxBus);
    hum.start();
    A.hum = hum;

    A.nextTime = A.ctx.currentTime + 0.15;
    A.timer = setInterval(schedule, 80);
  }

  function tone(freq, dur, type, vol, to, delay, bus) {
    if (!A.ctx || A.muted) return;
    const t0 = A.ctx.currentTime + (delay || 0);
    const osc = A.ctx.createOscillator();
    const g = A.ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(24, to), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + Math.min(0.02, dur * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(bus || A.sfxBus);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }

  function noise(dur, vol, freq, q, delay, bus) {
    if (!A.ctx || A.muted) return;
    const t0 = A.ctx.currentTime + (delay || 0);
    const src = A.ctx.createBufferSource();
    src.buffer = A.noiseBuf;
    src.playbackRate.value = 1;
    const f = A.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = freq || 900;
    f.Q.value = q || 1;
    const g = A.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f).connect(g).connect(bus || A.sfxBus);
    src.start(t0, Math.random() * 0.5);
    src.stop(t0 + dur + 0.02);
  }

  // ---------------------------------------------------------------- music
  function schedule() {
    if (!A.ctx || A.muted) { return; }
    const t = A.ctx.currentTime;
    if (A.nextTime < t) A.nextTime = t + 0.05;
    while (A.nextTime < t + 0.3) {
      playStep(A.step, A.nextTime - t);
      A.step++;
      A.nextTime += EIGHTH;
    }
  }

  function playStep(step, delay) {
    const m = A.mood;
    if (!m.playing) return;
    const bar = Math.floor(step / 8);
    const inBar = step % 8;
    const chord = PROG[m.level % PROG.length];
    const root = chord[0] * (m.tide > 0.6 ? 0.5 : 1);
    const intensity = Math.max(0, Math.min(1, m.intensity));
    const near = Math.max(0, Math.min(1, m.near));

    // drone: a long soft fifth at the start of each bar
    if (inBar === 0) {
      tone(root / 2, EIGHTH * 6, 'sine', 0.05, null, delay, A.musicBus);
      tone(root * 1.5 / 2, EIGHTH * 6, 'triangle', 0.022, null, delay, A.musicBus);
      if (intensity > 0.35) tone(chord[2] / 2, EIGHTH * 5, 'sine', 0.02 * intensity, null, delay, A.musicBus);
    }

    // arpeggio: the ember's pulse
    if (intensity > 0.12) {
      const pat = [0, 2, 1, 3, 2, 1, 3, 2];
      const n = chord[pat[inBar]] * (inBar === 7 ? 2 : 1);
      tone(n, 0.22, 'triangle', 0.028 * intensity, null, delay, A.musicBus);
      if (intensity > 0.6 && inBar % 2 === 0) {
        tone(n * 2, 0.14, 'sine', 0.014 * intensity, null, delay + 0.01, A.musicBus);
      }
    }

    // beacon shimmer
    if (near > 0.2) {
      if (inBar === 2 || inBar === 6) {
        tone(chord[3] * 2, 0.9, 'sine', 0.02 * near, null, delay, A.musicBus);
        tone(chord[2] * 3, 1.2, 'sine', 0.01 * near, null, delay + 0.04, A.musicBus);
      }
    }

    // a slow heartbeat as the dark closes in
    if (m.tide > 0.3 && (inBar === 0 || inBar === 4)) {
      tone(56, 0.28, 'sine', 0.09 * m.tide, 40, delay, A.musicBus);
      noise(0.08, 0.02 * m.tide, 180, 0.8, delay, A.musicBus);
    }
  }

  // ---------------------------------------------------------------- SFX
  const SFX = {
    jump: () => { tone(380, 0.14, 'triangle', 0.12, 720); noise(0.06, 0.02, 2200, 1); },
    land: () => { noise(0.09, 0.07, 420, 0.9); tone(120, 0.09, 'sine', 0.06, 70); },
    shard: () => {
      tone(1318, 0.08, 'sine', 0.1);
      tone(1975, 0.16, 'sine', 0.07, null, 0.045);
      tone(2637, 0.22, 'sine', 0.04, null, 0.09);
    },
    beacon: () => {
      tone(196, 0.5, 'triangle', 0.1, 392);
      tone(294, 0.6, 'sine', 0.07, null, 0.03);
      noise(0.35, 0.035, 1200, 0.6);
      tone(587, 0.9, 'sine', 0.045, null, 0.08);
    },
    burn: () => { noise(0.16, 0.055, 700, 1.4); tone(220, 0.12, 'sawtooth', 0.03, 90); },
    stun: () => { tone(1400, 0.2, 'square', 0.05, 500); noise(0.1, 0.03, 3000, 2); },
    hurt: () => { tone(300, 0.32, 'sawtooth', 0.12, 70); noise(0.2, 0.09, 500, 0.8); },
    die: () => { tone(240, 0.9, 'sawtooth', 0.11, 40); noise(0.5, 0.06, 300, 0.6); },
    cast: () => { tone(660, 0.08, 'sine', 0.03, 990); },
    gate: () => { tone(110, 0.7, 'sine', 0.09, 330); noise(0.3, 0.04, 900, 1.2); },
    check: () => { tone(523, 0.3, 'sine', 0.07); tone(784, 0.4, 'sine', 0.05, null, 0.06); },
    clear: () => {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, 0.5, 'triangle', 0.075, null, i * 0.13));
      noise(0.4, 0.03, 2000, 0.7, 0.4);
    },
    click: () => { tone(1000, 0.05, 'square', 0.035); },
    hover: () => { tone(760, 0.04, 'sine', 0.02); },
    splash: () => { noise(0.25, 0.05, 800, 0.7); },
    tide: () => { tone(48, 1.4, 'sine', 0.08, 32); noise(0.8, 0.04, 220, 0.6); },
  };

  function play(name) {
    if (!A.ctx) return;
    const fn = SFX[name];
    if (fn) fn();
  }

  function setMuted(v) {
    A.muted = !!v;
    if (A.master && A.ctx) {
      A.master.gain.cancelScheduledValues(A.ctx.currentTime);
      A.master.gain.setTargetAtTime(A.muted ? 0 : 0.85, A.ctx.currentTime, 0.05);
    }
  }

  function setMood(m) {
    if (m.intensity !== undefined) A.mood.intensity = m.intensity;
    if (m.near !== undefined) A.mood.near = m.near;
    if (m.level !== undefined) A.mood.level = m.level;
    if (m.playing !== undefined) {
      if (m.playing && !A.mood.playing) { A.step = 0; A.nextTime = now() + 0.06; }
      A.mood.playing = m.playing;
    }
    if (m.tide !== undefined) A.mood.tide = m.tide;
  }

  function cast(on) {
    if (!A.ctx) return;
    const t = A.ctx.currentTime;
    A.castGain.gain.cancelScheduledValues(t);
    A.castGain.gain.setTargetAtTime(on ? 0.05 : 0, t, on ? 0.05 : 0.09);
    A.humGain.gain.cancelScheduledValues(t);
    A.humGain.gain.setTargetAtTime(on ? 0.035 : 0, t, on ? 0.04 : 0.1);
    if (A.hum) A.hum.frequency.setTargetAtTime(on ? 130 : 96, t, 0.2);
  }

  window.SkyAudio = { init, play, setMuted, setMood, cast, state: A };
})();
