/* Skybound: Eclipse — a light-in-darkness platformer.
   Single page, canvas 2D, no libraries, no assets: every pixel and every sound
   is generated at runtime.

   Layout of this file:
     1. constants, helpers, save data
     2. input (keyboard + touch)
     3. level loading and entities
     4. player, light and physics
     5. enemies, hazards, the rising dark
     6. rendering: backdrop, terrain, actors, light, post
     7. HUD, screens, menus
     8. the fixed-step loop
*/

(() => {
  'use strict';

  // =====================================================================
  // 1. constants, helpers, save
  // =====================================================================

  const TILE = 32;
  const VW = 960;
  const VH = 540;

  const GRAV = 1161;
  const MAXFALL = 780;
  const RUN = 230;
  const JUMP = 441;
  const COYOTE = 0.10;
  const BUFFER = 0.12;
  const GLIDE_FALL = 96;

  const PW = 22;
  const PH = 28;

  const EMBER_MAX = 100;
  const DRAIN = 13.5;
  const REGEN = 7.5;
  const REGEN_DELAY = 0.5;

  const BEAM_LEN = 312;
  const BEAM_HALF = 0.30;
  const BEAM_COS = Math.cos(BEAM_HALF);

  const LEVELS = window.SKYBOUND_LEVELS || [];
  const SAVE_KEY = 'skybound.eclipse.v1';

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const sign = (v) => (v < 0 ? -1 : v > 0 ? 1 : 0);
  const TAU = Math.PI * 2;

  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function aabb(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  const reducedQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const systemReduced = !!(reducedQuery && reducedQuery.matches);

  const Save = {
    unlocked: 0,
    best: [0, 0, 0],
    shards: [0, 0, 0],
    deaths: [0, 0, 0],
    muted: false,
    motion: 'auto', // auto | full | calm
    seen: {},
    load() {
      try {
        const raw = localStorage.getItem(SAVE_KEY);
        if (raw) {
          const d = JSON.parse(raw);
          if (d && typeof d === 'object') {
            this.unlocked = clamp(Number(d.unlocked) || 0, 0, 2);
            this.best = [0, 1, 2].map((i) => Number(d.best && d.best[i]) || 0);
            this.shards = [0, 1, 2].map((i) => Number(d.shards && d.shards[i]) || 0);
            this.deaths = [0, 1, 2].map((i) => Number(d.deaths && d.deaths[i]) || 0);
            this.muted = !!d.muted;
            if (d.motion === 'full' || d.motion === 'calm') this.motion = d.motion;
            this.seen = d.seen && typeof d.seen === 'object' ? d.seen : {};
          }
        }
      } catch (e) { /* private mode: play without saving */ }
    },
    save() {
      try {
        localStorage.setItem(SAVE_KEY, JSON.stringify({
          unlocked: this.unlocked,
          best: this.best,
          shards: this.shards,
          deaths: this.deaths,
          muted: this.muted,
          motion: this.motion,
          seen: this.seen,
        }));
      } catch (e) { /* ignore */ }
    },
    calm() {
      if (this.motion === 'calm') return true;
      if (this.motion === 'full') return false;
      return systemReduced;
    },
  };
  Save.load();

  // =====================================================================
  // 2. canvas, sizing, input
  // =====================================================================

  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d', { alpha: false });
  const stage = document.getElementById('stage');

  let RS = Math.min(1.5, Math.max(1, window.devicePixelRatio || 1));
  let lowFrames = 0;
  let highFrames = 0;

  const veil = document.createElement('canvas');
  const vctx = veil.getContext('2d');

  function applySize() {
    canvas.width = Math.round(VW * RS);
    canvas.height = Math.round(VH * RS);
    veil.width = canvas.width;
    veil.height = canvas.height;
    ctx.imageSmoothingEnabled = true;
    vctx.imageSmoothingEnabled = true;
  }
  applySize();

  window.addEventListener('resize', () => {
    // CSS handles the fit; nothing to recompute in the backing store.
  });

  const isTouch = (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || ('ontouchstart' in window);

  const input = {
    left: false,
    right: false,
    jumpHeld: false,
    jumpQueued: false,
    lightHeld: false,
    stick: { id: null, active: false, ox: 0, oy: 0, dx: 0, x: 0, y: 0 },
    jumpIds: new Set(),
    lightIds: new Set(),
    pointerX: 0,
    pointerY: 0,
    pointerIn: false,
    anyKey: false,
  };

  function toVirtual(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    return {
      x: ((clientX - r.left) / r.width) * VW,
      y: ((clientY - r.top) / r.height) * VH,
    };
  }

  const uiButtons = [];
  let uiFocus = 0;

  function hitButton(x, y) {
    for (let i = uiButtons.length - 1; i >= 0; i--) {
      const b = uiButtons[i];
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return i;
    }
    return -1;
  }

  function pointerDown(ev) {
    ev.preventDefault();
    canvas.focus({ preventScroll: true });
    SkyAudio.init();
    if (SkyAudio.ctx && SkyAudio.ctx.state === 'suspended') SkyAudio.ctx.resume();
    input.anyKey = true;

    const p = toVirtual(ev.clientX, ev.clientY);
    input.pointerX = p.x;
    input.pointerY = p.y;

    if (state !== 'playing' && state !== 'intro') {
      const idx = hitButton(p.x, p.y);
      if (idx >= 0) {
        uiFocus = idx;
        activate(uiButtons[idx].id);
      }
      return;
    }

    // pause button, top right
    if (p.x > VW - 78 && p.y < 84) {
      pauseGame();
      return;
    }

    if (isTouch) {
      // light button
      const lb = LIGHT_BTN;
      if (Math.hypot(p.x - lb.x, p.y - lb.y) < lb.r + 18) {
        input.lightIds.add(ev.pointerId);
        input.lightHeld = true;
        return;
      }
      const jb = JUMP_BTN;
      if (Math.hypot(p.x - jb.x, p.y - jb.y) < jb.r + 18) {
        input.jumpIds.add(ev.pointerId);
        input.jumpHeld = true;
        input.jumpQueued = true;
        return;
      }
    }

    if (p.x < VW * 0.5) {
      if (input.stick.id === null) {
        input.stick.id = ev.pointerId;
        input.stick.active = true;
        input.stick.ox = p.x;
        input.stick.oy = p.y;
        input.stick.x = p.x;
        input.stick.y = p.y;
        input.stick.dx = 0;
      }
      return;
    }

    // right half on a mouse: cast light with click; on touch: jump
    if (isTouch) {
      input.jumpIds.add(ev.pointerId);
      input.jumpHeld = true;
      input.jumpQueued = true;
    } else {
      input.lightIds.add(ev.pointerId);
      input.lightHeld = true;
    }
  }

  function pointerMove(ev) {
    const p = toVirtual(ev.clientX, ev.clientY);
    input.pointerX = p.x;
    input.pointerY = p.y;
    if (ev.pointerId !== input.stick.id) return;
    const dx = p.x - input.stick.ox;
    const dy = p.y - input.stick.oy;
    const len = Math.hypot(dx, dy) || 1;
    const radius = 74;
    const clamped = Math.min(len, radius);
    input.stick.x = input.stick.ox + (dx / len) * clamped;
    input.stick.y = input.stick.oy + (dy / len) * clamped;
    input.stick.dx = clamp(dx / (radius * 0.72), -1, 1);
  }

  function pointerUp(ev) {
    if (ev.pointerId === input.stick.id) {
      input.stick.id = null;
      input.stick.active = false;
      input.stick.dx = 0;
    }
    if (input.jumpIds.has(ev.pointerId)) {
      input.jumpIds.delete(ev.pointerId);
      if (input.jumpIds.size === 0) input.jumpHeld = false;
    }
    if (input.lightIds.has(ev.pointerId)) {
      input.lightIds.delete(ev.pointerId);
      if (input.lightIds.size === 0) input.lightHeld = false;
    }
  }

  canvas.addEventListener('pointerdown', pointerDown, { passive: false });
  canvas.addEventListener('pointermove', pointerMove, { passive: false });
  canvas.addEventListener('pointerup', pointerUp);
  canvas.addEventListener('pointercancel', pointerUp);
  canvas.addEventListener('pointerleave', (ev) => {
    input.pointerIn = false;
    pointerUp(ev);
  });
  canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());

  const JUMP_BTN = { x: VW - 92, y: VH - 86, r: 52 };
  const LIGHT_BTN = { x: VW - 186, y: VH - 122, r: 44 };

  const keyMap = { ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right' };

  window.addEventListener('keydown', (ev) => {
    SkyAudio.init();
    input.anyKey = true;
    if (ev.code === 'Tab') return; // let focus move normally

    if (keyMap[ev.code]) {
      input[keyMap[ev.code]] = true;
      ev.preventDefault();
      return;
    }
    if (ev.code === 'Space' || ev.code === 'ArrowUp' || ev.code === 'KeyW') {
      if (state === 'playing' || state === 'intro') {
        if (!ev.repeat) {
          input.jumpHeld = true;
          input.jumpQueued = true;
        }
        ev.preventDefault();
      } else if (ev.code === 'Space') {
        if (!ev.repeat) uiConfirm();
        ev.preventDefault();
      }
      return;
    }
    if (ev.code === 'ShiftLeft' || ev.code === 'ShiftRight' || ev.code === 'KeyL' || ev.code === 'KeyJ') {
      input.lightHeld = true;
      ev.preventDefault();
      return;
    }
    if (ev.code === 'Escape') {
      backOut();
      ev.preventDefault();
      return;
    }
    if (ev.code === 'KeyR') {
      if (state === 'playing' || state === 'paused' || state === 'results') restartLevel();
      return;
    }
    if (ev.code === 'KeyM') {
      toggleMute();
      return;
    }
    if (ev.code === 'Enter' || ev.code === 'NumpadEnter') {
      if (state !== 'playing') uiConfirm();
      return;
    }
    if (ev.code === 'ArrowDown' || ev.code === 'KeyS') {
      if (state !== 'playing' && state !== 'intro') uiMove(1);
      return;
    }
    if (ev.code === 'ArrowUp' && state !== 'playing' && state !== 'intro') {
      uiMove(-1);
    }
  });

  window.addEventListener('keyup', (ev) => {
    if (keyMap[ev.code]) input[keyMap[ev.code]] = false;
    if (ev.code === 'Space' || ev.code === 'ArrowUp' || ev.code === 'KeyW') input.jumpHeld = false;
    if (ev.code === 'ShiftLeft' || ev.code === 'ShiftRight' || ev.code === 'KeyL' || ev.code === 'KeyJ') input.lightHeld = false;
  });

  window.addEventListener('blur', () => {
    input.left = input.right = false;
    input.jumpHeld = false;
    input.lightHeld = false;
    input.stick.active = false;
    input.stick.id = null;
    input.stick.dx = 0;
    if (state === 'playing') pauseGame();
  });

  // =====================================================================
  // 3. palettes, backdrop, level data
  // =====================================================================

  const THEMES = {
    ruins: {
      sky: [[0, '#04050c'], [0.30, '#0d1226'], [0.52, '#2d1b38'], [0.66, '#7a3a42'], [0.80, '#c06a45'], [1, '#c06a45']],
      haze: 'rgba(255,138,92,0.10)',
      orb: '#ff9a5c',
      orbGlow: 'rgba(255,120,80,0.35)',
      far: '#232c44', mid: '#1a2236', near: '#101726', fore: '#05070d',
      stone: '#3b352f', stoneDark: '#241f22', stoneEdge: '#6d5f4f', stoneWarm: '#4c4238',
      moss: '#2f5546', mossLit: '#5fa87c', crack: 'rgba(0,0,0,0.32)',
      ledge: '#5a412f', ledgeEdge: '#a07a52', ledgeDark: '#33241a',
      rim: 'rgba(140,175,225,0.20)',
      water: null,
      dust: '#ffcf9a',
    },
    cavern: {
      sky: [[0, '#02070b'], [0.38, '#05171f'], [0.62, '#0a3038'], [0.78, '#10514f'], [1, '#10514f']],
      haze: 'rgba(80,220,200,0.07)',
      orb: '#59d6c8',
      orbGlow: 'rgba(60,200,190,0.22)',
      far: '#0f2b33', mid: '#0a2028', near: '#06151b', fore: '#020609',
      stone: '#28403f', stoneDark: '#152528', stoneEdge: '#4c7a74', stoneWarm: '#34514c',
      moss: '#1f5a5c', mossLit: '#63e2cf', crack: 'rgba(0,0,0,0.34)',
      ledge: '#2e4644', ledgeEdge: '#5c8a82', ledgeDark: '#16262a',
      rim: 'rgba(120,230,220,0.20)',
      water: 'rgba(40,190,190,0.20)',
      dust: '#a8f4ec',
    },
    eclipse: {
      sky: [[0, '#040205'], [0.34, '#150710'], [0.56, '#3a0a1c'], [0.70, '#70142c'], [1, '#70142c']],
      haze: 'rgba(255,84,112,0.09)',
      orb: '#000000',
      orbGlow: 'rgba(255,84,112,0.30)',
      far: '#2a1228', mid: '#1d0d1c', near: '#110812', fore: '#040206',
      stone: '#34222f', stoneDark: '#1c1219', stoneEdge: '#663448', stoneWarm: '#41293a',
      moss: '#5a2440', mossLit: '#ff5470', crack: 'rgba(0,0,0,0.36)',
      ledge: '#3a2433', ledgeEdge: '#6e3a52', ledgeDark: '#1e1119',
      rim: 'rgba(255,120,150,0.18)',
      water: null,
      dust: '#ff9aa8',
    },
  };

  // ---- procedural parallax layer buffers ------------------------------

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w));
    c.height = Math.max(1, Math.ceil(h));
    return c;
  }

  function drawTiled(g, cw, ch, fn) {
    // draw a seam-safe tile by repeating the painter at -cw and +cw
    g.save();
    fn(g, 0);
    fn(g, -cw);
    fn(g, cw);
    g.restore();
  }

  function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  function layerCanvas(paint) {
    const c = makeCanvas(VW, VH);
    const g = c.getContext('2d');
    g.save();
    paint(g, 0);
    paint(g, -VW);
    paint(g, VW);
    g.restore();
    return c;
  }

  function buildBackdrop(themeId) {
    const T = THEMES[themeId];
    const W = VW;
    const H = VH;
    const rnd = mulberry32(themeId === 'ruins' ? 11 : themeId === 'cavern' ? 29 : 47);
    const rimCol = themeId === 'ruins' ? 'rgba(255,170,120,0.30)' : themeId === 'cavern' ? 'rgba(120,240,225,0.22)' : 'rgba(255,110,130,0.28)';

    // 0 — dust and stars
    const stars = makeCanvas(W, H);
    const sg = stars.getContext('2d');
    for (let i = 0; i < 110; i++) {
      const x = rnd() * W;
      const y = rnd() * H * 0.7;
      const r = rnd() * 1.3 + 0.3;
      sg.globalAlpha = 0.10 + rnd() * 0.55;
      sg.fillStyle = T.dust;
      sg.beginPath();
      sg.arc(x, y, r, 0, TAU);
      sg.fill();
    }
    sg.globalAlpha = 1;

    // 1 — the far distance
    const far = layerCanvas((g, ox) => {
      const grad = g.createLinearGradient(0, H * 0.30, 0, H * 0.86);
      grad.addColorStop(0, hexA(T.far, 0.15));
      grad.addColorStop(0.55, hexA(T.far, 0.75));
      grad.addColorStop(1, hexA(T.far, 1));
      g.fillStyle = grad;
      if (themeId === 'cavern') {
        g.beginPath();
        g.moveTo(ox, H);
        for (let x = 0; x <= W; x += 24) {
          const y = H * 0.70 + Math.sin(x * 0.008 + 0.7) * 46 + Math.sin(x * 0.021) * 16;
          g.lineTo(ox + x, y);
        }
        g.lineTo(ox + W, H);
        g.closePath();
        g.fill();
        // far glow pools
        for (let i = 0; i < 4; i++) {
          const x = ox + 120 + i * 240;
          g.save();
          g.globalCompositeOperation = 'lighter';
          g.globalAlpha = 0.10;
          g.fillStyle = '#4fd6c8';
          g.beginPath();
          g.ellipse(x, H * 0.72, 90, 22, 0, 0, TAU);
          g.fill();
          g.restore();
        }
      } else if (themeId === 'eclipse') {
        g.beginPath();
        g.moveTo(ox, H);
        for (let x = 0; x <= W; x += 18) {
          const peak = H * 0.66 - Math.abs(Math.sin(x * 0.017 + 1.4)) * 70 - Math.sin(x * 0.041) * 14;
          g.lineTo(ox + x, peak);
        }
        g.lineTo(ox + W, H);
        g.closePath();
        g.fill();
      } else {
        // a distant ridge, twice: far haze then a nearer line
        g.beginPath();
        g.moveTo(ox, H);
        for (let x = 0; x <= W; x += 36) {
          const y = H * 0.705 - Math.sin(x * 0.0062 + 1.3) * 44 - Math.sin(x * 0.017 + 0.4) * 18;
          g.lineTo(ox + x, y);
        }
        g.lineTo(ox + W, H);
        g.closePath();
        g.fill();
        g.globalAlpha = 0.55;
        g.beginPath();
        g.moveTo(ox, H);
        for (let x = 0; x <= W; x += 30) {
          const y = H * 0.76 - Math.sin(x * 0.009 + 3.1) * 26 - Math.sin(x * 0.026 + 1.2) * 12;
          g.lineTo(ox + x, y);
        }
        g.lineTo(ox + W, H);
        g.closePath();
        g.fill();
        g.globalAlpha = 1;
      }
    });

    // 2 — the middle distance: arcades, stalactites, broken towers
    const mid = layerCanvas((g, ox) => {
      const grad = g.createLinearGradient(0, H * 0.32, 0, H * 0.95);
      grad.addColorStop(0, hexA(T.mid, 0.22));
      grad.addColorStop(0.5, hexA(T.mid, 0.85));
      grad.addColorStop(1, hexA(T.mid, 1));
      g.fillStyle = grad;

      if (themeId === 'ruins') {
        const baseY = H * 0.90;
        for (let i = 0; i < 6; i++) {
          const x = ox + 30 + i * 168 + rnd() * 34;
          const w = 24 + rnd() * 20;
          const h = 66 + rnd() * 96;
          // column
          g.fillRect(x, baseY - h, w, h + 40);
          g.fillRect(x - 4, baseY - h, w + 8, 7);
          // a slanted, broken top
          g.beginPath();
          g.moveTo(x - 4, baseY - h + 6);
          g.lineTo(x + w * 0.35, baseY - h - 6 - rnd() * 6);
          g.lineTo(x + w + 4, baseY - h + 4);
          g.lineTo(x + w + 4, baseY - h + 12);
          g.lineTo(x - 4, baseY - h + 12);
          g.closePath();
          g.fill();
          // rim light
          g.strokeStyle = rimCol;
          g.lineWidth = 1;
          g.beginPath();
          g.moveTo(x + w + 1, baseY - h + 4);
          g.lineTo(x + w + 1, baseY);
          g.stroke();
        }
        // an arcade connecting two columns
        const ax = ox + 300;
        g.beginPath();
        g.moveTo(ax, baseY - 96);
        g.lineTo(ax, baseY - 130);
        g.arc(ax + 62, baseY - 130, 62, Math.PI, 0);
        g.lineTo(ax + 124, baseY - 96);
        g.lineTo(ax + 124, baseY - 70);
        g.arc(ax + 62, baseY - 130, 86, 0, Math.PI, true);
        g.closePath();
        g.fill();
        g.strokeStyle = rimCol;
        g.lineWidth = 1;
        g.stroke();
      } else if (themeId === 'cavern') {
        for (let i = 0; i < 10; i++) {
          const x = ox + i * 104 + rnd() * 40;
          const len = 60 + rnd() * 210;
          const w = 18 + rnd() * 26;
          g.beginPath();
          g.moveTo(x, -10);
          g.lineTo(x + w, -10);
          g.lineTo(x + w * 0.5 + (rnd() - 0.5) * 10, len);
          g.closePath();
          g.fill();
        }
        for (let i = 0; i < 5; i++) {
          const x = ox + 60 + i * 200 + rnd() * 50;
          const h = 80 + rnd() * 120;
          g.beginPath();
          g.moveTo(x, H);
          g.lineTo(x + 44 + rnd() * 20, H);
          g.lineTo(x + 18 + rnd() * 8, H - h);
          g.closePath();
          g.fill();
        }
        // glowworms
        for (let i = 0; i < 14; i++) {
          const x = ox + rnd() * W;
          const y = H * 0.45 + rnd() * H * 0.35;
          g.save();
          g.globalCompositeOperation = 'lighter';
          g.globalAlpha = 0.35 + rnd() * 0.3;
          g.fillStyle = '#6fe8d8';
          g.beginPath();
          g.arc(x, y, 1 + rnd() * 1.4, 0, TAU);
          g.fill();
          g.restore();
        }
      } else {
        const baseY = H * 0.92;
        for (let i = 0; i < 7; i++) {
          const x = ox + 22 + i * 148 + rnd() * 40;
          const w = 20 + rnd() * 26;
          const h = 70 + rnd() * 150;
          const lean = (rnd() - 0.5) * 18;
          g.beginPath();
          g.moveTo(x, baseY);
          g.lineTo(x + w, baseY);
          g.lineTo(x + w + lean, baseY - h);
          g.lineTo(x + lean * 0.4, baseY - h - 18 - rnd() * 26);
          g.closePath();
          g.fill();
          g.strokeStyle = rimCol;
          g.lineWidth = 1;
          g.stroke();
        }
      }
    });

    // 3 — the near silhouettes
    const near = layerCanvas((g, ox) => {
      const grad = g.createLinearGradient(0, H * 0.45, 0, H);
      grad.addColorStop(0, hexA(T.near, 0.5));
      grad.addColorStop(1, hexA(T.near, 1));
      g.fillStyle = grad;
      if (themeId === 'ruins') {
        for (let i = 0; i < 3; i++) {
          const x = ox + 60 + i * 330 + rnd() * 60;
          const h = 60 + rnd() * 50;
          g.fillRect(x, H - h, 26 + rnd() * 12, h);
          g.fillRect(x - 6, H - h, 34 + rnd() * 18, 8);
          g.strokeStyle = rimCol;
          g.lineWidth = 1.2;
          g.beginPath();
          g.moveTo(x + 27, H - h + 10);
          g.lineTo(x + 27, H);
          g.stroke();
        }
        for (let i = 0; i < 4; i++) {
          const x = ox + rnd() * W;
          g.beginPath();
          g.ellipse(x, H + 2, 40 + rnd() * 50, 16 + rnd() * 10, 0, Math.PI, TAU);
          g.fill();
        }
      } else if (themeId === 'cavern') {
        for (let i = 0; i < 6; i++) {
          const x = ox + i * 170 + rnd() * 40;
          const w = 70 + rnd() * 90;
          g.beginPath();
          g.ellipse(x + w / 2, H + 4, w / 2, 24 + rnd() * 20, 0, Math.PI, TAU);
          g.fill();
        }
      } else {
        for (let i = 0; i < 6; i++) {
          const x = ox + 20 + i * 170 + rnd() * 50;
          const w = 22 + rnd() * 26;
          const h = 40 + rnd() * 70;
          g.beginPath();
          g.moveTo(x, H + 4);
          g.lineTo(x + w, H + 4);
          g.lineTo(x + w * 0.55, H - h);
          g.closePath();
          g.fill();
          g.strokeStyle = rimCol;
          g.lineWidth = 1;
          g.stroke();
        }
      }
    });

    // 4 — foreground fringe: the frame you look through
    const fore = makeCanvas(W, H);
    const fgr = fore.getContext('2d');
    drawTiled(fgr, W, H, (g, ox) => {
      g.fillStyle = T.fore;
      g.beginPath();
      g.moveTo(ox, VH);
      for (let x = 0; x <= W; x += 16) {
        const y = VH - 20 - Math.sin(x * 0.018 + 2) * 10 - Math.sin(x * 0.061) * 6;
        g.lineTo(ox + x, y);
      }
      g.lineTo(ox + W, VH);
      g.closePath();
      g.fill();
      for (let i = 0; i < 4; i++) {
        const x = ox + 70 + i * 250 + rnd() * 60;
        const h = 22 + rnd() * 40;
        g.beginPath();
        g.moveTo(x - 16, -2);
        g.quadraticCurveTo(x, h * 0.7, x + 12, -2);
        g.closePath();
        g.fill();
      }
      for (let i = 0; i < 2; i++) {
        const x = ox + 180 + i * 430 + rnd() * 40;
        g.beginPath();
        g.ellipse(x, VH + 6, 50 + rnd() * 26, 26 + rnd() * 10, 0, Math.PI, TAU);
        g.fill();
      }
    });

    return { stars, far, mid, near, fore, theme: T };
  }

  let backdrop = null;

  // ---- terrain prerender in horizontal chunks -------------------------

  const CHUNK_W = 1024;
  let terrainChunks = [];
  let terrainTheme = null;

  function buildTerrain(L) {
    const T = THEMES[L.def.theme];
    terrainTheme = L.def.theme;
    terrainChunks = [];
    const levelH = L.h * TILE;
    const chunks = Math.ceil((L.w * TILE) / CHUNK_W);
    for (let ci = 0; ci < chunks; ci++) {
      const wx = ci * CHUNK_W;
      const cw = Math.min(CHUNK_W, L.w * TILE - wx);
      const cv = makeCanvas(cw, levelH);
      const g = cv.getContext('2d');
      const rnd = mulberry32(101 + ci * 17 + (L.index || 0) * 7);
      const c0 = Math.floor(wx / TILE);
      const c1 = Math.min(L.w - 1, Math.floor((wx + cw - 1) / TILE));

      const body = g.createLinearGradient(0, 0, 0, levelH);
      body.addColorStop(0, T.stoneWarm);
      body.addColorStop(0.55, T.stone);
      body.addColorStop(1, T.stoneDark);

      for (let r = 0; r < L.h; r++) {
        for (let c = c0; c <= c1; c++) {
          const ch = L.rows[r][c];
          if (ch !== '#' && ch !== '=') continue;
          const x = c * TILE - wx;
          const y = r * TILE;
          const above = r > 0 ? L.rows[r - 1][c] : '.';
          const openAbove = above !== '#' && above !== '=' && above !== '~';
          const leftOpen = c > 0 ? (L.rows[r][c - 1] !== '#' && L.rows[r][c - 1] !== '=') : true;
          const rightOpen = c < L.w - 1 ? (L.rows[r][c + 1] !== '#' && L.rows[r][c + 1] !== '=') : true;
          const belowOpen = r < L.h - 1 ? (L.rows[r + 1][c] !== '#' && L.rows[r + 1][c] !== '=') : true;

          if (ch === '=') {
            g.fillStyle = T.ledgeDark;
            g.fillRect(x, y + 5, TILE, 9);
            g.fillStyle = T.ledge;
            g.fillRect(x, y + 5, TILE, 6);
            g.fillStyle = T.ledgeEdge;
            g.fillRect(x, y + 5, TILE, 2);
            // planks
            g.fillStyle = 'rgba(0,0,0,0.30)';
            g.fillRect(x + 10, y + 5, 1.5, 8);
            g.fillRect(x + 22, y + 5, 1.5, 8);
            // rope knots at the ends
            if (leftOpen) {
              g.fillStyle = 'rgba(190,160,110,0.35)';
              g.fillRect(x + 1, y + 5, 3, 8);
            }
            if (rightOpen) {
              g.fillStyle = 'rgba(190,160,110,0.35)';
              g.fillRect(x + TILE - 4, y + 5, 3, 8);
            }
            if (rnd() > 0.6) {
              g.fillStyle = 'rgba(0,0,0,0.18)';
              g.fillRect(x + 4 + rnd() * 20, y + 12, 4 + rnd() * 6, 2);
            }
            continue;
          }

          // body: a stone block with a little grain
          g.fillStyle = body;
          g.fillRect(x, y, TILE, TILE);

          // brick courses, offset every other row
          g.fillStyle = 'rgba(0,0,0,0.16)';
          g.fillRect(x, y + 15, TILE, 1.4);
          const off = (r % 2) * 12 + 6;
          g.fillRect(x + off, y, 1.2, 15);
          g.fillRect(x + ((off + 16) % 26), y + 16, 1.2, 16);
          // subtle top bevel inside the block
          g.fillStyle = 'rgba(255,255,255,0.045)';
          g.fillRect(x + 1, y + 1, TILE - 2, 1);

          // rubble and pitting
          if (rnd() > 0.55) {
            g.fillStyle = 'rgba(0,0,0,0.22)';
            g.fillRect(x + 3 + rnd() * 24, y + 4 + rnd() * 22, 1.6 + rnd() * 2, 1.4);
          }
          if (rnd() > 0.78) {
            g.fillStyle = 'rgba(255,255,255,0.05)';
            g.fillRect(x + 4 + rnd() * 22, y + 6 + rnd() * 18, 2 + rnd() * 3, 1.4);
          }
          if (rnd() > 0.86) {
            g.strokeStyle = T.crack;
            g.lineWidth = 1;
            g.beginPath();
            const cx0 = x + 6 + rnd() * 18;
            const cy0 = y + 6 + rnd() * 12;
            g.moveTo(cx0, cy0);
            g.lineTo(cx0 + 2 + rnd() * 4, cy0 + 4 + rnd() * 6);
            g.lineTo(cx0 + rnd() * 3, cy0 + 9 + rnd() * 5);
            g.stroke();
          }

          // the surface: lit crust, grass and moss
          if (openAbove) {
            g.fillStyle = T.stoneEdge;
            g.fillRect(x, y, TILE, 4);
            g.fillStyle = 'rgba(255,255,255,0.06)';
            g.fillRect(x, y, TILE, 1.5);
            g.fillStyle = 'rgba(0,0,0,0.22)';
            g.fillRect(x, y + 4, TILE, 1.5);
            // moss tufts
            const tufts = rnd() > 0.3 ? 1 + Math.floor(rnd() * 2) : 0;
            for (let k = 0; k < tufts; k++) {
              const mx = x + 3 + rnd() * 26;
              g.fillStyle = T.moss;
              g.fillRect(mx, y - 1 - rnd() * 2, 2 + rnd() * 5, 3 + rnd() * 3);
              if (rnd() > 0.55) {
                g.fillStyle = T.mossLit;
                g.globalAlpha = 0.5;
                g.fillRect(mx + 1, y - 1, 1.6, 2.4);
                g.globalAlpha = 1;
              }
            }
            // a pebble or two on the surface
            if (rnd() > 0.7) {
              g.fillStyle = 'rgba(0,0,0,0.30)';
              g.beginPath();
              g.ellipse(x + 6 + rnd() * 20, y + 2, 2.6 + rnd() * 2, 1.6, 0, 0, TAU);
              g.fill();
            }
          }

          if (leftOpen) {
            g.fillStyle = 'rgba(0,0,0,0.30)';
            g.fillRect(x, y + 2, 2.4, TILE - 4);
            g.fillStyle = 'rgba(255,255,255,0.035)';
            g.fillRect(x + 2.4, y + 4, 1.2, TILE - 10);
          }
          if (rightOpen) {
            g.fillStyle = 'rgba(0,0,0,0.34)';
            g.fillRect(x + TILE - 2.4, y, 2.4, TILE);
          }
          if (belowOpen) {
            g.fillStyle = 'rgba(0,0,0,0.28)';
            g.fillRect(x, y + TILE - 4, TILE, 4);
            // hanging vines in the ruins, cave drips in the cavern
            if (themeId_is(L.def.theme, 'ruins') && rnd() > 0.72) {
              g.strokeStyle = 'rgba(40,60,48,0.55)';
              g.lineWidth = 1.2;
              g.beginPath();
              g.moveTo(x + 6 + rnd() * 20, y + TILE - 2);
              g.quadraticCurveTo(x + 8 + rnd() * 12, y + TILE + 6, x + 6 + rnd() * 14, y + TILE + 4 + rnd() * 10);
              g.stroke();
            }
            if (themeId_is(L.def.theme, 'cavern') && rnd() > 0.7) {
              g.fillStyle = T.mossLit;
              g.globalAlpha = 0.25;
              g.beginPath();
              g.arc(x + 6 + rnd() * 20, y + TILE + 3, 1.6, 0, TAU);
              g.fill();
              g.globalAlpha = 1;
            }
          }
        }
      }
      terrainChunks.push({ canvas: cv, wx, w: cw });
    }
  }

  function themeId_is(a, b) { return a === b; }

  // ---- level parsing ---------------------------------------------------

  function parseLevel(index) {
    const def = LEVELS[index];
    const rows = def.rows;
    const h = rows.length;
    const w = rows[0].length;
    const L = {
      def, index, rows, w, h,
      shards: [], beacons: [], enemies: [], hazards: [], checkpoints: [], gates: [], goals: [],
      spawn: { x: 3 * TILE, y: 12 * TILE },
      goal: null,
      totalShards: 0,
      waterRows: [],
    };
    for (let r = 0; r < h; r++) {
      for (let c = 0; c < w; c++) {
        const ch = rows[r][c];
        const cx = c * TILE + TILE / 2;
        const cy = r * TILE + TILE / 2;
        if (ch === 'S') {
          L.spawn = { x: cx, y: (r + 1) * TILE };
        } else if (ch === 'C') {
          L.shards.push({ x: cx, y: cy, taken: false, phase: (c * 1.7 + r * 2.3) % TAU, pop: 0 });
          L.totalShards++;
        } else if (ch === 'B') {
          L.beacons.push({ x: cx, y: (r + 1) * TILE, lit: false, pulse: (c * 0.7) % TAU, flare: 0 });
        } else if (ch === 'K') {
          L.checkpoints.push({ x: cx, y: (r + 1) * TILE, active: false, flare: 0 });
        } else if (ch === 'G') {
          L.goal = { x: cx, y: (r + 1) * TILE };
        } else if (ch === 'g') {
          L.enemies.push({
            kind: 'gloam', x: cx - 13, y: (r + 1) * TILE - 26, w: 26, h: 26,
            vx: 0, vy: 0, dir: 1, hp: 60, originX: cx, anim: (c * 0.9) % TAU,
            stun: 0, dead: false, dissolve: 0, hitT: 0,
          });
        } else if (ch === 'h') {
          L.enemies.push({
            kind: 'hunter', x: cx - 11, y: (r + 1) * TILE - 34, w: 22, h: 34,
            vx: 0, vy: 0, dir: 1, hp: 1, originX: cx, anim: (c * 1.3) % TAU,
            stun: 0, dead: false, alert: 0, hitT: 0, memory: 0, lunge: 0,
          });
        } else if (ch === '^') {
          L.hazards.push({ x: c * TILE + 3, y: (r + 1) * TILE - 15, w: TILE - 6, h: 15 });
        }
      }
    }
    // depth below the surface, for the silhouette pass
    L.depth = new Uint8Array(w * h);
    for (let c = 0; c < w; c++) {
      let d = 255;
      for (let r = 0; r < h; r++) {
        const ch = rows[r][c];
        if (ch === '#' || ch === '=') { d = 0; }
        else if (d < 255) { d = Math.min(6, d + 1); }
        L.depth[r * w + c] = d > 5 ? 6 : d;
      }
    }

    // shade gates: merge vertical runs into single boxes
    for (let c = 0; c < w; c++) {
      let run = -1;
      for (let r = 0; r <= h; r++) {
        const isGate = r < h && rows[r][c] === 'D';
        if (isGate && run < 0) run = r;
        if (!isGate && run >= 0) {
          L.gates.push({
            x: c * TILE, y: run * TILE, w: TILE, h: (r - run) * TILE,
            open: false, glow: 0, cx: c * TILE + TILE / 2, cy: (run + (r - run) / 2) * TILE,
          });
          run = -1;
        }
      }
    }
    return L;
  }

  // =====================================================================
  // 4. player, light, physics
  // =====================================================================

  let level = null;
  let levelIndex = 0;
  let state = 'title';
  let stateT = 0;
  let time = 0;
  let levelTime = 0;
  let lives = 3;
  let deaths = 0;
  let shardsTaken = 0;
  let camera = { x: 0, y: 0, shake: 0 };
  let particles = [];
  let embers = [];
  let toasts = [];
  let player = null;

  let ctxT = 0; // global animation clock

  const playerBase = {
    x: 0, y: 0, vx: 0, vy: 0, w: PW, h: PH,
    grounded: false, coyote: 0, buffer: 0, facing: 1,
    squash: 1, stretch: 1, casting: false, ember: EMBER_MAX,
    regenDelay: 0, inWater: false, wasInWater: false, swimT: 0,
    invuln: 0, hurtT: 0, dead: false, deadT: 0, stepT: 0,
    trailT: 0, lastGroundY: 0, coyoteTrail: [],
    respawnX: 0, respawnY: 0, gliding: false, castT: 0,
    airTime: 0, jumpCut: false, castPulse: 0,
  };

  function resetPlayer() {
    player = Object.assign({}, playerBase);
    player.x = level.spawn.x - PW / 2;
    player.y = level.spawn.y - PH;
    player.respawnX = player.x;
    player.respawnY = player.y;
    player.ember = EMBER_MAX;
    player.invuln = 1.0;
    player.squash = 1;
    player.coyoteTrail = [];
  }

  function at(c, r) {
    if (!level || c < 0 || c >= level.w || r < 0 || r >= level.h) return '.';
    return level.rows[r][c];
  }

  function solidAt(c, r) {
    const ch = at(c, r);
    return ch === '#' || ch === '=';
  }

  function waterAt(c, r) {
    return at(c, r) === '~';
  }

  function pointInWater(x, y) {
    return waterAt(Math.floor(x / TILE), Math.floor(y / TILE));
  }

  function moveX(dx) {
    const p = player;
    p.x += dx;
    const top = Math.floor(p.y / TILE);
    const bottom = Math.floor((p.y + p.h - 1) / TILE);
    if (dx > 0) {
      const col = Math.floor((p.x + p.w - 1) / TILE);
      for (let r = top; r <= bottom; r++) {
        if (solidAt(col, r)) {
          p.x = col * TILE - p.w;
          p.vx = 0;
          return;
        }
      }
    } else if (dx < 0) {
      const col = Math.floor(p.x / TILE);
      for (let r = top; r <= bottom; r++) {
        if (solidAt(col, r)) {
          p.x = (col + 1) * TILE;
          p.vx = 0;
          return;
        }
      }
    }
  }

  function moveY(dy) {
    const p = player;
    p.y += dy;
    const left = Math.floor(p.x / TILE);
    const right = Math.floor((p.x + p.w - 1) / TILE);
    if (dy > 0) {
      const row = Math.floor((p.y + p.h - 1) / TILE);
      for (let c = left; c <= right; c++) {
        if (solidAt(c, row)) {
          p.y = row * TILE - p.h;
          p.vy = 0;
          p.grounded = true;
          return;
        }
      }
    } else if (dy < 0) {
      const row = Math.floor(p.y / TILE);
      for (let c = left; c <= right; c++) {
        if (solidAt(c, row)) {
          p.y = (row + 1) * TILE;
          p.vy = 0;
          return;
        }
      }
    }
  }

  function standing() {
    const p = player;
    const c0 = Math.floor(p.x / TILE);
    const c1 = Math.floor((p.x + p.w - 1) / TILE);
    const row = Math.floor((p.y + p.h + 1) / TILE);
    for (let c = c0; c <= c1; c++) if (solidAt(c, row)) return true;
    return false;
  }

  const _box = { x: 0, y: 0, w: 0, h: 0 };
  function playerBox() {
    _box.x = player.x + 2;
    _box.y = player.y + 2;
    _box.w = player.w - 4;
    _box.h = player.h - 4;
    return _box;
  }

  function beamBlocked(x0, y0, x1, y1) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dist = Math.hypot(dx, dy);
    const steps = Math.ceil(dist / 14);
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      if (solidAt(Math.floor((x0 + dx * t) / TILE), Math.floor((y0 + dy * t) / TILE))) return true;
    }
    return false;
  }

  // 0..1 — how strongly the light reaches a point
  function beamAt(x, y) {
    const p = player;
    if (!p || !p.casting) return 0;
    const px = p.x + p.w / 2;
    const py = p.y + p.h * 0.42;
    const dx = x - px;
    const dy = y - py;
    const d = Math.hypot(dx, dy) || 1;
    if (d > BEAM_LEN) return 0;
    if ((dx / d) * p.facing < BEAM_COS) return 0;
    if (beamBlocked(px, py, x, y)) return 0;
    return clamp(1 - (d / BEAM_LEN) * 0.55, 0, 1);
  }

  function beaconLightAt(x, y) {
    let best = 0;
    for (let i = 0; i < level.beacons.length; i++) {
      const b = level.beacons[i];
      if (!b.lit) continue;
      const d = Math.hypot(x - b.x, y - (b.y - 34));
      best = Math.max(best, clamp(1 - d / 250, 0, 1));
    }
    const g = level.goal;
    if (g) {
      const d = Math.hypot(x - g.x, y - (g.y - 60));
      best = Math.max(best, clamp(1 - d / 220, 0, 1) * 0.7);
    }
    for (let i = 0; i < level.checkpoints.length; i++) {
      const k = level.checkpoints[i];
      if (!k.active) continue;
      const d = Math.hypot(x - k.x, y - (k.y - 24));
      best = Math.max(best, clamp(1 - d / 130, 0, 1) * 0.8);
    }
    return best;
  }

  function lightAt(x, y) {
    const p = player;
    const pd = Math.hypot(x - (p.x + p.w / 2), y - (p.y + p.h / 2));
    let L = clamp(1 - pd / 175, 0, 1) * 0.85;
    L = Math.max(L, beaconLightAt(x, y));
    L = Math.max(L, beamAt(x, y));
    return L;
  }

  function playerIsLit() {
    if (!player) return false;
    return player.casting || beaconLightAt(player.x + player.w / 2, player.y + player.h / 2) > 0.25;
  }

  // =====================================================================
  // 5. game flow, player update, enemies, the dark
  // =====================================================================

  let tideY = 0;
  let tideOn = false;
  let tideT = 0;
  let tideWarn = 0;
  let runTime = 0;
  let introT = 0;
  let slowT = 0;
  let hitFlash = 0;
  let results = null;
  let titleT = 0;
  let titleCam = 0;

  const PARTICLE_MAX = 380;
  const parts = [];
  for (let i = 0; i < PARTICLE_MAX; i++) {
    parts.push({ life: 0, max: 1, x: 0, y: 0, vx: 0, vy: 0, size: 2, color: '#fff', grav: 0, drag: 0, add: false, spin: 0, rot: 0 });
  }
  let partCursor = 0;

  function emit(x, y, count, color, speed, life, size, opts) {
    const o = opts || {};
    for (let i = 0; i < count; i++) {
      const p = parts[partCursor];
      partCursor = (partCursor + 1) % PARTICLE_MAX;
      const a = o.dir !== undefined ? o.dir + (Math.random() - 0.5) * (o.spread || 1.2) : Math.random() * TAU;
      const s = speed * (0.35 + Math.random() * 0.9);
      p.life = life * (0.7 + Math.random() * 0.6);
      p.max = p.life;
      p.x = x + (Math.random() - 0.5) * (o.jitter || 0);
      p.y = y + (Math.random() - 0.5) * (o.jitter || 0);
      p.vx = Math.cos(a) * s;
      p.vy = Math.sin(a) * s;
      p.size = size * (0.6 + Math.random() * 0.8);
      p.color = color;
      p.grav = o.grav !== undefined ? o.grav : 420;
      p.drag = o.drag !== undefined ? o.drag : 0.6;
      p.add = !!o.add;
      p.rot = Math.random() * TAU;
      p.spin = (Math.random() - 0.5) * 6;
    }
  }

  function shake(amount) {
    if (Save.calm()) return;
    camera.shake = Math.min(18, camera.shake + amount);
  }

  function toast(text, life) {
    for (let i = 0; i < toasts.length; i++) {
      if (toasts[i].text === text) { toasts[i].t = 0; return; }
    }
    toasts.push({ text, t: 0, life: life || 3.2 });
    if (toasts.length > 3) toasts.shift();
  }

  function announce(text) { toast(text, 4.0); }

  function startLevel(index, isRun) {
    levelIndex = index;
    level = parseLevel(index);
    buildTerrain(level);
    backdrop = buildBackdrop(level.def.theme);
    resetPlayer();
    lives = 3;
    deaths = 0;
    shardsTaken = 0;
    levelTime = 0;
    if (!isRun) runTime = 0;
    particlesReset();
    toasts.length = 0;
    tideY = (level.h + 2) * TILE;
    tideOn = false;
    tideT = 0;
    tideWarn = 0;
    slowT = 0;
    hitFlash = 0;
    camera.shake = 0;
    state = 'intro';
    stateT = 0;
    introT = 2.6;
    camera.x = clamp(player.x - VW * 0.42, 0, Math.max(0, level.w * TILE - VW));
    camera.y = clamp(player.y - VH * 0.6, 0, Math.max(0, level.h * TILE - VH));
    makeAmbient();
    SkyAudio.setMood({ playing: true, level: index, intensity: 0, near: 0, tide: 0 });
    SkyAudio.cast(false);
    showTutorial(index);
  }

  function particlesReset() {
    for (let i = 0; i < parts.length; i++) parts[i].life = 0;
  }

  function showTutorial(index) {
    if (index === 0 && !Save.seen.cast) {
      toast('Hold SHIFT or L to cast your light', 4.5);
      Save.seen.cast = 1;
      Save.save();
    } else if (index === 1 && !Save.seen.glide) {
      toast('Hold light while falling to glide', 4.5);
      Save.seen.glide = 1;
      Save.save();
    } else if (index === 2 && !Save.seen.tide) {
      toast('The dark is rising. Climb.', 4.5);
      Save.seen.tide = 1;
      Save.save();
    }
  }

  // ---- ambient motes ---------------------------------------------------

  function makeAmbient() {
    embers.length = 0;
    const rnd = mulberry32(900 + levelIndex * 13);
    const areaW = Math.max(VW, level.w * TILE);
    for (let i = 0; i < 54; i++) {
      embers.push({
        x: rnd() * areaW,
        y: rnd() * (level.h * TILE),
        vx: (rnd() - 0.5) * 14,
        vy: -6 - rnd() * 16,
        size: 0.8 + rnd() * 1.8,
        phase: rnd() * TAU,
        warm: rnd() > 0.55,
        depth: 0.4 + rnd() * 0.8,
      });
    }
  }

  // ---- player ----------------------------------------------------------

  function updatePlayer(dt) {
    const p = player;

    p.invuln = Math.max(0, p.invuln - dt);
    p.hurtT = Math.max(0, p.hurtT - dt);
    p.regenDelay = Math.max(0, p.regenDelay - dt);
    p.castT += dt;

    const wasWater = p.inWater;
    p.inWater = pointInWater(p.x + p.w / 2, p.y + p.h * 0.55);
    if (!p.inWater && wasWater && input.jumpHeld) {
      p.vy = -340;
      p.jumpCut = true;
      SkyAudio.play('splash');
      emit(p.x + p.w / 2, p.y + p.h, 14, '#bff7f2', 150, 0.55, 2.6, { grav: 260, jitter: 10 });
    }
    if (p.inWater && !wasWater) {
      SkyAudio.play('splash');
      emit(p.x + p.w / 2, p.y + p.h * 0.5, 12, '#7fe6e0', 150, 0.5, 3, { grav: 260, jitter: 10 });
      p.vy *= 0.4;
    }

    const wantCast = input.lightHeld && p.ember > 0.4;
    p.casting = wantCast;
    if (p.casting) {
      p.ember = Math.max(0, p.ember - DRAIN * dt);
      p.regenDelay = REGEN_DELAY;
      if (p.ember <= 0) p.casting = false;
    } else {
      const near = beaconLightAt(p.x + p.w / 2, p.y + p.h / 2);
      if (p.regenDelay <= 0) p.ember = Math.min(EMBER_MAX, p.ember + (REGEN + near * 26) * dt);
    }
    if (p.casting && p.castT > 0.4) {
      p.castT = 0;
      SkyAudio.play('cast');
      emit(p.x + p.w / 2 + p.facing * 14, p.y + p.h * 0.42, 2, '#ffc98a', 40, 0.5, 2, { grav: -30, add: true, dir: p.facing > 0 ? 0 : Math.PI, spread: 0.5 });
    }
    SkyAudio.cast(p.casting);

    // horizontal
    let axis = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    const stick = Math.abs(input.stick.dx) < 0.12 ? 0 : input.stick.dx;
    if (Math.abs(stick) > Math.abs(axis)) axis = stick;
    axis = clamp(axis, -1, 1);

    const speedCap = p.inWater ? RUN * 0.62 : RUN;
    const accel = p.inWater ? 620 : p.grounded ? 1500 : 720;
    const target = axis * speedCap;
    const dv = target - p.vx;
    p.vx += clamp(dv, -accel * dt, accel * dt);
    if (!axis && p.grounded && !p.inWater) p.vx *= Math.max(0, 1 - 12 * dt);
    if (p.inWater && !axis) p.vx *= Math.max(0, 1 - 5 * dt);
    if (Math.abs(axis) > 0.15) p.facing = axis > 0 ? 1 : -1;

    // jump buffer + coyote
    p.coyote = p.grounded ? COYOTE : Math.max(0, p.coyote - dt);
    if (input.jumpQueued) {
      p.buffer = BUFFER;
      input.jumpQueued = false;
    }
    p.buffer = Math.max(0, p.buffer - dt);

    if (p.buffer > 0 && p.inWater) {
      p.vy = -190;
      p.buffer = 0;
      emit(p.x + p.w / 2, p.y + p.h, 6, '#9ff0ea', 110, 0.4, 2.5, { grav: 120 });
    } else if (p.buffer > 0 && p.coyote > 0 && p.vy >= -20) {
      p.vy = -JUMP;
      p.buffer = 0;
      p.coyote = 0;
      p.jumpCut = false;
      p.grounded = false;
      p.airTime = 0;
      SkyAudio.play('jump');
      emit(p.x + p.w / 2, p.y + p.h, 7, '#ffd0a0', 90, 0.35, 2.6, { grav: 220, dir: Math.PI / 2, spread: 1.6 });
    }

    if (!input.jumpHeld && p.vy < 0 && !p.jumpCut) {
      p.vy *= 0.52;
      p.jumpCut = true;
    }

    // gravity, water and glide
    if (p.inWater) {
      p.vy += 380 * dt;
      if (input.jumpHeld) p.vy -= 900 * dt;
      p.vy = clamp(p.vy, -150, 110);
      if (input.jumpHeld && Math.random() < dt * 7) {
        emit(p.x + p.w / 2, p.y + p.h * 0.3, 1, '#bff7f2', 30, 0.6, 2, { grav: -60, add: true });
      }
    } else {
      p.vy = Math.min(MAXFALL, p.vy + GRAV * dt);
      p.gliding = false;
      if (p.casting && p.vy > GLIDE_FALL) {
        p.vy = Math.min(p.vy, Math.max(GLIDE_FALL, p.vy - 2200 * dt));
        p.gliding = true;
        if (Math.random() < dt * 10) {
          emit(p.x + p.w / 2 - p.facing * 6, p.y + p.h * 0.8, 1, '#ffcf9a', 20, 0.7, 2, { grav: -20, add: true });
        }
      }
    }

    const prevVy = p.vy;
    const wasGrounded = p.grounded;
    p.grounded = false;
    moveX(p.vx * dt);
    moveY(p.vy * dt);

    if (!p.grounded && p.vy >= 0 && standing()) {
      p.grounded = true;
      p.vy = 0;
    }
    if (!p.grounded) {
      p.airTime += dt;
      if (!p.inWater && p.casting && p.vy > 40) p.gliding = true;
    }
    p.gliding = p.gliding || (p.casting && !p.grounded && p.vy > 30);

    // landing
    if (p.grounded && !wasGrounded) {
      const impact = Math.min(1, Math.abs(prevVy) / 620);
      if (impact > 0.18) {
        emit(p.x + p.w / 2, p.y + p.h, 3 + Math.floor(impact * 8), '#c9b18a', 60 + impact * 130, 0.4, 2.4,
          { grav: 260, dir: -Math.PI / 2, spread: 2.2, jitter: 12 });
        if (!Save.calm()) p.squash = 1 - impact * 0.28;
        SkyAudio.play('land');
      }
      p.airTime = 0;
    }
    if (p.grounded) p.squash = lerp(p.squash, 1, Math.min(1, dt * 9));
    if (!p.grounded) p.squash = lerp(p.squash, 1 + Math.max(-0.08, Math.min(0.1, -p.vy / 4200)), Math.min(1, dt * 8));

    // dust while running
    p.stepT -= dt;
    if (p.grounded && Math.abs(p.vx) > 90 && p.stepT <= 0) {
      p.stepT = 0.16;
      emit(p.x + p.w / 2 - sign(p.vx) * 6, p.y + p.h - 2, 1, '#b9a88c', 26, 0.34, 2.2, { grav: 60, dir: -Math.PI / 2, spread: 1 });
    }

    // coyote trail: a ribbon of embers left behind in the air
    p.trailT -= dt;
    if (!p.grounded && p.trailT <= 0) {
      p.trailT = 0.055;
      p.coyoteTrail.push({ x: p.x + p.w / 2, y: p.y + p.h / 2, t: 0.42 });
      if (p.coyoteTrail.length > 10) p.coyoteTrail.shift();
    }
    for (let i = p.coyoteTrail.length - 1; i >= 0; i--) {
      p.coyoteTrail[i].t -= dt;
      if (p.coyoteTrail[i].t <= 0) p.coyoteTrail.splice(i, 1);
    }

    if (p.y > (level.h + 2.5) * TILE) {
      killPlayer('fall');
      return;
    }

    // hazards
    for (let i = 0; i < level.hazards.length; i++) {
      const hz = level.hazards[i];
      if (aabb(playerBox(), hz)) {
        hurtPlayer(hz.x + hz.w / 2);
        return;
      }
    }

    // gates are solid until the light opens them
    for (let i = 0; i < level.gates.length; i++) {
      const g = level.gates[i];
      if (g.open) continue;
      const box = { x: g.x, y: g.y, w: g.w, h: g.h };
      if (aabb(playerBox(), box)) {
        const pc = p.x + p.w / 2;
        if (pc < g.x + g.w / 2) p.x = g.x - p.w - 1;
        else p.x = g.x + g.w + 1;
        p.vx = 0;
      }
    }

    // tide
    if (tideOn && p.y + p.h > tideY - 2) {
      killPlayer('tide');
      return;
    }
  }

  function hurtPlayer(fromX) {
    const p = player;
    if (state !== 'playing' || p.invuln > 0) return;
    killPlayer('hurt');
  }

  function killPlayer(cause) {
    if (state !== 'playing' && state !== 'intro') return;
    const p = player;
    if (window.__deaths) window.__deaths.push({ cause, x: Math.round(p.x), y: Math.round(p.y), t: Math.round(levelTime * 10) / 10 });
    lives -= 1;
    deaths += 1;
    p.dead = true;
    p.casting = false;
    SkyAudio.cast(false);
    SkyAudio.play('die');
    shake(14);
    hitFlash = Save.calm() ? 0.2 : 0.5;
    if (!Save.calm()) slowT = 0.5;
    emit(p.x + p.w / 2, p.y + p.h / 2, 26, '#ffd0a0', 240, 0.9, 3.4, { grav: 380, add: true });
    emit(p.x + p.w / 2, p.y + p.h / 2, 14, '#8f6bff', 180, 1.1, 3, { grav: -40, add: true });
    state = 'dead';
    stateT = 1.5;
    p.deadT = 0;
  }

  function respawn() {
    const p = player;
    let rx = level.spawn.x;
    let ry = level.spawn.y;
    for (let i = 0; i < level.checkpoints.length; i++) {
      const k = level.checkpoints[i];
      if (k.active) { rx = k.x; ry = k.y; }
    }
    p.x = rx - PW / 2;
    p.y = ry - PH;
    p.vx = 0;
    p.vy = 0;
    p.dead = false;
    p.invuln = 1.4;
    p.ember = EMBER_MAX;
    p.casting = false;
    p.coyoteTrail.length = 0;
    p.squash = 1;
    if (tideOn) tideY = Math.max(tideY, p.y + 420);
    state = 'playing';
    stateT = 0;
  }

  function gameOver() {
    state = 'gameover';
    stateT = 0;
    SkyAudio.setMood({ playing: false });
    SkyAudio.play('hurt');
  }

  // ---- shards, beacons, checkpoints, goal ------------------------------

  function updateShards(dt) {
    const p = player;
    const px = p.x + p.w / 2;
    const py = p.y + p.h / 2;
    for (let i = 0; i < level.shards.length; i++) {
      const s = level.shards[i];
      if (s.taken) { s.pop += dt * 3; continue; }
      s.phase += dt * 1.8;
      const d = Math.hypot(s.x - px, s.y - py);
      if (d < 26 && lightAt(s.x, s.y) > 0.12) {
        s.taken = true;
        s.pop = 0;
        shardsTaken++;
        SkyAudio.play('shard');
        emit(s.x, s.y, 14, '#a8ecff', 170, 0.65, 2.6, { add: true, grav: -60, jitter: 6 });
        emit(s.x, s.y, 6, '#ffffff', 90, 0.4, 2, { add: true, grav: -20 });
      }
    }
  }

  function updateBeacons(dt) {
    const p = player;
    for (let i = 0; i < level.beacons.length; i++) {
      const b = level.beacons[i];
      b.flare = Math.max(0, b.flare - dt * 1.5);
      if (b.lit) {
        if (Math.random() < dt * 6) {
          emit(b.x + (Math.random() - 0.5) * 10, b.y - 34, 1, '#ffd9a0', 18, 1.4, 2, { grav: -30, add: true });
        }
        continue;
      }
      const near = Math.hypot(p.x + p.w / 2 - b.x, p.y + p.h / 2 - (b.y - 22));
      const lit = beamAt(b.x, b.y - 26) > 0.18 || near < 30;
      if (lit) {
        b.lit = true;
        b.flare = 1;
        p.ember = EMBER_MAX;
        SkyAudio.play('beacon');
        shake(4);
        emit(b.x, b.y - 30, 28, '#ffd9a0', 190, 1.2, 3.2, { add: true, grav: -90, jitter: 8 });
        emit(b.x, b.y - 30, 12, '#fff6e0', 90, 1.6, 2.4, { add: true, grav: -40 });
        toast('Beacon lit — the ember is full', 2.6);
        if (tideOn) tideY = Math.min((level.h + 2) * TILE, tideY + 150);
      }
    }

    if (level.checkpoints.length) {
      for (let i = 0; i < level.checkpoints.length; i++) {
        const k = level.checkpoints[i];
        k.flare = Math.max(0, k.flare - dt);
        if (k.active) continue;
        if (Math.abs(p.x + p.w / 2 - k.x) < 26 && Math.abs(p.y + p.h - k.y) < 42) {
          k.active = true;
          k.flare = 1;
          SkyAudio.play('check');
          emit(k.x, k.y - 20, 16, '#8ef2c8', 130, 0.8, 2.6, { add: true, grav: -50 });
          toast('Checkpoint', 1.6);
        }
      }
    }

    // gate open/closed state
    for (let i = 0; i < level.gates.length; i++) {
      const g = level.gates[i];
      // any part of the curtain counts: bottom, middle, top
      let l = Math.max(
        beamAt(g.cx, g.y + g.h - 8),
        beamAt(g.cx, g.cy),
        beamAt(g.cx, g.y + 10),
        beaconLightAt(g.cx, g.cy)
      );
      const open = l > 0.26;
      if (open !== g.open) {
        if (open) SkyAudio.play('gate');
        g.open = open;
      }
      g.glow = lerp(g.glow, open ? 1 : 0, Math.min(1, dt * 8));
    }
  }

  function updateGoal(dt) {
    const g = level.goal;
    if (!g) return;
    const p = player;
    if (Math.abs(p.x + p.w / 2 - g.x) < 30 && Math.abs(p.y + p.h - g.y) < 90) {
      clearLevel();
    }
  }

  function updateTide(dt) {
    if (level.def.theme !== 'eclipse') return;
    tideT += dt;
    if (!tideOn && tideT > 10) {
      tideOn = true;
      tideWarn = 1;
      announce('The dark is rising');
      SkyAudio.play('tide');
      shake(8);
    }
    if (tideWarn > 0) tideWarn = Math.max(0, tideWarn - dt * 0.35);
    if (!tideOn) return;
    const lit = level.beacons.reduce((n, b) => n + (b.lit ? 1 : 0), 0);
    let rise = 6.4 * (1 - 0.11 * lit);
    rise *= 1 + Math.sin(tideT * 0.45) * 0.22;
    tideY -= rise * dt;
    tideY = Math.max(tideY, -VH);
    if (tideOn && player.y + player.h > tideY - 2 && state === 'playing') killPlayer('tide');
  }

  // ---- camera / particles / motes --------------------------------------

  function updateCamera(dt) {
    if (state === 'title') {
      titleT += dt;
      const span = Math.max(1, level.w * TILE - VW);
      const cyc = (titleT * 26) % (span + 600);
      titleCam = clamp(cyc - 200, 0, span);
      camera.x = titleCam;
      camera.y = Math.max(0, level.h * TILE - VH) * 0.5;
      return;
    }
    const p = player;
    const maxX = Math.max(0, level.w * TILE - VW);
    const maxY = Math.max(0, level.h * TILE - VH);
    const tx = clamp(p.x + p.w / 2 + p.facing * 54 - VW / 2, 0, maxX);
    const ty = level.h * TILE <= VH
      ? (level.h * TILE - VH) / 2
      : clamp(p.y + p.h / 2 - VH * 0.54, 0, maxY);
    const k = Math.min(1, dt * 6.5);
    camera.x = lerp(camera.x, tx, k);
    camera.y = lerp(camera.y, ty, k);
    camera.shake = Math.max(0, camera.shake - dt * 34);
  }

  function updateParticles(dt) {
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) continue;
      p.vy += p.grav * dt;
      p.vx *= 1 - p.drag * dt;
      p.vy *= 1 - p.drag * 0.4 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.spin * dt;
    }
  }

  function updateAmbient(dt) {
    const w = level.w * TILE;
    for (let i = 0; i < embers.length; i++) {
      const e = embers[i];
      e.phase += dt;
      e.x += (e.vx + Math.sin(e.phase * 0.7) * 8) * dt;
      e.y += e.vy * dt;
      if (e.y < -20) { e.y = level.h * TILE + 20; e.x = Math.random() * w; }
      if (e.x < -20) e.x = w + 20;
      if (e.x > w + 20) e.x = -20;
    }
  }

  function updateToasts(dt) {
    for (let i = toasts.length - 1; i >= 0; i--) {
      toasts[i].t += dt;
      if (toasts[i].t > toasts[i].life) toasts.splice(i, 1);
    }
  }

  // ---- enemies ---------------------------------------------------------

  function walkEnemy(e, dir, speed, dt) {
    if (!dir) return;
    const nx = e.x + dir * speed * dt;
    const probeX = nx + (dir > 0 ? e.w + 2 : -2);
    const groundRow = Math.floor((e.y + e.h + 6) / TILE);
    const groundCol = Math.floor(probeX / TILE);
    if (!solidAt(groundCol, groundRow)) { e.dir = -dir; return; }
    const wallRow = Math.floor((e.y + e.h * 0.5) / TILE);
    if (solidAt(groundCol, wallRow)) { e.dir = -dir; return; }
    e.x = nx;
    e.dir = dir;
  }

  function updateEnemies(dt) {
    const p = player;
    const pcx = p.x + p.w / 2;
    const pcy = p.y + p.h / 2;
    const playerLit = playerIsLit();

    for (let i = 0; i < level.enemies.length; i++) {
      const e = level.enemies[i];
      if (e.dead) continue;
      e.anim += dt;
      e.hitT = Math.max(0, e.hitT - dt);
      const ex = e.x + e.w / 2;
      const ey = e.y + e.h / 2;
      const dx = pcx - ex;
      const dy = pcy - ey;
      const dist = Math.hypot(dx, dy);
      const l = lightAt(ex, ey);
      const beam = beamAt(ex, ey);

      if (e.kind === 'gloam') {
        if (beam > 0) {
          e.hp -= 110 * dt;
          e.hitT = 0.12;
          if (Math.random() < dt * 22) {
            emit(ex + (Math.random() - 0.5) * 16, ey - 6, 1, '#b48cff', 60, 0.5, 2.2, { grav: -80, add: true });
          }
          e.x -= sign(dx) * 30 * dt;
        }
        if (l > 0.55) {
          e.hp -= 34 * dt;
          e.dissolve = Math.min(1, e.dissolve + dt * 0.9);
        } else {
          e.dissolve = Math.max(0, e.dissolve - dt * 0.7);
        }
        if (e.hp <= 0) {
          e.dead = true;
          SkyAudio.play('burn');
          emit(ex, ey, 18, '#a878ff', 150, 0.8, 3, { add: true, grav: -60 });
          emit(ex, ey, 8, '#f0e6ff', 80, 1.0, 2.2, { add: true, grav: -30 });
          continue;
        }
        const canSee = !playerLit && dist < 340;
        if (canSee) {
          const sp = 44 + 54 * (1 - dist / 340);
          e.x += ((dx > 0 ? 1 : -1) * sp + Math.sin(e.anim * 2.2) * 12) * dt;
          e.dir = dx > 0 ? 1 : -1;
        } else {
          const home = e.originX - ex;
          if (Math.abs(home) > 18) e.x += sign(home) * 26 * dt;
          else e.x += Math.sin(e.anim * 1.1) * 10 * dt;
        }
        // keep them over ground
        e.y = (e.y + e.h) - e.h;
        if (!solidAt(Math.floor(e.x / TILE), Math.floor((e.y + e.h + 4) / TILE))) {
          e.x += sign(e.originX - ex) * 20 * dt;
        }
      } else {
        // hunter
        if (e.stun > 0) {
          e.stun -= dt;
          e.x += Math.sin(e.anim * 30) * 0.4;
        } else {
          if (beam > 0.35) {
            e.stun = 1.7;
            e.hitT = 0.2;
            SkyAudio.play('stun');
            shake(3);
            emit(ex, ey, 14, '#ffe08a', 130, 0.5, 2.4, { add: true, grav: 0 });
            e.x -= sign(dx) * 12;
          } else {
            const sees = playerLit && dist < 400 && !beamBlocked(ex, ey, pcx, pcy);
            if (sees) {
              e.memory = 2.4;
              e.alert = Math.min(1, e.alert + dt * 3);
            } else {
              e.alert = Math.max(0, e.alert - dt * 1.6);
              e.memory = Math.max(0, e.memory - dt);
            }
            if (e.memory > 0) {
              walkEnemy(e, sign(dx) || e.dir, 150, dt);
              e.dir = sign(dx) || e.dir;
            } else {
              const home = e.originX - ex;
              if (Math.abs(home) > 30) walkEnemy(e, sign(home), 54, dt);
              else walkEnemy(e, e.dir, 54, dt);
            }
          }
        }
      }

      // contact
      const box = { x: e.x, y: e.y, w: e.w, h: e.h };
      if (aabb(playerBox(), box)) {
        const stomp = p.vy > 70 && p.y + p.h < e.y + e.h * 0.62 && e.kind === 'hunter';
        if (stomp) {
          e.dead = true;
          p.vy = -JUMP * 0.78;
          p.jumpCut = true;
          SkyAudio.play('stomp');
          shake(5);
          emit(ex, ey, 16, '#ff9aa8', 190, 0.6, 3, { add: true });
        } else {
          hurtPlayer(ex);
        }
      }
    }
  }

  // =====================================================================
  // 6. rendering
  // =====================================================================

  const gradCache = new Map();
  function radialGrad(r) {
    const key = Math.round(r / 8) * 8;
    let g = gradCache.get(key);
    if (!g) {
      g = vctx.createRadialGradient(0, 0, 0, 0, 0, key);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.45, 'rgba(255,255,255,0.72)');
      g.addColorStop(0.8, 'rgba(255,255,255,0.20)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      gradCache.set(key, g);
    }
    return g;
  }

  function glowSprite(color, size) {
    const c = makeCanvas(size, size);
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gr.addColorStop(0, color);
    gr.addColorStop(0.35, color);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, size, size);
    return c;
  }

  const SPR = {};

  function buildSprites() {
    // beam cone, pointing +x from the left edge
    const bw = BEAM_LEN;
    const bh = Math.ceil(BEAM_LEN * Math.tan(BEAM_HALF) * 2) + 12;
    const bc = makeCanvas(bw, bh);
    const bg = bc.getContext('2d');
    const grad = bg.createLinearGradient(0, 0, bw, 0);
    grad.addColorStop(0, 'rgba(255,214,160,0.95)');
    grad.addColorStop(0.35, 'rgba(255,190,130,0.55)');
    grad.addColorStop(0.75, 'rgba(255,170,110,0.22)');
    grad.addColorStop(1, 'rgba(255,160,100,0)');
    bg.fillStyle = grad;
    bg.beginPath();
    bg.moveTo(0, bh / 2 - 3);
    bg.lineTo(bw, bh / 2 - bh * 0.42);
    bg.lineTo(bw, bh / 2 + bh * 0.42);
    bg.lineTo(0, bh / 2 + 3);
    bg.closePath();
    bg.fill();
    // hot core
    bg.globalCompositeOperation = 'lighter';
    const core = bg.createLinearGradient(0, 0, bw, 0);
    core.addColorStop(0, 'rgba(255,248,230,0.55)');
    core.addColorStop(1, 'rgba(255,220,170,0)');
    bg.fillStyle = core;
    bg.fillRect(0, bh / 2 - 2, bw, 4);
    SPR.beam = bc;

    SPR.warm = glowSprite('rgba(255,176,102,0.95)', 64);
    SPR.gold = glowSprite('rgba(255,152,72,0.95)', 64);
    SPR.cool = glowSprite('rgba(150,236,255,0.9)', 64);
    SPR.violet = glowSprite('rgba(170,120,255,0.9)', 64);
    SPR.white = glowSprite('rgba(255,255,255,0.9)', 64);
    SPR.red = glowSprite('rgba(255,90,110,0.9)', 64);

    // god-ray fan: soft beams rising from a point at the bottom centre
    const rc = makeCanvas(420, 620);
    const rg = rc.getContext('2d');
    rg.translate(210, 620);
    for (let i = 0; i < 7; i++) {
      const a = -Math.PI / 2 + (i - 3) * 0.12;
      const spread = 0.045 + (i % 3) * 0.012;
      rg.save();
      rg.rotate(a);
      const lg = rg.createLinearGradient(0, 0, 0, -620);
      lg.addColorStop(0, 'rgba(255,214,150,0.55)');
      lg.addColorStop(0.5, 'rgba(255,190,120,0.18)');
      lg.addColorStop(1, 'rgba(255,180,110,0)');
      rg.fillStyle = lg;
      rg.beginPath();
      rg.moveTo(-6, 0);
      rg.lineTo(-spread * 620, -620);
      rg.lineTo(spread * 620, -620);
      rg.lineTo(6, 0);
      rg.closePath();
      rg.fill();
      rg.restore();
    }
    SPR.rays = rc;

    // film grain tile
    const n = makeCanvas(1024, 1024);
    const ng = n.getContext('2d');
    const img = ng.createImageData(1024, 1024);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = 120 + Math.random() * 135;
      img.data[i] = v;
      img.data[i + 1] = v;
      img.data[i + 2] = v;
      img.data[i + 3] = 30;
    }
    ng.putImageData(img, 0, 0);
    SPR.grain = n;

    // vignette
    const vc = makeCanvas(VW, VH);
    const vg = vc.getContext('2d');
    const vgr = vg.createRadialGradient(VW / 2, VH * 0.48, VH * 0.2, VW / 2, VH * 0.52, VH * 0.86);
    vgr.addColorStop(0, 'rgba(0,0,0,0)');
    vgr.addColorStop(0.6, 'rgba(0,0,0,0.12)');
    vgr.addColorStop(1, 'rgba(0,0,0,0.52)');
    vg.fillStyle = vgr;
    vg.fillRect(0, 0, VW, VH);
    SPR.vignette = vc;
  }

  function txt(str, x, y, size, color, align, weight, spacing) {
    ctx.font = (weight || 600) + ' ' + size + 'px ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    ctx.textAlign = align || 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = color || '#fff';
    if (spacing && 'letterSpacing' in ctx) ctx.letterSpacing = spacing + 'px';
    ctx.fillText(str, x, y);
    if (spacing && 'letterSpacing' in ctx) ctx.letterSpacing = '0px';
  }

  function roundRect(c, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + rr, y);
    c.arcTo(x + w, y, x + w, y + h, rr);
    c.arcTo(x + w, y + h, x, y + h, rr);
    c.arcTo(x, y + h, x, y, rr);
    c.arcTo(x, y, x + w, y, rr);
    c.closePath();
  }

  function drawSky() {
    const T = THEMES[level.def.theme];
    const g = ctx.createLinearGradient(0, 0, 0, VH);
    for (let i = 0; i < T.sky.length; i++) g.addColorStop(T.sky[i][0], T.sky[i][1]);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, VW, VH);

    // a low sun / drowned moon / black eclipse
    const oy = VH * (level.def.theme === 'cavern' ? 0.80 : level.def.theme === 'eclipse' ? 0.46 : 0.56);
    const ox = VW * 0.68 - (camera.x * 0.012 % 340);

    if (level.def.theme === 'eclipse') {
      const pulse = 1 + Math.sin(ctxT * 0.4) * 0.03;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.5;
      ctx.drawImage(SPR.red, ox - 130 * pulse, oy - 130 * pulse, 260 * pulse, 260 * pulse);
      ctx.restore();
      ctx.fillStyle = '#050206';
      ctx.beginPath();
      ctx.arc(ox, oy, 46, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,84,112,0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(ox, oy, 49, 0, TAU);
      ctx.stroke();
    } else if (level.def.theme === 'ruins') {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.30;
      ctx.drawImage(SPR.warm, ox - 290, oy - 290, 580, 580);
      ctx.globalAlpha = 0.55;
      ctx.drawImage(SPR.warm, ox - 110, oy - 110, 220, 220);
      ctx.restore();
      // haze band across the horizon
      const hz2 = ctx.createLinearGradient(0, oy - 90, 0, oy + 120);
      hz2.addColorStop(0, 'rgba(255,140,90,0)');
      hz2.addColorStop(0.5, 'rgba(255,140,90,0.20)');
      hz2.addColorStop(1, 'rgba(255,140,90,0)');
      ctx.fillStyle = hz2;
      ctx.fillRect(0, oy - 90, VW, 210);
      ctx.fillStyle = '#ffd8ac';
      ctx.beginPath();
      ctx.arc(ox, oy, 30, 0, TAU);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,240,0.85)';
      ctx.beginPath();
      ctx.arc(ox - 6, oy - 6, 22, 0, TAU);
      ctx.fill();
      // shafts of dusk light falling through the ruins
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.075;
      ctx.drawImage(SPR.rays, ox - 210, oy - 40, 420, 620);
      ctx.restore();
    } else {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.28;
      ctx.drawImage(SPR.cool, ox - 120, oy - 120, 240, 240);
      ctx.restore();
    }

    const B = backdrop;
    const blit = (img, par, yPar) => {
      const off = ((camera.x * par) % VW + VW) % VW;
      const yo = -(camera.y * (yPar || 0));
      ctx.drawImage(img, -off, yo);
      ctx.drawImage(img, VW - off, yo);
    };
    blit(B.stars, 0.03, 0.02);
    blit(B.far, 0.10, 0.05);
    fog(VH * 0.56, 120, 0.16);
    blit(B.mid, 0.22, 0.09);
    fog(VH * 0.64, 150, 0.14);
    blit(B.near, 0.42, 0.15);
    fog(VH * 0.74, 160, 0.10);

    // low haze band
    const hz = ctx.createLinearGradient(0, VH * 0.58, 0, VH);
    hz.addColorStop(0, 'rgba(0,0,0,0)');
    hz.addColorStop(1, T.haze);
    ctx.fillStyle = hz;
    ctx.fillRect(0, VH * 0.58, VW, VH * 0.42);
  }

  function fog(y, h, a) {
    const T = THEMES[level.def.theme];
    const g = ctx.createLinearGradient(0, y - h, 0, y + h);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.5, T.haze);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.save();
    ctx.globalAlpha = a * 6;
    ctx.fillStyle = g;
    ctx.fillRect(0, y - h, VW, h * 2);
    ctx.restore();
  }

  function drawTerrain() {
    const camX = camera.x;
    for (let i = 0; i < terrainChunks.length; i++) {
      const ch = terrainChunks[i];
      if (ch.wx + ch.w < camX - 40 || ch.wx > camX + VW + 40) continue;
      ctx.drawImage(ch.canvas, ch.wx, 0);
    }
  }

  function drawWater() {
    if (level.def.theme !== 'cavern') return;
    const T = THEMES.cavern;
    const c0 = Math.max(0, Math.floor(camera.x / TILE));
    const c1 = Math.min(level.w - 1, Math.ceil((camera.x + VW) / TILE));
    const r0 = Math.max(0, Math.floor(camera.y / TILE));
    const r1 = Math.min(level.h - 1, Math.ceil((camera.y + VH) / TILE));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (level.rows[r][c] !== '~') continue;
        const x = c * TILE;
        const y = r * TILE;
        const above = r > 0 ? level.rows[r - 1][c] : '.';
        if (above === '~') {
          ctx.fillStyle = 'rgba(30,150,160,0.16)';
          ctx.fillRect(x, y, TILE, TILE);
        } else {
          const wob = Math.sin(ctxT * 2 + c * 0.7) * 2;
          ctx.fillStyle = 'rgba(30,150,160,0.22)';
          ctx.fillRect(x, y + 2, TILE, TILE);
          ctx.fillStyle = 'rgba(140,240,235,0.20)';
          ctx.fillRect(x, y + wob, TILE, 2.5);
          ctx.fillStyle = 'rgba(200,255,250,0.10)';
          ctx.fillRect(x + 6, y + 4 + wob, 12, 1.5);
        }
      }
    }
    // caustic streaks just under the surface
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.10;
    ctx.strokeStyle = '#9ff5ee';
    ctx.lineWidth = 1.2;
    for (let i = 0; i < 10; i++) {
      const wx = camera.x + ((i * 137 + ctxT * 18) % VW);
      const wy = camera.y + VH * 0.55 + Math.sin(ctxT + i) * 30;
      ctx.beginPath();
      ctx.moveTo(wx, wy);
      ctx.quadraticCurveTo(wx + 26, wy - 8, wx + 54, wy + 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawGates() {
    for (let i = 0; i < level.gates.length; i++) {
      const g = level.gates[i];
      if (g.x + g.w < camera.x - 40 || g.x > camera.x + VW + 40) continue;
      const a = 0.86 - g.glow * 0.72;
      const grad = ctx.createLinearGradient(g.x, g.y, g.x + g.w, g.y);
      grad.addColorStop(0, `rgba(26,12,32,${a})`);
      grad.addColorStop(0.5, `rgba(58,20,60,${a})`);
      grad.addColorStop(1, `rgba(22,10,28,${a})`);
      ctx.fillStyle = grad;
      ctx.fillRect(g.x, g.y, g.w, g.h);
      // runes
      ctx.fillStyle = `rgba(190,140,255,${0.16 + g.glow * 0.7})`;
      for (let k = 0; k < g.h; k += 26) {
        ctx.fillRect(g.x + 9, g.y + k + 6, 14, 2);
        ctx.fillRect(g.x + 13, g.y + k + 10, 2, 12);
      }
      if (g.glow > 0.02) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = g.glow * 0.5;
        ctx.drawImage(SPR.violet, g.x - 30, g.y - 30, g.w + 60, g.h + 60);
        ctx.restore();
      }
    }
  }

  function drawHazards() {
    const T = THEMES[level.def.theme];
    for (let i = 0; i < level.hazards.length; i++) {
      const h = level.hazards[i];
      if (h.x + h.w < camera.x - 40 || h.x > camera.x + VW + 40) continue;
      const n = 3;
      for (let k = 0; k < n; k++) {
        const x = h.x + k * (h.w / n);
        ctx.fillStyle = '#2a2733';
        ctx.beginPath();
        ctx.moveTo(x, h.y + h.h);
        ctx.lineTo(x + h.w / (n * 2), h.y - 4);
        ctx.lineTo(x + h.w / n, h.y + h.h);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(255,95,110,0.55)';
        ctx.beginPath();
        ctx.moveTo(x + 2, h.y + h.h);
        ctx.lineTo(x + h.w / (n * 2), h.y + 1);
        ctx.lineTo(x + h.w / n - 1, h.y + h.h);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  function drawShards() {
    const t = ctxT;
    for (let i = 0; i < level.shards.length; i++) {
      const s = level.shards[i];
      if (s.x < camera.x - 40 || s.x > camera.x + VW + 40) continue;
      if (s.y < camera.y - 60 || s.y > camera.y + VH + 60) continue;
      const bob = Math.sin(t * 2 + s.phase) * 3;
      if (s.taken) {
        if (s.pop > 1) continue;
        const k = s.pop;
        ctx.save();
        ctx.globalAlpha = 1 - k;
        ctx.strokeStyle = '#bff4ff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(s.x, s.y + bob, 6 + k * 34, 0, TAU);
        ctx.stroke();
        ctx.restore();
        continue;
      }
      const lit = clamp(lightAt(s.x, s.y) * 1.4, 0, 1);
      const alpha = 0.16 + lit * 0.84;
      const rot = t * 1.1 + s.phase;
      ctx.save();
      ctx.translate(s.x, s.y + bob);
      ctx.rotate(Math.sin(rot) * 0.25);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = '#7fd8ef';
      ctx.beginPath();
      ctx.moveTo(0, -11);
      ctx.lineTo(7, -2);
      ctx.lineTo(3, 10);
      ctx.lineTo(-4, 9);
      ctx.lineTo(-7, -2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(230,255,255,0.9)';
      ctx.beginPath();
      ctx.moveTo(0, -9);
      ctx.lineTo(3, -2);
      ctx.lineTo(0, 8);
      ctx.lineTo(-3, -1);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      if (lit < 0.4) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.35 + Math.sin(t * 3 + s.phase) * 0.18;
        ctx.drawImage(SPR.cool, s.x - 12, s.y + bob - 12, 24, 24);
        ctx.restore();
      }
    }
  }

  function drawBeacons() {
    const t = ctxT;
    for (let i = 0; i < level.beacons.length; i++) {
      const b = level.beacons[i];
      if (b.x < camera.x - 80 || b.x > camera.x + VW + 80) continue;
      const topY = b.y - 46;
      // pillar
      ctx.fillStyle = '#2b2b38';
      ctx.fillRect(b.x - 7, b.y - 30, 14, 30);
      ctx.fillStyle = '#3b3d4f';
      ctx.fillRect(b.x - 9, b.y - 34, 18, 6);
      ctx.fillStyle = '#20202a';
      ctx.fillRect(b.x - 5, b.y - 26, 3, 22);
      // bowl
      ctx.fillStyle = '#4a4438';
      ctx.beginPath();
      ctx.ellipse(b.x, b.y - 38, 11, 5, 0, 0, TAU);
      ctx.fill();
      if (b.lit) {
        const flick = 1 + Math.sin(t * 5 + b.pulse) * 0.12 + b.flare * 0.5;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.55;
        ctx.drawImage(SPR.gold, b.x - 60 * flick, topY - 60 * flick, 120 * flick, 120 * flick);
        ctx.restore();
        // flame
        ctx.fillStyle = 'rgba(255,214,150,0.9)';
        ctx.beginPath();
        ctx.moveTo(b.x, topY - 16 * flick);
        ctx.quadraticCurveTo(b.x + 8, topY - 4, b.x, topY + 6);
        ctx.quadraticCurveTo(b.x - 8, topY - 4, b.x, topY - 16 * flick);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,250,235,0.95)';
        ctx.beginPath();
        ctx.ellipse(b.x, topY - 1, 3, 6, 0, 0, TAU);
        ctx.fill();
      } else {
        ctx.fillStyle = 'rgba(150,170,200,0.55)';
        ctx.beginPath();
        ctx.moveTo(b.x, b.y - 47);
        ctx.lineTo(b.x + 5, b.y - 40);
        ctx.lineTo(b.x, b.y - 34);
        ctx.lineTo(b.x - 5, b.y - 40);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  function drawCheckpoints() {
    const t = ctxT;
    for (let i = 0; i < level.checkpoints.length; i++) {
      const k = level.checkpoints[i];
      if (k.x < camera.x - 60 || k.x > camera.x + VW + 60) continue;
      ctx.fillStyle = '#2a2e3c';
      ctx.fillRect(k.x - 2, k.y - 34, 4, 34);
      ctx.fillStyle = '#3d4256';
      ctx.fillRect(k.x - 5, k.y - 36, 10, 3);
      if (k.active) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.5 + Math.sin(t * 3 + i) * 0.1 + k.flare * 0.4;
        ctx.drawImage(SPR.gold, k.x - 34, k.y - 66, 68, 68);
        ctx.restore();
        ctx.fillStyle = '#8ef2c8';
        ctx.beginPath();
        ctx.arc(k.x, k.y - 41, 4, 0, TAU);
        ctx.fill();
      } else {
        ctx.fillStyle = 'rgba(120,150,180,0.5)';
        ctx.beginPath();
        ctx.arc(k.x, k.y - 41, 3.4, 0, TAU);
        ctx.fill();
      }
    }
  }

  function drawGoal() {
    const g = level.goal;
    if (!g) return;
    if (g.x < camera.x - 120 || g.x > camera.x + VW + 120) return;
    const t = ctxT;
    const baseY = g.y;
    // two pillars
    ctx.fillStyle = '#2c2a3a';
    ctx.fillRect(g.x - 30, baseY - 120, 10, 120);
    ctx.fillRect(g.x + 20, baseY - 120, 10, 120);
    ctx.fillStyle = '#3d3a50';
    ctx.fillRect(g.x - 34, baseY - 124, 18, 8);
    ctx.fillRect(g.x + 16, baseY - 124, 18, 8);
    // arch
    ctx.strokeStyle = '#3d3a50';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.arc(g.x, baseY - 118, 30, Math.PI, 0);
    ctx.stroke();
    // the eclipse disc
    const pulse = 1 + Math.sin(t * 1.4) * 0.05;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.55;
    ctx.drawImage(SPR.gold, g.x - 70 * pulse, baseY - 176 - 70 * pulse, 140 * pulse, 140 * pulse);
    ctx.restore();
    ctx.fillStyle = '#120b16';
    ctx.beginPath();
    ctx.arc(g.x, baseY - 134, 20, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,214,150,0.85)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(g.x, baseY - 134, 21.5, 0, TAU);
    ctx.stroke();
    // light shaft
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.22 + Math.sin(t * 2) * 0.05;
    const shaft = ctx.createLinearGradient(0, baseY - 140, 0, baseY);
    shaft.addColorStop(0, 'rgba(255,220,170,0.5)');
    shaft.addColorStop(1, 'rgba(255,200,150,0)');
    ctx.fillStyle = shaft;
    ctx.beginPath();
    ctx.moveTo(g.x - 18, baseY - 140);
    ctx.lineTo(g.x + 18, baseY - 140);
    ctx.lineTo(g.x + 40, baseY);
    ctx.lineTo(g.x - 40, baseY);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawEnemies() {
    const t = ctxT;
    for (let i = 0; i < level.enemies.length; i++) {
      const e = level.enemies[i];
      if (e.dead) continue;
      if (e.x + e.w < camera.x - 60 || e.x > camera.x + VW + 60) continue;
      const cx = e.x + e.w / 2;
      const bob = Math.sin(e.anim * 2.4) * 2;

      if (e.kind === 'gloam') {
        const cy = e.y + e.h / 2 + bob;
        const alpha = 1 - e.dissolve * 0.7;
        ctx.save();
        ctx.globalAlpha = alpha;
        // body
        const R = 13 + Math.sin(e.anim * 3) * 1.5;
        ctx.beginPath();
        for (let k = 0; k <= 12; k++) {
          const a = (k / 12) * TAU;
          const rr = R * (0.86 + Math.sin(a * 3 + e.anim * 4) * 0.12);
          const x = cx + Math.cos(a) * rr;
          const y = cy + Math.sin(a) * rr * 0.92;
          if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fillStyle = '#120a1c';
        ctx.fill();
        ctx.strokeStyle = 'rgba(150,96,220,0.5)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        // tendrils
        ctx.strokeStyle = 'rgba(120,70,180,0.55)';
        ctx.lineWidth = 2;
        for (let k = 0; k < 3; k++) {
          const bx = cx - 6 + k * 6;
          ctx.beginPath();
          ctx.moveTo(bx, cy + 8);
          ctx.quadraticCurveTo(bx + Math.sin(t * 3 + k) * 5, cy + 16, bx + Math.sin(t * 2 + k) * 3, cy + 22);
          ctx.stroke();
        }
        // eyes
        ctx.fillStyle = '#e8dcff';
        ctx.beginPath(); ctx.arc(cx - 4, cy - 2, 2.1, 0, TAU); ctx.fill();
        ctx.beginPath(); ctx.arc(cx + 4, cy - 2, 2.1, 0, TAU); ctx.fill();
        ctx.restore();
      } else {
        const alert = e.alert > 0.4;
        const bodyH = e.h;
        const fy = e.y + e.h;
        ctx.save();
        ctx.translate(cx, fy);
        ctx.scale(e.dir < 0 ? -1 : 1, 1);
        // legs
        const gait = Math.sin(e.anim * (alert ? 13 : 5)) * 4;
        ctx.strokeStyle = '#15101c';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(-3, 0); ctx.lineTo(-3 + gait, -12);
        ctx.moveTo(4, 0); ctx.lineTo(4 - gait, -12);
        ctx.stroke();
        // body
        ctx.fillStyle = '#1a1320';
        ctx.beginPath();
        ctx.moveTo(-6, -10);
        ctx.quadraticCurveTo(-9, -24, -3, -30);
        ctx.quadraticCurveTo(0, -34, 3, -30);
        ctx.quadraticCurveTo(9, -24, 6, -10);
        ctx.closePath();
        ctx.fill();
        // cloak edge
        ctx.strokeStyle = alert ? 'rgba(255,90,110,0.75)' : 'rgba(120,90,150,0.5)';
        ctx.lineWidth = 1.3;
        ctx.stroke();
        // long arm
        ctx.strokeStyle = '#1a1320';
        ctx.lineWidth = 3.4;
        ctx.beginPath();
        ctx.moveTo(4, -24);
        ctx.quadraticCurveTo(10, -16, 9 + gait * 0.4, -6);
        ctx.stroke();
        // lantern eye
        const eyeY = -27;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = alert ? 0.75 : 0.4;
        ctx.drawImage(alert ? SPR.red : SPR.warm, 2, eyeY - 6, 12, 12);
        ctx.restore();
        ctx.fillStyle = alert ? '#ff6a7a' : '#ffd0a0';
        ctx.beginPath();
        ctx.ellipse(2, eyeY, 2.6, 1.6, 0, 0, TAU);
        ctx.fill();
        if (e.stun > 0) {
          for (let k = 0; k < 3; k++) {
            const a = t * 7 + (k / 3) * TAU;
            ctx.fillStyle = '#ffe08a';
            ctx.beginPath();
            ctx.arc(Math.cos(a) * 12, -36 + Math.sin(a) * 4, 1.8, 0, TAU);
            ctx.fill();
          }
        }
        ctx.restore();
      }
    }
  }

  function cloakPath(c) {
    c.beginPath();
    c.moveTo(-8, 0);
    c.quadraticCurveTo(-10, -14, -6, -23);
    c.quadraticCurveTo(-3, -30, 1, -33);
    c.quadraticCurveTo(5, -27, 6, -20);
    c.quadraticCurveTo(9, -10, 8, 0);
    c.closePath();
  }

  function drawPlayer() {
    const p = player;
    if (!p || p.dead) return;
    if (p.invuln > 0 && state === 'playing' && Math.floor(ctxT * 22) % 2 === 0) return;

    const cx = p.x + p.w / 2;
    const fy = p.y + p.h;
    const sy = clamp(p.squash, 0.7, 1.2);
    const sx = 1 + (1 - sy) * 0.7;
    const speed = Math.abs(p.vx);
    const run = p.grounded && speed > 25;
    const gait = Math.sin(ctxT * 16) * (run ? 1 : 0);

    // shadow
    if (p.grounded) {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath();
      ctx.ellipse(cx, fy - 1, 12, 3.5, 0, 0, TAU);
      ctx.fill();
    }

    // coyote trail
    for (let i = 0; i < p.coyoteTrail.length; i++) {
      const tr = p.coyoteTrail[i];
      const a = tr.t / 0.42;
      ctx.fillStyle = `rgba(255,176,102,${a * 0.22})`;
      ctx.beginPath();
      ctx.arc(tr.x, tr.y, 1.6 + a * 3, 0, TAU);
      ctx.fill();
    }

    ctx.save();
    ctx.translate(cx, fy);
    ctx.scale(p.facing * sx * 1.22, sy * 1.22);

    // scarf
    const scarfLen = 8 + Math.min(14, speed * 0.06);
    const wob = Math.sin(ctxT * 6) * 3;
    const sc = ctx.createLinearGradient(0, -22, -scarfLen - 6, -10);
    sc.addColorStop(0, 'rgba(255,150,90,0.95)');
    sc.addColorStop(1, 'rgba(255,110,70,0.15)');
    ctx.fillStyle = sc;
    ctx.beginPath();
    ctx.moveTo(-2, -23);
    ctx.quadraticCurveTo(-scarfLen * 0.6, -26 + wob, -scarfLen - 4, -16 + wob * 1.4);
    ctx.quadraticCurveTo(-scarfLen * 0.55, -19 + wob, -2, -18);
    ctx.closePath();
    ctx.fill();

    // legs
    ctx.fillStyle = '#0e141f';
    if (run) {
      ctx.fillRect(-5 + gait * 3, -7, 4, 8);
      ctx.fillRect(1 - gait * 3, -7, 4, 8);
    } else {
      ctx.fillRect(-5, -6, 4, 7);
      ctx.fillRect(1, -6, 4, 7);
    }

    // cloak
    const bodyGrad = ctx.createLinearGradient(-10, -30, 10, 0);
    bodyGrad.addColorStop(0, '#101827');
    bodyGrad.addColorStop(1, '#1b2b42');
    ctx.fillStyle = bodyGrad;
    ctx.beginPath();
    ctx.moveTo(-8, 0);
    ctx.quadraticCurveTo(-10, -14, -6, -23);
    ctx.quadraticCurveTo(-3, -30, 1, -33);
    ctx.quadraticCurveTo(5, -27, 6, -20);
    ctx.quadraticCurveTo(9, -10, 8, 0);
    ctx.closePath();
    ctx.fill();

    // warm rim on the lit edge
    ctx.strokeStyle = 'rgba(255,196,130,0.85)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(6, -20);
    ctx.quadraticCurveTo(9, -10, 8, 0);
    ctx.stroke();

    // hood shadow
    ctx.fillStyle = '#070b13';
    ctx.beginPath();
    ctx.ellipse(1.5, -25, 4.6, 5.6, -0.15, 0, TAU);
    ctx.fill();

    // the eye
    ctx.fillStyle = '#ffd9a8';
    ctx.beginPath();
    ctx.arc(3.4, -25, 1.15, 0, TAU);
    ctx.fill();

    // arm + ember
    ctx.strokeStyle = '#16233a';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(3, -18);
    ctx.quadraticCurveTo(8, -16, 8.5, -13);
    ctx.stroke();
    ctx.restore();

    // ember orb in world space (keeps the glow round under squash)
    const ox = cx + p.facing * 8.5 * sx;
    const oy = fy - 13 * sy;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const flick = 0.85 + Math.sin(ctxT * 9) * 0.12;
    ctx.globalAlpha = 0.85;
    ctx.drawImage(SPR.warm, ox - 16 * flick, oy - 16 * flick, 32 * flick, 32 * flick);
    ctx.restore();
    ctx.fillStyle = '#fff3dc';
    ctx.beginPath();
    ctx.arc(ox, oy, 2.4, 0, TAU);
    ctx.fill();

    if (p.casting) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.5 + Math.sin(ctxT * 12) * 0.1;
      ctx.strokeStyle = 'rgba(255,200,140,0.5)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, fy - 15, 16 + Math.sin(ctxT * 6) * 2, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawTide() {
    if (level.def.theme !== 'eclipse') return;
    const camY = camera.y;
    const sy = tideY - camY;
    if (sy > VH + 40) return;
    const top = Math.max(-40, sy);
    ctx.save();
    const g = ctx.createLinearGradient(0, top, 0, top + 260);
    g.addColorStop(0, 'rgba(18,3,16,0.97)');
    g.addColorStop(0.5, 'rgba(7,1,8,0.995)');
    g.addColorStop(1, '#020103');
    ctx.fillStyle = g;
    ctx.fillRect(camera.x - 20, top, VW + 40, VH + 120);
    // churn under the surface
    ctx.globalAlpha = 0.28;
    for (let i = 0; i < 7; i++) {
      const bx = camera.x + ((i * 173 + ctxT * 26) % (VW + 60));
      const by = top + 22 + Math.sin(ctxT * 1.7 + i) * 14 + i * 26;
      ctx.fillStyle = i % 2 ? 'rgba(120,24,80,0.35)' : 'rgba(40,8,44,0.4)';
      ctx.beginPath();
      ctx.ellipse(bx, by, 40 + i * 8, 9 + i, 0, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    // crest
    ctx.globalCompositeOperation = 'lighter';
    const crest = ctx.createLinearGradient(0, top - 8, 0, top + 34);
    crest.addColorStop(0, 'rgba(255,84,112,0)');
    crest.addColorStop(0.55, 'rgba(255,96,124,0.34)');
    crest.addColorStop(1, 'rgba(120,30,90,0)');
    ctx.fillStyle = crest;
    ctx.fillRect(camera.x - 20, top - 8, VW + 40, 42);
    ctx.strokeStyle = 'rgba(255,150,170,0.65)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let x = 0; x <= VW + 20; x += 10) {
      const y = top + Math.sin(x * 0.03 + ctxT * 3) * 4 + Math.sin(x * 0.011 - ctxT * 1.7) * 5;
      if (x === 0) ctx.moveTo(camera.x + x, y); else ctx.lineTo(camera.x + x, y);
    }
    ctx.stroke();
    // rising motes of dark
    for (let i = 0; i < 9; i++) {
      const mx = camera.x + ((i * 137 + ctxT * 14) % (VW + 40));
      const my = top - ((ctxT * 18 + i * 47) % 90);
      ctx.globalAlpha = 0.25;
      ctx.fillStyle = '#ff6a86';
      ctx.beginPath();
      ctx.arc(mx, my, 1.2, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawParticles(addOnly) {
    if (addOnly === undefined) addOnly = false;
    ctx.save();
    if (addOnly) ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p.life <= 0) continue;
      if (!!p.add !== addOnly) continue;
      const a = clamp(p.life / p.max, 0, 1);
      ctx.globalAlpha = addOnly ? a * 0.9 : a * 0.8;
      ctx.fillStyle = p.color;
      if (addOnly) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (0.4 + a * 0.6), 0, TAU);
        ctx.fill();
      } else {
        ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
      }
    }
    ctx.restore();
  }

  function drawAmbient() {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < embers.length; i++) {
      const e = embers[i];
      if (e.x < camera.x - 30 || e.x > camera.x + VW + 30) continue;
      if (e.y < camera.y - 30 || e.y > camera.y + VH + 30) continue;
      const a = 0.18 + Math.sin(e.phase * 1.6 + i) * 0.12;
      ctx.globalAlpha = Math.max(0.04, a);
      ctx.fillStyle = e.warm ? '#ffb066' : '#8fd8ff';
      ctx.beginPath();
      ctx.arc(e.x, e.y, e.size, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  // ---- the darkness mask ----------------------------------------------

  let shakeX = 0;
  let shakeY = 0;

  const _p = { x: 0, y: 0 };
  function punch(x, y, r, strength) {
    if (x < -r || x > VW + r || y < -r || y > VH + r) return;
    vctx.save();
    vctx.globalAlpha = strength;
    vctx.translate(x, y);
    vctx.fillStyle = radialGrad(r);
    vctx.fillRect(-r, -r, r * 2, r * 2);
    vctx.restore();
  }

  function punchEllipse(x, y, rx, ry, strength) {
    if (x < -rx || x > VW + rx || y < -ry || y > VH + ry) return;
    vctx.save();
    vctx.globalAlpha = strength;
    vctx.translate(x, y);
    vctx.scale(rx / 100, ry / 100);
    vctx.fillStyle = radialGrad(100);
    vctx.fillRect(-100, -100, 200, 200);
    vctx.restore();
  }

  function drawVeil() {
    const camX = camera.x + shakeX;
    const camY = camera.y + shakeY;
    const p = player;

    vctx.setTransform(RS, 0, 0, RS, 0, 0);
    vctx.globalAlpha = 1;
    vctx.globalCompositeOperation = 'source-over';
    vctx.fillStyle = 'rgba(3,5,10,0.905)';
    vctx.fillRect(0, 0, VW, VH);
    vctx.globalCompositeOperation = 'destination-out';

    // the ember you carry
    const px = p.x + p.w / 2 - camX;
    const py = p.y + p.h * 0.45 - camY;
    punch(px, py, 168 + (p.ember / EMBER_MAX) * 26 + Math.sin(ctxT * 3) * 4, 0.97);
    punch(px + p.facing * 40, py, 90, 0.5);

    // the beam
    if (p.casting) {
      vctx.save();
      vctx.translate(px, py);
      vctx.scale(p.facing, 1);
      vctx.rotate(0.085);
      vctx.globalAlpha = 0.98;
      vctx.drawImage(SPR.beam, 0, -SPR.beam.height / 2);
      vctx.restore();
      // a pool where the beam lands, shaped along the floor
      const footY = py + PH * 0.55;
      punchEllipse(px + p.facing * BEAM_LEN * 0.82, footY + 4, 138, 46, 0.9);
      punchEllipse(px + p.facing * BEAM_LEN * 0.5, footY + 10, 110, 40, 0.5);
      punch(px + p.facing * BEAM_LEN * 0.92, py, 90, 0.5);
    }

    // beacons
    for (let i = 0; i < level.beacons.length; i++) {
      const b = level.beacons[i];
      const bx = b.x - camX;
      const by = b.y - camY;
      if (b.lit) {
        punch(bx, by - 34, 208 + Math.sin(ctxT * 1.6 + b.pulse) * 8, 0.95);
        punch(bx, by - 34, 62, 0.95);
      } else {
        punch(bx, by - 40, 52, 0.55);
      }
    }

    // checkpoint lanterns
    for (let i = 0; i < level.checkpoints.length; i++) {
      const k = level.checkpoints[i];
      if (!k.active) continue;
      punch(k.x - camX, k.y - 40 - camY, 148, 0.8);
    }

    // the eclipse gate
    if (level.goal) {
      punch(level.goal.x - camX, level.goal.y - 120 - camY, 210, 0.85);
    }

    // shards catch the light
    for (let i = 0; i < level.shards.length; i++) {
      const s = level.shards[i];
      if (s.taken) continue;
      const sx = s.x - camX;
      const sy = s.y - camY;
      if (sx < -40 || sx > VW + 40) continue;
      punch(sx, sy, 34, 0.42);
    }

    // enemies keep their eyes
    for (let i = 0; i < level.enemies.length; i++) {
      const e = level.enemies[i];
      if (e.dead) continue;
      const ex = e.x + e.w / 2 - camX;
      const ey = e.y + (e.kind === 'gloam' ? e.h * 0.45 : 5) - camY;
      if (ex < -40 || ex > VW + 40) continue;
      punch(ex, ey, e.kind === 'gloam' ? 20 : 16, 0.75);
    }

    // gates glow when open
    for (let i = 0; i < level.gates.length; i++) {
      const g = level.gates[i];
      if (g.glow > 0.05) punch(g.cx - camX, g.cy - camY, 90, g.glow * 0.6);
    }

    // the sky sits above the silhouette: reveal exactly what is sky, so the
    // shape of the land stays a dark mass with a bright dusk above it
    vctx.beginPath();
    vctx.moveTo(0, 0);
    vctx.lineTo(VW, 0);
    for (let x = VW; x >= -8; x -= 8) {
      const col = Math.max(0, Math.min(level.w - 1, Math.floor((camera.x + x) / TILE)));
      let top = level.h;
      for (let r = 0; r < level.h; r++) {
        const ch = level.rows[r][col];
        if (ch === '#' || ch === '=') { top = r; break; }
      }
      const sy = top * TILE - camY;
      vctx.lineTo(x, clamp(sy, -4, VH + 4));
    }
    vctx.closePath();
    const skyG = vctx.createLinearGradient(0, 0, 0, VH);
    skyG.addColorStop(0, 'rgba(255,255,255,0.98)');
    skyG.addColorStop(0.55, 'rgba(255,255,255,0.90)');
    skyG.addColorStop(0.8, 'rgba(255,255,255,0.78)');
    skyG.addColorStop(1, 'rgba(255,255,255,0.55)');
    vctx.fillStyle = skyG;
    vctx.fill();

    vctx.globalCompositeOperation = 'source-over';

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(veil, 0, 0);
    ctx.restore();
  }

  function drawGlowPass() {
    const p = player;
    const T = THEMES[level.def.theme];
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // a silhouette shadow of the wanderer, so the figure reads in the dark
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.translate(p.x + p.w / 2, p.y + p.h);
    ctx.scale(p.facing * 1.22, 1.22);
    ctx.globalAlpha = 0.92;
    cloakPath(ctx);
    ctx.fillStyle = '#070b13';
    ctx.fill();
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = 'rgba(255,176,102,0.55)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();

    // ember halo
    const ox = p.x + p.w / 2 + p.facing * 8;
    const oy = p.y + p.h * 0.55;
    ctx.globalAlpha = 0.26;
    ctx.drawImage(SPR.warm, ox - 46, oy - 46, 92, 92);
    ctx.globalAlpha = 0.62;
    ctx.drawImage(SPR.warm, ox - 16, oy - 16, 32, 32);

    // beam bloom
    if (p.casting) {
      ctx.save();
      ctx.translate(p.x + p.w / 2 - p.facing * 2, p.y + p.h * 0.42);
      ctx.scale(p.facing, 1);
      ctx.rotate(0.085);
      ctx.globalAlpha = 0.32 + Math.sin(ctxT * 20) * 0.04;
      ctx.drawImage(SPR.beam, 0, -SPR.beam.height / 2);
      ctx.restore();
    }

    // beacons and their rays
    for (let i = 0; i < level.beacons.length; i++) {
      const b = level.beacons[i];
      if (!b.lit) continue;
      const fl = 1 + Math.sin(ctxT * 4 + b.pulse) * 0.06;
      ctx.globalAlpha = 0.24;
      ctx.drawImage(SPR.gold, b.x - 74 * fl, b.y - 52 - 74 * fl, 148 * fl, 148 * fl);
      ctx.globalAlpha = 0.17 + Math.sin(ctxT * 1.3 + b.pulse) * 0.04;
      ctx.save();
      ctx.translate(b.x, b.y - 38);
      ctx.rotate(Math.sin(ctxT * 0.4 + i) * 0.05);
      ctx.drawImage(SPR.rays, -210, -560, 420, 600);
      ctx.restore();
    }

    // checkpoints + goal
    for (let i = 0; i < level.checkpoints.length; i++) {
      const k = level.checkpoints[i];
      if (!k.active) continue;
      ctx.globalAlpha = 0.35;
      ctx.drawImage(SPR.gold, k.x - 40, k.y - 82, 80, 80);
    }
    if (level.goal) {
      const g = level.goal;
      ctx.globalAlpha = 0.32 + Math.sin(ctxT * 2) * 0.06;
      ctx.drawImage(SPR.gold, g.x - 110, g.y - 250, 220, 220);
    }

    // lit shards
    for (let i = 0; i < level.shards.length; i++) {
      const s = level.shards[i];
      if (s.taken) continue;
      const l = clamp(lightAt(s.x, s.y) * 1.3, 0, 1);
      if (l < 0.15) continue;
      ctx.globalAlpha = 0.25 + l * 0.4;
      ctx.drawImage(SPR.cool, s.x - 22, s.y - 22, 44, 44);
    }

    // enemy eyes
    for (let i = 0; i < level.enemies.length; i++) {
      const e = level.enemies[i];
      if (e.dead) continue;
      const ex = e.x + e.w / 2;
      const ey = e.y + (e.kind === 'gloam' ? e.h * 0.45 : 6);
      if (ex < camera.x - 40 || ex > camera.x + VW + 40) continue;
      ctx.globalAlpha = e.kind === 'gloam' ? 0.4 : (e.alert > 0.4 ? 0.65 : 0.3);
      ctx.drawImage(e.kind === 'gloam' ? SPR.violet : (e.alert > 0.4 ? SPR.red : SPR.warm), ex - 14, ey - 14, 28, 28);
    }

    // water keeps a moonlit sheen even in the dark
    if (level.def.theme === 'cavern') {
      const c0 = Math.max(0, Math.floor(camera.x / TILE));
      const c1 = Math.min(level.w - 1, Math.ceil((camera.x + VW) / TILE));
      const r0 = Math.max(0, Math.floor(camera.y / TILE));
      const r1 = Math.min(level.h - 1, Math.ceil((camera.y + VH) / TILE));
      ctx.globalAlpha = 0.10;
      ctx.fillStyle = '#7ff0e2';
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          if (level.rows[r][c] !== '~') continue;
          const above = r > 0 ? level.rows[r - 1][c] : '.';
          if (above === '~') continue;
          const wob = Math.sin(ctxT * 2 + c * 0.7) * 1.5;
          ctx.fillRect(c * TILE, r * TILE + wob, TILE, 1.6);
        }
      }
      ctx.globalAlpha = 1;
    }

    // a faint warning glint on spikes, even in the dark
    for (let i = 0; i < level.hazards.length; i++) {
      const hz = level.hazards[i];
      if (hz.x < camera.x - 40 || hz.x > camera.x + VW + 40) continue;
      const pulse = 0.35 + Math.sin(ctxT * 2.2 + i) * 0.2;
      ctx.globalAlpha = 0.16 * pulse;
      ctx.drawImage(SPR.red, hz.x - 14, hz.y - 12, hz.w + 28, 30);
    }

    // tide crest glow
    if (level.def.theme === 'eclipse' && tideY - camera.y < VH + 60) {
      ctx.globalAlpha = 0.10;
      ctx.drawImage(SPR.red, camera.x - 100, tideY - 60, VW + 200, 80);
    }

    ctx.restore();
  }

  function drawRims() {
    const T = THEMES[level.def.theme];
    const c0 = Math.max(0, Math.floor(camera.x / TILE) - 1);
    const c1 = Math.min(level.w - 1, Math.ceil((camera.x + VW) / TILE) + 1);
    const r0 = Math.max(0, Math.floor(camera.y / TILE) - 1);
    const r1 = Math.min(level.h - 1, Math.ceil((camera.y + VH) / TILE) + 1);
    ctx.save();
    // faint mass so the shape of the ground is always readable:
    // bright crust at the surface, falling away into the dark
    ctx.fillStyle = T.rim;
    const D = level.depth;
    if (D) {
      for (let d = 0; d <= 3; d++) {
        ctx.globalAlpha = d === 0 ? 0.13 : d === 1 ? 0.075 : d === 2 ? 0.045 : 0.025;
        for (let r = r0; r <= r1; r++) {
          for (let c = c0; c <= c1; c++) {
            if (D[r * level.w + c] !== d) continue;
            ctx.fillRect(c * TILE, r * TILE, TILE, TILE);
          }
        }
      }
      ctx.globalAlpha = 1;
    }
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const ch = level.rows[r][c];
        if (ch !== '#' && ch !== '=') continue;
        const above = r > 0 ? level.rows[r - 1][c] : '.';
        if (above !== '#' && above !== '=' && above !== '~') {
          ctx.fillRect(c * TILE, r * TILE, TILE, 2.4);
        }
      }
    }
    // water keeps a faint moonlit surface
    if (level.def.theme === 'cavern') {
      ctx.fillStyle = 'rgba(150,240,235,0.16)';
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          if (level.rows[r][c] !== '~') continue;
          const above = r > 0 ? level.rows[r - 1][c] : '.';
          if (above !== '~') ctx.fillRect(c * TILE, r * TILE, TILE, 1.5);
        }
      }
    }
    ctx.restore();
  }

  function drawForeground() {
    if (!backdrop || !backdrop.fore) return;
    const off = ((camera.x * 1.22) % VW + VW) % VW;
    ctx.drawImage(backdrop.fore, -off, 0);
    ctx.drawImage(backdrop.fore, VW - off, 0);
  }

  function drawPost() {
    ctx.drawImage(SPR.vignette, 0, 0, VW, VH);
    if (!Save.calm()) {
      const g = SPR.grain;
      const ox = (Math.random() * (g.width - VW - 1)) | 0;
      const oy = (Math.random() * (g.height - VH - 1)) | 0;
      ctx.save();
      ctx.globalAlpha = 0.30;
      ctx.drawImage(g, ox, oy, VW, VH, 0, 0, VW, VH);
      ctx.restore();
    }
    if (hitFlash > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = hitFlash * 0.35;
      ctx.fillStyle = '#ff4a5a';
      ctx.fillRect(0, 0, VW, VH);
      ctx.restore();
    }
  }

  function draw() {
    window.__drawCount = (window.__drawCount || 0) + 1;
    ctx.setTransform(RS, 0, 0, RS, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    if (!level) return;

    const s = camera.shake;
    shakeX = s > 0 ? Math.sin(ctxT * 63) * s * 0.7 + Math.sin(ctxT * 37) * s * 0.3 : 0;
    shakeY = s > 0 ? Math.cos(ctxT * 51) * s * 0.55 : 0;

    drawSky();

    const camX = Math.round(camera.x + shakeX);
    const camY = Math.round(camera.y + shakeY);

    ctx.save();
    ctx.translate(-camX, -camY);
    drawWater();
    drawTerrain();
    drawHazards();
    drawGates();
    drawShards();
    drawBeacons();
    drawCheckpoints();
    drawGoal();
    drawEnemies();
    if (state !== 'dead' || player.deadT > 0.2) drawPlayer();
    drawParticles(false);
    drawTide();
    ctx.restore();

    drawVeil();

    ctx.save();
    ctx.translate(-camX, -camY);
    drawRims();
    drawGlowPass();
    drawParticles(true);
    drawAmbient();
    ctx.restore();

    drawForeground();
    drawPost();

    if (state === 'title') drawTitleScreen();
    else {
      if (state === 'playing' || state === 'intro' || state === 'dead' || state === 'paused') drawHud();
      if (state === 'intro') drawIntroCard();
      if (state === 'paused') drawPauseScreen();
      if (state === 'results') drawResultsScreen();
      if (state === 'gameover') drawGameOverScreen();
      if (state === 'win') drawWinScreen();
      if (state === 'select') drawSelectScreen();
      if (state === 'settings') drawSettingsScreen();
      if (state === 'dead') drawDeathTint();
    }
    drawTouchUi();
  }

  function drawDeathTint() {
    const a = clamp(stateT / 1.5, 0, 1);
    ctx.fillStyle = `rgba(40,4,10,${0.25 * a})`;
    ctx.fillRect(0, 0, VW, VH);
  }

  // =====================================================================
  // 7. HUD, menus, screens
  // =====================================================================

  const ACCENT = '#ffb066';
  const ACCENT2 = '#9fe8ff';
  const INK = '#eaf0fa';
  const MUTED = '#93a4c0';

  function fmt(t) {
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1);
  }

  function rankFor(sec, shards, deathCount) {
    const score = sec + deathCount * 6 - shards * 1.5;
    if (score <= level.def.ranks[0]) return 'S';
    if (score <= level.def.ranks[1]) return 'A';
    if (score <= level.def.ranks[2]) return 'B';
    return 'C';
  }

  function groundYAt(px) {
    const c = Math.floor(px / TILE);
    for (let r = 0; r < level.h; r++) {
      if (solidAt(c, r)) return r * TILE;
    }
    return level.spawn.y;
  }

  function button(id, label, x, y, w, h, kind, sub) {
    uiButtons.push({ id, label, x, y, w, h, kind: kind || 'ghost', sub });
  }

  function drawButton(b) {
    const focused = uiButtons[uiFocus] === b;
    const hover = input.pointerX >= b.x && input.pointerX <= b.x + b.w &&
      input.pointerY >= b.y && input.pointerY <= b.y + b.h;
    const isPrimary = b.kind === 'primary';

    ctx.save();
    if (isPrimary) {
      const g = ctx.createLinearGradient(b.x, b.y, b.x, b.y + b.h);
      g.addColorStop(0, '#ffc182');
      g.addColorStop(1, '#ff9254');
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = focused || hover ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.055)';
    }
    roundRect(ctx, b.x, b.y, b.w, b.h, 8);
    ctx.fill();

    if (!isPrimary) {
      ctx.strokeStyle = focused ? 'rgba(255,196,130,0.75)' : 'rgba(255,255,255,0.12)';
      ctx.lineWidth = focused ? 1.6 : 1;
      roundRect(ctx, b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1, 8);
      ctx.stroke();
    } else if (focused) {
      ctx.strokeStyle = 'rgba(255,240,220,0.9)';
      ctx.lineWidth = 1.6;
      roundRect(ctx, b.x - 2, b.y - 2, b.w + 4, b.h + 4, 10);
      ctx.stroke();
    }

    if (focused && !Save.calm()) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.10;
      ctx.fillStyle = ACCENT;
      roundRect(ctx, b.x - 6, b.y - 6, b.w + 12, b.h + 12, 12);
      ctx.fill();
      ctx.restore();
    }

    const labelY = b.sub ? b.y + b.h / 2 - 7 : b.y + b.h / 2 + 1;
    txt(b.label, b.x + 18, labelY, isPrimary ? 16 : 14, isPrimary ? '#1a1008' : INK, 'left', 700, '1.5px');
    if (b.sub) txt(b.sub, b.x + 18, b.y + b.h / 2 + 11, 11, isPrimary ? 'rgba(26,16,8,0.65)' : MUTED, 'left', 500);
    ctx.restore();
  }

  function menuPanel(x, y, w, h, alpha) {
    ctx.fillStyle = `rgba(6,9,17,${alpha === undefined ? 0.9 : alpha})`;
    roundRect(ctx, x, y, w, h, 14);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    roundRect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 14);
    ctx.stroke();
  }

  function screenWash(a) {
    ctx.fillStyle = `rgba(3,5,10,${a})`;
    ctx.fillRect(0, 0, VW, VH);
  }

  // ---- HUD -------------------------------------------------------------

  let hudHintT = 0;

  function drawHud() {
    const p = player;
    const T = THEMES[level.def.theme];

    // top scrim
    const scrim = ctx.createLinearGradient(0, 0, 0, 110);
    scrim.addColorStop(0, 'rgba(3,5,10,0.72)');
    scrim.addColorStop(1, 'rgba(3,5,10,0)');
    ctx.fillStyle = scrim;
    ctx.fillRect(0, 0, VW, 110);

    // level tag
    txt(level.def.subtitle.toUpperCase(), 24, 24, 10.5, MUTED, 'left', 600, '2.4px');

    // ember bar
    const bx = 24;
    const by = 40;
    const bw = 172;
    const bh = 9;
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    roundRect(ctx, bx, by, bw, bh, 4.5);
    ctx.fill();
    const frac = clamp(p.ember / EMBER_MAX, 0, 1);
    if (frac > 0.005) {
      const eg = ctx.createLinearGradient(bx, 0, bx + bw, 0);
      eg.addColorStop(0, '#ff8a5c');
      eg.addColorStop(0.6, '#ffc48a');
      eg.addColorStop(1, '#fff0d0');
      ctx.fillStyle = eg;
      roundRect(ctx, bx, by, Math.max(2, bw * frac), bh, 4.5);
      ctx.fill();
      if (!Save.calm()) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.22 + Math.sin(ctxT * 6) * 0.05;
        roundRect(ctx, bx, by, bw * frac, bh, 4.5);
        ctx.fill();
        ctx.restore();
      }
    }
    if (frac < 0.22) {
      ctx.save();
      ctx.globalAlpha = 0.35 + Math.sin(ctxT * 7) * 0.25;
      ctx.fillStyle = '#ff6a5a';
      roundRect(ctx, bx, by, Math.max(2, bw * frac), bh, 4.5);
      ctx.fill();
      ctx.restore();
    }
    // flame mark
    ctx.fillStyle = frac > 0.02 ? ACCENT : 'rgba(255,255,255,0.18)';
    ctx.beginPath();
    ctx.moveTo(15, by + 13);
    ctx.quadraticCurveTo(9, by + 6, 14, by - 1);
    ctx.quadraticCurveTo(17, by + 4, 20, by - 4);
    ctx.quadraticCurveTo(23, by + 5, 15, by + 13);
    ctx.fill();

    // shards
    const sx = 24;
    const sy = 66;
    ctx.fillStyle = shardsTaken > 0 ? ACCENT2 : 'rgba(159,232,255,0.45)';
    ctx.beginPath();
    ctx.moveTo(sx + 4, sy - 6);
    ctx.lineTo(sx + 9, sy + 1);
    ctx.lineTo(sx + 4, sy + 7);
    ctx.lineTo(sx - 1, sy + 1);
    ctx.closePath();
    ctx.fill();
    txt(shardsTaken + ' / ' + level.totalShards, sx + 16, sy + 1, 12, INK, 'left', 600);

    // lives
    for (let i = 0; i < 3; i++) {
      const lx = sx + 96 + i * 18;
      ctx.globalAlpha = i < lives ? 1 : 0.18;
      ctx.fillStyle = ACCENT;
      ctx.beginPath();
      ctx.arc(lx, sy, 3.4, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // time
    txt(fmt(levelTime), VW - 78, 30, 17, INK, 'right', 600, '0.6px');

    // pause button
    const pb = { x: VW - 62, y: 16, w: 42, h: 42 };
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    roundRect(ctx, pb.x, pb.y, pb.w, pb.h, 10);
    ctx.fill();
    ctx.fillStyle = 'rgba(234,240,250,0.85)';
    ctx.fillRect(pb.x + 15, pb.y + 13, 4, 16);
    ctx.fillRect(pb.x + 23, pb.y + 13, 4, 16);

    // toasts
    const showToasts = state === 'playing' || state === 'intro' || state === 'dead';
    for (let i = 0; showToasts && i < toasts.length; i++) {
      const t = toasts[i];
      const a = Math.min(1, t.t / 0.25) * Math.min(1, (t.life - t.t) / 0.5);
      ctx.save();
      ctx.globalAlpha = clamp(a, 0, 1);
      const y = VH - 96 - i * 28;
      const w = ctx.measureText ? 0 : 0;
      ctx.font = '600 13px ui-sans-serif, system-ui, sans-serif';
      const tw = ctx.measureText(t.text).width;
      ctx.fillStyle = 'rgba(5,8,14,0.72)';
      roundRect(ctx, VW / 2 - tw / 2 - 14, y - 12, tw + 28, 24, 12);
      ctx.fill();
      txt(t.text, VW / 2, y + 1, 13, '#f2e6d6', 'center', 600, '0.4px');
      ctx.restore();
    }

    // first-level control hint, fading away
    if (levelIndex === 0 && levelTime < 14 && hudHintT < 1) {
      const a = clamp(Math.min(levelTime / 1.5, (14 - levelTime) / 2), 0, 1);
      ctx.save();
      ctx.globalAlpha = a * 0.9;
      txt('A D  move      SPACE  jump      SHIFT  light', VW / 2, VH - 30, 12, MUTED, 'center', 500, '1.2px');
      ctx.restore();
    }
  }

  // ---- touch controls --------------------------------------------------

  function drawTouchUi() {
    if (!isTouch) return;
    if (state !== 'playing' && state !== 'intro') return;
    const jb = JUMP_BTN;
    const lb = LIGHT_BTN;

    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(jb.x, jb.y, jb.r, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = input.jumpIds.size ? 'rgba(255,176,102,0.42)' : 'rgba(255,255,255,0.10)';
    ctx.beginPath();
    ctx.arc(jb.x, jb.y, jb.r - 2, 0, TAU);
    ctx.fill();
    txt('JUMP', jb.x, jb.y + 1, 13, 'rgba(255,255,255,0.8)', 'center', 700, '1.5px');

    ctx.strokeStyle = 'rgba(255,214,150,0.5)';
    ctx.beginPath();
    ctx.arc(lb.x, lb.y, lb.r, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = input.lightIds.size ? 'rgba(255,176,102,0.45)' : 'rgba(255,176,102,0.14)';
    ctx.beginPath();
    ctx.arc(lb.x, lb.y, lb.r - 2, 0, TAU);
    ctx.fill();
    ctx.fillStyle = input.lightIds.size ? '#fff6e2' : ACCENT;
    ctx.beginPath();
    ctx.moveTo(lb.x, lb.y - 13);
    ctx.quadraticCurveTo(lb.x + 9, lb.y - 2, lb.x, lb.y + 10);
    ctx.quadraticCurveTo(lb.x - 9, lb.y - 2, lb.x, lb.y - 13);
    ctx.fill();

    if (input.stick.active) {
      ctx.globalAlpha = 0.85;
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(input.stick.ox, input.stick.oy, 62, 0, TAU);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,176,102,0.30)';
      ctx.beginPath();
      ctx.arc(input.stick.x, input.stick.y, 24, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,214,150,0.5)';
      ctx.beginPath();
      ctx.arc(input.stick.x, input.stick.y, 24, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---- title -----------------------------------------------------------

  function drawTitleScreen() {
    // legibility wash on the left
    const g = ctx.createLinearGradient(0, 0, VW * 0.72, 0);
    g.addColorStop(0, 'rgba(3,5,10,0.92)');
    g.addColorStop(0.55, 'rgba(3,5,10,0.55)');
    g.addColorStop(1, 'rgba(3,5,10,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, VW, VH);

    const pul = 1 + Math.sin(ctxT * 1.2) * 0.006;
    ctx.save();
    ctx.translate(72, 0);
    ctx.scale(pul, pul);
    txt('SKYBOUND', 0, 138, 62, '#f4f7ff', 'left', 800, '8px');
    ctx.restore();

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.35;
    ctx.drawImage(SPR.warm, 60, 158, 320, 40);
    ctx.restore();

    txt('E C L I P S E', 74, 194, 22, ACCENT, 'left', 600, '0px');
    ctx.fillStyle = 'rgba(255,176,102,0.4)';
    ctx.fillRect(74, 214, 168, 1);
    txt('carry the ember · hold back the dark', 74, 236, 13, MUTED, 'left', 500, '0.4px');

    uiButtons.length = 0;
    button('play', 'BEGIN', 72, 288, 236, 54, 'primary');
    button('levels', 'LEVELS', 72, 354, 236, 46);
    button('options', 'OPTIONS', 72, 408, 236, 46);

    for (let i = 0; i < uiButtons.length; i++) drawButton(uiButtons[i]);

    const best = Save.best.reduce((a, b) => (a === 0 ? b : b === 0 ? a : Math.min(a, b)), 0);
    if (best > 0) txt('best time  ' + fmt(best), 74, 482, 12, MUTED, 'left', 500, '1px');

    if (isTouch) {
      txt('drag the left half to move  ·  tap right to jump  ·  hold the flame to cast', 74, 512, 10.5, 'rgba(147,164,192,0.8)', 'left', 500, '0.5px');
    } else {
      txt('A D / ← →  move    SPACE  jump    SHIFT or L  light    ESC  pause    M  mute', 74, 512, 10.5, 'rgba(147,164,192,0.75)', 'left', 500, '0.6px');
    }


  }

  // ---- intro card ------------------------------------------------------

  function drawIntroCard() {
    const t = introT;
    const a = clamp(Math.min((2.6 - t) / 0.5, t / 0.6), 0, 1);
    ctx.save();
    ctx.globalAlpha = a;
    screenWash(0.30 * a);
    const cx = VW / 2;
    // soft bed so the card reads over a bright horizon
    const bed = ctx.createRadialGradient(cx, 262, 40, cx, 262, 400);
    bed.addColorStop(0, 'rgba(4,6,12,0.78)');
    bed.addColorStop(0.55, 'rgba(4,6,12,0.5)');
    bed.addColorStop(1, 'rgba(4,6,12,0)');
    ctx.fillStyle = bed;
    ctx.fillRect(cx - 440, 100, 880, 340);
    txt(level.def.subtitle.split('·')[0].trim(), cx, 206, 15, ACCENT, 'center', 700, '6px');
    txt(level.def.name.toUpperCase(), cx, 248, 34, INK, 'center', 800, '4px');
    ctx.fillStyle = 'rgba(255,176,102,0.5)';
    ctx.fillRect(cx - 46, 274, 92, 1);
    txt(level.def.intro, cx, 300, 14, MUTED, 'center', 500, '0.2px');
    txt('press jump to begin', cx, 340, 11, 'rgba(147,164,192,0.55)', 'center', 500, '1.4px');
    ctx.restore();
  }

  // ---- pause -----------------------------------------------------------

  function drawPauseScreen() {
    screenWash(0.55);
    menuPanel(74, 70, 812, 400, 0.92);
    txt('PAUSED', 112, 120, 30, INK, 'left', 800, '4px');
    txt(level.def.name.toUpperCase(), 112, 146, 11, MUTED, 'left', 600, '2.6px');

    uiButtons.length = 0;
    button('resume', 'RESUME', 112, 186, 300, 50, 'primary');
    button('restart', 'RESTART LEVEL', 112, 248, 300, 44);
    button('levels', 'LEVEL SELECT', 112, 300, 300, 44);
    button('options', 'OPTIONS', 112, 352, 300, 44);
    button('title', 'LEAVE TO TITLE', 112, 404, 300, 40);
    for (let i = 0; i < uiButtons.length; i++) drawButton(uiButtons[i]);

    // controls column
    const x = 470;
    txt('CONTROLS', x, 186, 11, ACCENT, 'left', 700, '2.6px');
    const rows = [
      ['A / D  or  ← →', 'move'],
      ['SPACE / W', 'jump'],
      ['SHIFT  or  L', 'cast light'],
      ['R', 'restart level'],
      ['ESC', 'pause'],
      ['M', 'mute'],
    ];
    for (let i = 0; i < rows.length; i++) {
      txt(rows[i][0], x, 214 + i * 25, 12, INK, 'left', 600);
      txt(rows[i][1], x + 200, 214 + i * 25, 12, MUTED, 'right', 500);
    }
    txt('The ember drains while you cast.', x, 390, 12, MUTED, 'left', 500);
    txt('Beacons refill it — and light the way.', x, 410, 12, MUTED, 'left', 500);
  }

  // ---- results ---------------------------------------------------------

  function drawResultsScreen() {
    screenWash(0.5);
    menuPanel(180, 48, 600, 444, 0.94);
    const r = results || { time: 0, shards: 0, total: 0, deaths: 0, rank: 'C', best: 0, newBest: false };

    txt('LEVEL CLEAR', VW / 2, 90, 11, ACCENT, 'center', 700, '4px');
    txt(level.def.name.toUpperCase(), VW / 2, 122, 26, INK, 'center', 800, '2px');

    const rankColor = r.rank === 'S' ? '#ffd76b' : r.rank === 'A' ? '#9fe8ff' : r.rank === 'B' ? '#a8f4c0' : '#b8c4d8';
    ctx.save();
    ctx.strokeStyle = rankColor;
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(270, 210, 44, 0, TAU);
    ctx.stroke();
    ctx.restore();
    txt(r.rank, 270, 212, 46, rankColor, 'center', 800);
    txt('RANK', 270, 272, 9, MUTED, 'center', 700, '3px');

    const rows = [
      ['TIME', fmt(r.time)],
      ['SHARDS', r.shards + ' / ' + r.total],
      ['DEATHS', String(r.deaths)],
      ['BEST', r.best > 0 ? fmt(r.best) : '—'],
    ];
    for (let i = 0; i < rows.length; i++) {
      const y = 182 + i * 34;
      txt(rows[i][0], 370, y, 10.5, MUTED, 'left', 700, '2.4px');
      txt(rows[i][1], 600, y, 18, INK, 'right', 600);
    }
    if (r.newBest) {
      ctx.save();
      ctx.globalAlpha = 0.6 + Math.sin(ctxT * 4) * 0.3;
      txt('NEW BEST', 370, 330, 10.5, rankColor, 'left', 700, '2.4px');
      ctx.restore();
    }

    uiButtons.length = 0;
    if (levelIndex < 2) {
      button('next', 'NEXT LEVEL', 230, 372, 236, 48, 'primary');
    } else {
      button('finish', 'FINISH', 230, 372, 236, 48, 'primary');
    }
    button('retry', 'RETRY', 478, 372, 110, 48);
    button('levels', 'LEVELS', 598, 372, 90, 48);
    for (let i = 0; i < uiButtons.length; i++) drawButton(uiButtons[i]);
  }

  // ---- game over -------------------------------------------------------

  function drawGameOverScreen() {
    screenWash(0.62);
    menuPanel(230, 96, 500, 350, 0.94);
    txt('THE EMBER WENT OUT', VW / 2, 152, 24, '#ff9a8a', 'center', 800, '2px');
    txt(level.def.name.toUpperCase(), VW / 2, 184, 11, MUTED, 'center', 600, '2.4px');
    txt('shards  ' + shardsTaken + ' / ' + level.totalShards + '     deaths  ' + deaths, VW / 2, 226, 14, INK, 'center', 500);

    uiButtons.length = 0;
    button('retry', 'TRY AGAIN', 330, 268, 300, 50, 'primary');
    button('levels', 'LEVEL SELECT', 330, 330, 300, 44);
    button('title', 'LEAVE TO TITLE', 330, 382, 300, 40);
    for (let i = 0; i < uiButtons.length; i++) drawButton(uiButtons[i]);
  }

  // ---- win -------------------------------------------------------------

  function drawWinScreen() {
    screenWash(0.66);
    const g = ctx.createRadialGradient(VW / 2, 240, 20, VW / 2, 240, 380);
    g.addColorStop(0, 'rgba(255,176,102,0.16)');
    g.addColorStop(1, 'rgba(255,176,102,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, VW, VH);

    txt('THE SKY IS YOURS', VW / 2, 168, 34, '#fff3dc', 'center', 800, '5px');
    txt('three beacons, three horizons, one ember', VW / 2, 206, 13, MUTED, 'center', 500, '0.6px');

    const totalShards = Save.shards.reduce((a, b) => a + b, 0);
    let totalTime = runTime;
    if (!totalTime) {
      for (let i = 0; i < 3; i++) totalTime += Save.best[i] || 0;
    }
    const parts2 = [
      ['TOTAL TIME', fmt(totalTime)],
      ['SHARDS', String(totalShards)],
    ];
    for (let i = 0; i < parts2.length; i++) {
      const x = VW / 2 - 110 + i * 220;
      txt(parts2[i][0], x, 282, 10, MUTED, 'center', 700, '2.4px');
      txt(parts2[i][1], x, 310, 24, INK, 'center', 700);
    }

    uiButtons.length = 0;
    button('title', 'BACK TO TITLE', VW / 2 - 130, 372, 260, 48, 'primary');
    for (let i = 0; i < uiButtons.length; i++) drawButton(uiButtons[i]);
  }

  // ---- level select ----------------------------------------------------

  function drawSelectScreen() {
    screenWash(0.66);
    txt('LEVELS', 72, 76, 26, INK, 'left', 800, '5px');
    txt('one ember, three horizons', 72, 100, 12, MUTED, 'left', 500, '0.4px');

    uiButtons.length = 0;
    for (let i = 0; i < 3; i++) {
      const def = LEVELS[i];
      const x = 72 + i * 282;
      const y = 138;
      const w = 254;
      const h = 268;
      const locked = i > Save.unlocked;
      const focusedBtn = uiButtons.length && uiButtons[uiFocus] && uiButtons[uiFocus].id === 'lv' + i;
      const focused = (input.pointerX >= x && input.pointerX <= x + w && input.pointerY >= y && input.pointerY <= y + h) || focusedBtn;

      ctx.save();
      ctx.globalAlpha = locked ? 0.5 : 1;
      ctx.fillStyle = focused && !locked ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.045)';
      roundRect(ctx, x, y, w, h, 12);
      ctx.fill();
      ctx.strokeStyle = focused && !locked ? 'rgba(255,196,130,0.85)' : 'rgba(255,255,255,0.10)';
      ctx.lineWidth = focused && !locked ? 1.8 : 1;
      roundRect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 12);
      ctx.stroke();

      const numeral = ['I', 'II', 'III'][i];
      txt(numeral, x + 22, y + 54, 34, locked ? MUTED : ACCENT, 'left', 800, '2px');
      txt(def.name.toUpperCase(), x + 22, y + 96, 14, locked ? MUTED : INK, 'left', 700, '0.8px');
      txt(def.subtitle.split('·')[1].trim().toUpperCase(), x + 22, y + 116, 9.5, MUTED, 'left', 600, '2px');

      if (locked) {
        // padlock
        ctx.strokeStyle = MUTED;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x + w / 2, y + 178, 9, Math.PI, 0);
        ctx.stroke();
        ctx.fillStyle = MUTED;
        ctx.fillRect(x + w / 2 - 12, y + 178, 24, 18);
        txt('CLEAR LEVEL ' + (i === 1 ? 'I' : 'II'), x + w / 2, y + 216, 9.5, MUTED, 'center', 600, '1.6px');
      } else {
        const bt = Save.best[i];
        txt('BEST', x + 22, y + 168, 9.5, MUTED, 'left', 700, '2px');
        txt(bt > 0 ? fmt(bt) : '—', x + 22, y + 188, 20, INK, 'left', 600);
        txt('SHARDS', x + 22, y + 220, 9.5, MUTED, 'left', 700, '2px');
        txt(Save.shards[i] + ' / ' + countShards(i), x + 22, y + 240, 14, ACCENT2, 'left', 600);
        button('lv' + i, '', x, y, w, h, 'invisible');
      }
      ctx.restore();
    }

    button('back', 'BACK', 72, 440, 150, 44);
    drawSelectButtons();
  }

  function drawSelectButtons() {
    for (let i = 0; i < uiButtons.length; i++) {
      const b = uiButtons[i];
      if (b.kind === 'invisible') continue;
      drawButton(b);
    }
  }

  function countShards(i) {
    const rows = LEVELS[i].rows;
    let n = 0;
    for (let r = 0; r < rows.length; r++) for (let c = 0; c < rows[r].length; c++) if (rows[r][c] === 'C') n++;
    return n;
  }

  // ---- settings --------------------------------------------------------

  let settingsFrom = 'title';
  let confirmReset = false;

  function drawSettingsScreen() {
    screenWash(0.6);
    menuPanel(230, 84, 500, 372, 0.94);
    txt('OPTIONS', VW / 2, 128, 24, INK, 'center', 800, '4px');

    const rows = [
      ['SOUND', Save.muted ? 'OFF' : 'ON', 'mute'],
      ['MOTION', Save.motion === 'auto' ? 'FOLLOW SYSTEM' : Save.motion.toUpperCase(), 'motion'],
    ];
    uiButtons.length = 0;
    for (let i = 0; i < rows.length; i++) {
      const y = 178 + i * 62;
      txt(rows[i][0], 280, y + 24, 11, MUTED, 'left', 700, '2.4px');
      button(rows[i][2], rows[i][1], 470, y, 200, 46);
    }
    txt('reduce motion calms shake, grain and slow-motion', 280, 300, 10.5, MUTED, 'left', 500);

    txt('PROGRESS', 280, 336, 11, MUTED, 'left', 700, '2.4px');
    button('reset', confirmReset ? 'TAP AGAIN TO ERASE' : 'ERASE ALL PROGRESS', 280, 350, 390, 42,
      confirmReset ? 'primary' : 'ghost');

    button('back', 'BACK', 280, 406, 150, 40);
    for (let i = 0; i < uiButtons.length; i++) drawButton(uiButtons[i]);
  }

  // =====================================================================
  // 8. flow, loop, boot
  // =====================================================================

  function bootTitle() {
    levelIndex = 0;
    level = parseLevel(0);
    buildTerrain(level);
    backdrop = buildBackdrop(level.def.theme);
    resetPlayer();
    lives = 3;
    deaths = 0;
    shardsTaken = 0;
    levelTime = 0;
    particlesReset();
    toasts.length = 0;
    tideOn = false;
    tideY = (level.h + 2) * TILE;
    slowT = 0;
    hitFlash = 0;
    camera.shake = 0;
    camera.x = 0;
    camera.y = Math.max(0, (level.h * TILE - VH) / 2);
    titleT = 0;
    state = 'title';
    stateT = 0;
    uiFocus = 0;
    makeAmbient();
    SkyAudio.setMood({ playing: true, level: 0, intensity: 0.32, near: 0.15, tide: 0 });
    SkyAudio.cast(false);
  }

  function updateTitle(dt) {
    titleT += dt;
    const span = Math.max(0, level.w * TILE - VW);
    const period = 24;
    const ph = (titleT % (period * 2)) / period;
    const tri = ph < 1 ? ph : 2 - ph;
    const ease = tri * tri * (3 - 2 * tri);
    titleCam = ease * span * 0.52;
    camera.x = titleCam;
    camera.y = Math.max(0, level.h * TILE - VH) * 0.5;

    const px = titleCam + VW * 0.58;
    const gy = groundYAt(px);
    player.x = px - PW / 2;
    player.y = lerp(player.y, gy - PH, Math.min(1, dt * 3.5));
    player.vx = 60;
    player.grounded = true;
    player.facing = 1;
    player.ember = EMBER_MAX;
    player.casting = (titleT % 11) > 8.2;

    for (let i = 0; i < level.beacons.length; i++) {
      const b = level.beacons[i];
      if (Math.abs(b.x - (px + 160)) < 520) b.lit = true;
    }
  }

  function startRun(index) {
    runTime = 0;
    startLevel(index);
  }

  function pauseGame() {
    if (state === 'playing' || state === 'intro') {
      state = 'paused';
      stateT = 0;
      uiFocus = 0;
      input.jumpQueued = false;
      SkyAudio.cast(false);
      SkyAudio.play('click');
    }
  }

  function resumeGame() {
    if (state === 'paused') {
      state = 'playing';
      uiFocus = 0;
      SkyAudio.play('click');
    }
  }

  function restartLevel() {
    if (state === 'paused' || state === 'results' || state === 'gameover' || state === 'playing') {
      const keep = runTime;
      startLevel(levelIndex);
      runTime = keep;
    }
  }

  function toggleMute() {
    Save.muted = !Save.muted;
    Save.save();
    SkyAudio.setMuted(Save.muted);
    SkyAudio.play('click');
    toast(Save.muted ? 'Sound off' : 'Sound on', 1.6);
  }

  function clearLevel() {
    if (state !== 'playing') return;
    state = 'results';
    stateT = 0;
    uiFocus = 0;
    runTime += levelTime;
    const t = levelTime;
    const rank = rankFor(t, shardsTaken, deaths);
    const prev = Save.best[levelIndex];
    const newBest = prev === 0 || t < prev;
    results = {
      time: t,
      shards: shardsTaken,
      total: level.totalShards,
      deaths,
      rank,
      best: newBest ? t : prev,
      newBest,
    };
    if (newBest) Save.best[levelIndex] = t;
    Save.shards[levelIndex] = Math.max(Save.shards[levelIndex], shardsTaken);
    Save.deaths[levelIndex] = deaths;
    Save.unlocked = Math.max(Save.unlocked, Math.min(2, levelIndex + 1));
    Save.save();
    SkyAudio.cast(false);
    SkyAudio.setMood({ playing: false });
    SkyAudio.play('clear');
    shake(5);
    emit(level.goal.x, level.goal.y - 90, 34, '#ffe0b0', 240, 1.4, 3.4, { add: true, grav: -40, jitter: 14 });
  }

  function goTitle() {
    bootTitle();
  }

  function activate(id) {
    SkyAudio.play('click');
    if (id === 'play') { startRun(0); return; }
    if (id === 'levels') { state = 'select'; uiFocus = 0; return; }
    if (id === 'options') { settingsFrom = state; state = 'settings'; uiFocus = 0; confirmReset = false; return; }
    if (id === 'back') {
      confirmReset = false;
      if (settingsFrom === 'paused') { state = 'paused'; uiFocus = 0; }
      else if (settingsFrom === 'select') { state = 'select'; uiFocus = 0; }
      else { state = 'title'; uiFocus = 0; }
      return;
    }
    if (id === 'resume') { resumeGame(); return; }
    if (id === 'restart') { restartLevel(); return; }
    if (id === 'title') { goTitle(); return; }
    if (id === 'options') { return; }
    if (id === 'mute') { toggleMute(); return; }
    if (id === 'motion') {
      Save.motion = Save.motion === 'auto' ? 'full' : Save.motion === 'full' ? 'calm' : 'auto';
      Save.save();
      toast('Motion: ' + (Save.motion === 'auto' ? 'follow system' : Save.motion), 1.8);
      return;
    }
    if (id === 'reset') {
      if (!confirmReset) { confirmReset = true; return; }
      Save.unlocked = 0;
      Save.best = [0, 0, 0];
      Save.shards = [0, 0, 0];
      Save.deaths = [0, 0, 0];
      Save.seen = {};
      Save.save();
      confirmReset = false;
      toast('Progress erased', 2.2);
      return;
    }
    if (id === 'next') {
      if (levelIndex < 2) startLevel(levelIndex + 1);
      else state = 'win';
      return;
    }
    if (id === 'finish') { state = 'win'; uiFocus = 0; SkyAudio.setMood({ playing: false }); return; }
    if (id === 'retry') { startLevel(levelIndex); return; }
    if (id === 'lv0' || id === 'lv1' || id === 'lv2') {
      const i = Number(id.slice(2));
      if (i <= Save.unlocked) startRun(i);
      return;
    }
  }

  function backOut() {
    if (state === 'playing' || state === 'intro') { pauseGame(); return; }
    if (state === 'paused') { resumeGame(); return; }
    if (state === 'settings') {
      if (settingsFrom === 'paused') { state = 'paused'; uiFocus = 0; }
      else if (settingsFrom === 'select') { state = 'select'; uiFocus = 0; }
      else { state = 'title'; uiFocus = 0; }
      return;
    }
    if (state === 'select') { state = 'title'; uiFocus = 0; return; }
    if (state === 'results') { state = 'select'; uiFocus = 0; return; }
    if (state === 'gameover') { goTitle(); return; }
    if (state === 'win') { goTitle(); return; }
  }

  function uiMove(d) {
    if (!uiButtons.length) return;
    let i = uiFocus;
    for (let n = 0; n < uiButtons.length; n++) {
      i = (i + d + uiButtons.length * 2) % uiButtons.length;
      if (uiButtons[i].kind !== 'invisible') {
        uiFocus = i;
        SkyAudio.play('hover');
        return;
      }
    }
  }

  function uiConfirm() {
    const b = uiButtons[uiFocus];
    if (b) activate(b.id);
  }

  // ---- update ----------------------------------------------------------

  function update(dt) {
    ctxT += dt;
    if (!level) return;

    if (state === 'title') {
      updateTitle(dt);
      updateParticles(dt);
      updateAmbient(dt);
      updateToasts(dt);
      return;
    }

    if (state === 'intro') {
      introT -= dt;
      updateParticles(dt);
      updateAmbient(dt);
      updateCamera(dt);
      updateToasts(dt);
      if (input.jumpQueued || input.left || input.right) introT = Math.min(introT, 0.3);
      if (introT <= 0) {
        state = 'playing';
        stateT = 0;
      }
      return;
    }

    if (state === 'playing') {
      levelTime += dt;
      updatePlayer(dt);
      if (state === 'playing') {
        updateEnemies(dt);
        updateShards(dt);
        updateBeacons(dt);
        updateGoal(dt);
        updateTide(dt);
      }
      updateParticles(dt);
      updateAmbient(dt);
      updateCamera(dt);
      updateToasts(dt);

      const near = Math.max(beaconLightAt(player.x + player.w / 2, player.y + player.h / 2), player.casting ? 0.35 : 0);
      const litCount = level.beacons.reduce((n, b) => n + (b.lit ? 1 : 0), 0);
      SkyAudio.setMood({
        intensity: clamp(0.16 + (player.ember / EMBER_MAX) * 0.5 + (near > 0.4 ? 0.2 : 0), 0, 1),
        near: clamp(near * 1.4, 0, 1),
        tide: tideOn ? clamp(1 - Math.abs(tideY - (player.y + player.h)) / 420, 0, 1) : 0,
        playing: true,
        level: levelIndex,
      });
      return;
    }

    if (state === 'dead') {
      stateT -= dt;
      player.deadT += dt;
      updateParticles(dt);
      updateAmbient(dt);
      updateCamera(dt);
      updateToasts(dt);
      if (stateT <= 0) {
        if (lives <= 0) gameOver();
        else respawn();
      }
      return;
    }

    updateParticles(dt);
    updateAmbient(dt);
    updateToasts(dt);
  }

  // ---- loop ------------------------------------------------------------

  const STEP = 1 / 120;
  let lastT = performance.now();
  let accT = 0;
  let frameCount = 0;
  let frameSum = 0;
  let adaptCooldown = 0;

  function frame(now) {
    const raw = Math.min(0.1, (now - lastT) / 1000);
    lastT = now;

    let scale = 1;
    if (slowT > 0) {
      slowT -= raw;
      scale = 0.34;
    }
    accT += raw * scale;
    let guard = 0;
    while (accT >= STEP && guard++ < 14) {
      update(STEP);
      accT -= STEP;
    }
    if (guard >= 14) accT = 0;

    hitFlash = Math.max(0, hitFlash - raw * 3.2);

    draw();

    // gentle adaptive resolution: never let a phone chug
    frameCount++;
    frameSum += raw;
    adaptCooldown -= raw;
    if (frameCount >= 45) {
      const avg = frameSum / frameCount;
      frameCount = 0;
      frameSum = 0;
      if (adaptCooldown <= 0 && !window.__SHOT) {
        if (avg > 0.018 && RS > 0.66) {
          RS = Math.max(0.65, RS - 0.2);
          applySize();
          adaptCooldown = 2;
        } else if (avg < 0.0132 && RS < Math.min(1.5, window.devicePixelRatio || 1)) {
          RS = Math.min(Math.min(1.5, window.devicePixelRatio || 1), RS + 0.1);
          applySize();
          adaptCooldown = 6;
        }
      }
    }

    requestAnimationFrame(frame);
  }

  // ---- boot ------------------------------------------------------------

  buildSprites();
  SkyAudio.setMuted(Save.muted);
  bootTitle();

  canvas.addEventListener('focus', () => { input.anyKey = true; });

  // Debug + screenshot hooks. Harmless in play, used to verify the build.
  function applyPreset(name) {
    SkyAudio.init();
    if (name === 'title') { bootTitle(); return; }
    if (name === 'results') {
      startLevel(0);
      state = 'results';
      levelTime = 96.4;
      shardsTaken = 11;
      deaths = 1;
      const rank = rankFor(96.4, 11, 1);
      results = { time: 96.4, shards: 11, total: level.totalShards, deaths: 1, rank, best: 96.4, newBest: true };
      frameCount = 0;
      return;
    }
    if (name === 'intro') {
      startLevel(0);
      introT = 1.9;
      return;
    }
    if (name === 'select') {
      bootTitle();
      Save.unlocked = 2;
      Save.best = [82.4, 118.7, 0];
      Save.shards = [17, 12, 0];
      state = 'select';
      return;
    }
    if (name === 'settings') {
      bootTitle();
      state = 'settings';
      settingsFrom = 'title';
      return;
    }
    if (name === 'gameover') {
      startLevel(1);
      state = 'gameover';
      levelTime = 88.1;
      shardsTaken = 6;
      deaths = 4;
      return;
    }
    if (name === 'win') {
      startLevel(2);
      state = 'win';
      Save.best = [82.4, 118.7, 141.2];
      Save.shards = [17, 12, 19];
      return;
    }
    if (name === 'pause') {
      startLevel(1);
      state = 'paused';
      levelTime = 61.2;
      shardsTaken = 7;
      return;
    }
    if (name === 'l2') {
      startLevel(1);
      state = 'playing';
      introT = 0;
      levelTime = 73.8;
      shardsTaken = 9;
      player.x = 102 * TILE - PW / 2;
      player.y = 13 * TILE - PH;
      camera.x = 102 * TILE - VW * 0.5;
      camera.y = 0;
      player.facing = -1;
      level.beacons.forEach((b) => { if (b.x < 3400 && b.x > 2600) b.lit = true; });
      level.beacons[2].lit = true;
      input.lightHeld = false;
      return;
    }
    if (name === 'eclipse') {
      startLevel(2);
      state = 'playing';
      introT = 0;
      levelTime = 102.5;
      shardsTaken = 12;
      player.x = 122 * TILE - PW / 2;
      player.y = 14 * TILE - PH;
      camera.x = 122 * TILE - VW * 0.5;
      camera.y = 14 * TILE - VH * 0.55;
      level.beacons.forEach((b) => { b.lit = true; });
      tideOn = true;
      tideT = 40;
      tideY = 20 * TILE;
      input.lightHeld = true;
      return;
    }
    if (name === 'l1lit' || name === 'l1unlit') {
      startLevel(0);
      state = 'playing';
      introT = 0;
      levelTime = 42.6;
      shardsTaken = 5;
      const pxCol = 66;
      player.x = pxCol * TILE - PW / 2;
      player.y = 13 * TILE - PH;
      camera.x = pxCol * TILE - VW * 0.5;
      camera.y = 0;
      player.facing = 1;
      player.ember = name === 'l1lit' ? 86 : 100;
      input.lightHeld = name === 'l1lit';
      return;
    }
    bootTitle();
  }

  window.SKYBOUND = {
    get state() { return state; },
    get level() { return levelIndex; },
    get player() { return player; },
    get lives() { return lives; },
    get deaths() { return deaths; },
    get levelTime() { return levelTime; },
    get results() { return results; },
    get ember() { return player ? player.ember : 0; },
    get gates() { return level ? level.gates.map((g) => ({ open: g.open, x: g.x })) : []; },
    get tideY() { return tideY; },
    preset: applyPreset,
    startRun,
    ready: true,
  };

  const params = new URLSearchParams(window.location.search);
  const shot = params.get('shot');
  if (shot) { window.__SHOT = true; applyPreset(shot); }

  requestAnimationFrame((t) => { lastT = t; frame(t); });
})();
