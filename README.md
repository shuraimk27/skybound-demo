# Skybound: Eclipse

A light-in-darkness platformer that runs in the browser. No install, no build step, no
art or audio files: every pixel, every light and every sound is generated in code.

**Play now: https://shuraimk27.github.io/**

You carry the last ember through a world that has gone dark. Holding the light key
casts a beam that reveals routes, secrets and hazards, burns shadow creatures, stuns
the hunters that only see you when you are lit, and slows your fall into a glide. The
ember is a meter: it drains while you cast and refills at beacons you find and light.
Movement, threat and level-reading all answer to that one verb.

## Controls

| Action | Keyboard | Touch |
| --- | --- | --- |
| Move | `A` / `D` or `←` / `→` | thumb-stick on the left half |
| Jump | `Space`, `W` or `↑` | `JUMP` button on the right |
| Cast light / glide | hold `Shift`, `L` or `J` | hold the flame button |
| Pause | `Esc` | pause button, top right |
| Restart level | `R` | — |
| Mute | `M` | Options screen |

Landscape on a phone; the page respects the notch and never scrolls or zooms.

## The three levels

1. **Ruins at Dusk** — the ember wakes. Learn the beam: it burns *gloamlings*, the
   creatures that only exist in darkness, and it finds the shards hidden in the ruins.
2. **The Flooded Cavern** — water and hunters. Lit, the hunters see you and give chase;
   dark, you are invisible to them but the deep things wake. Holding light while falling
   turns a lethal eight-tile chasm into a glide.
3. **The Eclipse** — the dark rises behind you. Shade gates only open under the beam,
   beacons buy the sky back, and you climb out of the tide toward the eclipse gate.

Each level ends with a results card: time, shards, deaths and a rank, with best times
and shard counts saved locally.

## What is on screen

Everything is drawn procedurally on a single canvas:

- a darkness mask with soft coloured light pools, an additive bloom pass, god rays,
  a vignette and film grain;
- four parallax layers per level (dust, far ridge, ruins/stalactites/spires, near
  silhouettes) plus a foreground fringe, all generated at load and scrolled at
  different rates;
- drifting dust and embers, dust on landing, squash and stretch, a coyote trail,
  shard pops, hit flashes, screen shake and slow-motion on death;
- a title screen that runs a live flythrough of level 1 with the wanderer walking
  through it, a pause menu, level select, options and results screens.

The ground silhouette is always faintly legible: darkness hides detail, routes,
secrets and threats, never where the floor is.

## Sound

A procedural WebAudio score: a drone and a bell arpeggio that layer up as the ember
burns and near a lit beacon, a heartbeat when the tide is close, and one-shot SFX for
jumping, landing, shards, beacons, burning shadows, stuns, gates, water and death.

## Running it

Open `index.html`, or serve the folder:

```
python3 -m http.server 8000
```

Classic scripts only — no modules, no bundler, no dependencies, no CDN.

## Code layout

```
index.html        page shell, canvas, rotate hint
css/game.css      fit, safe areas, focus ring
js/levels.js      the three level maps (generated)
js/audio.js       procedural score and SFX
js/game.js        engine: input, physics, light, enemies, rendering, UI
tools/build_levels.py   level authoring + reachability check (dev only)
```

`js/game.js` is one IIFE in sections: constants and save data, input, level parsing,
player and light, enemies and the tide, rendering, HUD and menus, then the fixed-step
loop (physics at 120 Hz, render at display rate, adaptive resolution if frames get
long).

## Level design tool

Levels are written as ground spans, ledges and entities in `tools/build_levels.py`,
which checks every map with a small physics simulation — a breadth-first search over
jump and glide arcs — and refuses to export a goal or a shard that cannot be reached.
It then writes `js/levels.js`. The game itself has no build step.

## Relationship to the Unity capstone

The Unity capstone lives in
[skybound-capstone](https://github.com/shuraimk27/skybound-capstone); this is the
browser build of the same franchise, reworked around the light mechanic rather than
ported from the Unity scenes. The two share a spirit, not code.
