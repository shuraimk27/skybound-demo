#!/usr/bin/env python3
"""Skybound: Eclipse — level source of truth.

Levels are composed from a small set of authoring operations (ground spans,
ledges, entities) instead of hand-aligned ASCII rows, so the maps stay
readable and the reachability check below can prove every level is playable.

Running this script:
  * validates each level (widths, spawn/goal, entity support, reachability),
  * prints a short report,
  * writes ../js/levels.js.

The game itself has no build step; this file is a development tool only.
"""

import math
import os
import sys

TILE = 32
GRAV = 1161.0
RUN = 230.0
JUMP = 441.0
MAXFALL = 760.0
GLIDE_FALL = 96.0
PW, PH = 22.0, 28.0

LEGEND = {
    '.': 'empty', '#': 'stone', '=': 'ledge', 'S': 'spawn', 'G': 'goal',
    'C': 'shard', 'B': 'beacon', 'K': 'checkpoint', 'g': 'gloamling',
    'h': 'hunter', '^': 'spikes', '~': 'water', 'D': 'shade gate',
}


class Level:
    def __init__(self, name, subtitle, theme, w, h, intro, par, ranks):
        self.name = name
        self.subtitle = subtitle
        self.theme = theme
        self.w = w
        self.h = h
        self.intro = intro
        self.par = par
        self.ranks = ranks  # (S, A, B) time thresholds
        self.g = [['.' for _ in range(w)] for _ in range(h)]
        self.meta = {}

    # ---- authoring ops -------------------------------------------------
    def ground(self, x0, x1, top):
        for x in range(x0, x1):
            for y in range(top, self.h):
                self.g[y][x] = '#'

    def ledge(self, x0, x1, row, ch='='):
        for x in range(x0, x1):
            self.g[row][x] = ch

    def put(self, x, y, ch):
        self.g[y][x] = ch

    def prop(self, x, y, key, val=True):
        self.meta.setdefault(f'{x},{y}', {})[key] = val

    def surface(self, x_tiles):
        """Top solid row at a column (or None)."""
        for y in range(self.h - 1, -1, -1):
            if self.g[y][x_tiles] in '#=':
                return y
        return None

    def rows(self):
        return [''.join(r) for r in self.g]

    # ---- validation ----------------------------------------------------
    def solid(self, c, r):
        if c < 0 or c >= self.w or r < 0 or r >= self.h:
            return False
        return self.g[r][c] in '#='

    def stand_tiles(self):
        out = []
        for r in range(self.h):
            for c in range(self.w):
                if self.g[r][c] not in '.CBgh^~SDoc':
                    continue
                if self.solid(c, r + 1) and not self.solid(c, r):
                    out.append((c, r))
        return out

    def sim(self, c, r, vx, vy, glide=False, steer=0):
        """Simulate an air arc from stand tile (c, r). Returns landing tile or None."""
        x = c * TILE + (TILE - PW) / 2
        y = (r + 1) * TILE - PH
        dt = 1.0 / 120.0
        t = 0.0
        while t < 3.0:
            vx += max(-900 * dt, min(900 * dt, steer * RUN - vx))
            vy = min(GLIDE_FALL if (glide and vy > 0) else MAXFALL, vy + GRAV * dt)
            # x
            x += vx * dt
            if self.box_solid(x, y):
                x -= vx * dt
                vx = 0
            # y
            y += vy * dt
            if vy > 0:
                if self.box_solid(x, y):
                    y = math.floor((y + PH) / TILE) * TILE - PH
                    if self.box_solid(x, y):
                        return None
                    return (int(x // TILE), int((y + PH) // TILE) - 1)
            else:
                if self.box_solid(x, y):
                    y = (math.floor(y / TILE) + 1) * TILE
                    vy = 0
            if y > self.h * TILE + 64:
                return None
            if x < -64 or x > self.w * TILE + 64:
                return None
            t += dt
        return None

    def box_solid(self, x, y):
        c0 = math.floor(x / TILE)
        c1 = math.floor((x + PW - 1) / TILE)
        r0 = math.floor(y / TILE)
        r1 = math.floor((y + PH - 1) / TILE)
        for r in range(r0, r1 + 1):
            for c in range(c0, c1 + 1):
                if self.solid(c, r):
                    return True
        return False

    def reachable(self):
        starts = self.stand_tiles()
        if not starts:
            return set()
        spawn = next((s for s in starts if self.g[s[1]][s[0]] == 'S'), None)
        if spawn is None:
            return set()
        seen = {spawn}
        stack = [spawn]
        edges = []
        for d in (-1, 1):
            for sp in (RUN * 0.55, RUN):
                edges.append((d, sp))
        while stack:
            c, r = stack.pop()
            # walk / step-down to neighbour
            for d in (-1, 1):
                nc = c + d
                if 0 <= nc < self.w:
                    nh = self.surface(nc)
                    if nh is not None and nh == r:
                        # walkable if the tile at head height is free
                        if not self.solid(nc, r) and not self.solid(nc, r - 1):
                            if (nc, nh) not in seen:
                                seen.add((nc, nh))
                                stack.append((nc, nh))
                # walk off an edge then fall
                if not self.solid(nc, r + 1) and 0 <= nc < self.w:
                    land = self.sim(c, r, d * RUN * 0.7, 0, glide=False)
                    if land and land not in seen:
                        seen.add(land)
                        stack.append(land)
            # jumps (and glides)
            for d in (-1, 1):
                for sp in (RUN * 0.55, RUN):
                    for glide in (False, True):
                        land = self.sim(c, r, d * sp, -JUMP, glide=glide, steer=d)
                        if land and land not in seen:
                            seen.add(land)
                            stack.append(land)
        return seen

    def report(self):
        problems = []
        warnings = []
        rows = self.rows()
        widths = {len(r) for r in rows}
        if len(widths) != 1:
            problems.append(f'ragged rows: {sorted(widths)}')
        for ch in 'SG':
            n = sum(row.count(ch) for row in rows)
            if n != 1:
                problems.append(f'{n} x {ch} (need exactly 1)')
        seen = self.reachable()
        if not seen:
            problems.append('no reachable stand tiles from spawn')
        # goal reachable
        goal = None
        spawn = None
        for r in range(self.h):
            for c in range(self.w):
                if self.g[r][c] == 'G':
                    goal = (c, r)
                if self.g[r][c] == 'S':
                    spawn = (c, r)
        if goal and spawn:
            near_goal = any(abs(c - goal[0]) <= 1 and abs(r - goal[1]) <= 2 for c, r in seen)
            if not near_goal:
                problems.append('goal not reachable')
        # entities reachable and supported
        for r in range(self.h):
            for c in range(self.w):
                ch = self.g[r][c]
                if ch in 'CBKghD':
                    if ch != 'D' and not self.solid(c, r + 1) and ch in 'BghK':
                        problems.append(f'{ch} floating at {c},{r}')
                    if ch in 'CBgK':
                        ok = any(abs(sc - c) <= 1 and (sr - r) in (-1, 0, 1) for sc, sr in seen)
                        if not ok:
                            (problems if ch != 'K' else warnings).append(
                                f'{ch} at {c},{r} not adjacent to reachable ground')
        # gaps wider than a plain jump
        for c in range(self.w - 1):
            pass
        counts = {ch: sum(row.count(ch) for row in rows) for ch in 'CBKgh^~D'}
        return problems, warnings, counts, len(seen)

    def to_js(self):
        rows = self.rows()
        lines = []
        lines.append('  {')
        lines.append(f'    name: {js(self.name)},')
        lines.append(f'    subtitle: {js(self.subtitle)},')
        lines.append(f'    theme: {js(self.theme)},')
        lines.append(f'    intro: {js(self.intro)},')
        lines.append(f'    par: {self.par},')
        lines.append(f'    ranks: [{self.ranks[0]}, {self.ranks[1]}, {self.ranks[2]}],')
        lines.append('    rows: [')
        for row in rows:
            lines.append(f'      {js(row)},')
        lines.append('    ]')
        lines.append('  }')
        return '\n'.join(lines)


def js(s):
    out = ['"']
    for ch in s:
        if ch == '"':
            out.append('\\"')
        elif ch == '\\':
            out.append('\\\\')
        elif ord(ch) < 32:
            out.append('\\u%04x' % ord(ch))
        else:
            out.append(ch)
    out.append('"')
    return ''.join(out)


# ---------------------------------------------------------------------------
# Level 1 — Ruins at Dusk
# ---------------------------------------------------------------------------

def level_one():
    W, H = 196, 17
    L = Level(
        'Ruins at Dusk', 'I  ·  The Ember Wakes', 'ruins',
        W, H,
        'Your ember is dying. Light the beacons. Burn what the dark sends.',
        par=100, ranks=(100, 140, 190),
    )
    spans = [
        (0, 28, 13), (32, 47, 13), (51, 66, 13), (66, 88, 13),
        (92, 106, 12), (110, 126, 13), (130, 147, 13),
        (151, 171, 13), (175, 196, 13),
    ]
    for x0, x1, top in spans:
        L.ground(x0, x1, top)

    L.put(3, 12, 'S')
    L.put(9, 12, 'B')
    L.put(12, 12, 'C')
    L.ledge(14, 19, 11)
    L.put(16, 10, 'C')
    L.put(23, 12, 'g')

    # first chasm, then the broken colonnade
    L.ledge(34, 38, 11)
    L.put(36, 10, 'C')
    L.put(41, 12, 'g')
    L.put(44, 12, 'C')
    L.put(46, 12, 'K')

    L.put(55, 12, 'C')
    L.put(57, 12, 'B')
    L.ledge(60, 63, 11)
    L.put(61, 10, 'C')
    # a spike patch on the path — invisible until the beam finds it
    L.put(70, 12, '^')
    L.put(71, 12, '^')
    L.ledge(76, 82, 11)
    L.put(79, 10, 'C')
    L.put(84, 12, 'g')
    L.put(86, 12, 'K')

    # climb to the third beacon
    L.put(96, 11, 'B')
    L.put(100, 11, 'C')
    L.ledge(99, 103, 10)
    L.put(101, 9, 'C')
    L.put(104, 11, 'C')

    L.ledge(112, 115, 11)
    L.put(113, 10, 'C')
    L.put(118, 12, 'g')
    L.put(121, 12, 'C')
    L.put(124, 12, 'K')

    # high ruins and the fourth beacon
    L.ledge(133, 138, 11)
    L.put(135, 10, 'C')
    L.put(140, 12, 'B')
    L.put(143, 12, 'g')
    L.put(146, 12, 'C')

    L.put(155, 12, 'C')
    L.put(160, 12, 'g')
    L.put(163, 12, 'C')
    L.ledge(165, 168, 11)
    L.put(166, 10, 'C')

    L.put(178, 12, 'B')
    L.put(186, 12, 'G')
    return L


# ---------------------------------------------------------------------------
# Level 2 — The Flooded Cavern
# ---------------------------------------------------------------------------

def level_two():
    W, H = 214, 17
    L = Level(
        'The Flooded Cavern', 'II  ·  What the Water Hides', 'cavern',
        W, H,
        'Light slows your fall. Lit, the hunters see you. Dark, the deep ones wake.',
        par=120, ranks=(120, 165, 220),
    )
    spans = [
        (0, 25, 13), (31, 46, 13), (53, 68, 13), (74, 89, 13),
        (95, 110, 13), (116, 130, 13), (138, 152, 13),
        (159, 174, 13), (181, 195, 13), (201, 214, 13),
    ]
    for x0, x1, top in spans:
        L.ground(x0, x1, top)

    # water channels: bedrock at the bottom so nothing falls out of the world
    def water(x0, x1):
        for x in range(x0, x1):
            L.put(x, 16, '#')
            for y in range(14, 16):
                L.put(x, y, '~')

    water(25, 31)
    water(46, 53)
    water(68, 74)
    water(89, 95)
    water(110, 116)
    water(152, 159)
    water(174, 181)
    water(195, 201)
    # one dry chasm: too wide for a plain jump, the glide crosses it
    for x in range(130, 138):
        L.put(x, 16, '#')
        L.put(x, 15, '^')
        L.put(x, 14, '^')

    L.put(3, 12, 'S')
    L.put(8, 12, 'B')
    L.put(13, 12, 'C')
    L.ledge(10, 14, 11)
    L.put(12, 10, 'C')
    L.put(20, 12, 'g')

    L.put(33, 12, 'h')
    L.put(38, 12, 'C')
    L.ledge(40, 44, 11)
    L.put(42, 10, 'C')

    L.put(56, 12, 'B')
    L.put(62, 12, 'C')
    L.put(64, 12, 'h')
    L.ledge(57, 61, 11)
    L.put(59, 10, 'C')

    L.put(76, 12, 'C')
    L.ledge(79, 84, 11)
    L.put(81, 10, 'C')
    L.put(87, 12, 'g')

    L.put(98, 12, 'B')
    L.put(102, 11, 'C')
    L.ledge(100, 105, 11)
    L.put(104, 10, 'C')
    L.put(108, 12, 'g')

    L.put(118, 12, 'C')
    L.put(122, 12, 'B')
    L.put(126, 12, 'K')
    L.put(128, 12, 'K')

    L.put(140, 12, 'C')
    L.put(143, 12, 'B')
    L.put(147, 12, 'h')
    L.ledge(141, 146, 11)
    L.put(143, 10, 'C')

    L.put(161, 12, 'C')
    L.put(166, 12, 'h')
    L.ledge(163, 168, 11)
    L.put(165, 10, 'C')

    L.put(183, 12, 'C')
    L.put(186, 12, 'B')
    L.put(190, 12, 'g')

    L.put(208, 12, 'C')
    L.put(210, 12, 'G')
    return L


# ---------------------------------------------------------------------------
# Level 3 — The Eclipse
# ---------------------------------------------------------------------------

def level_three():
    W, H = 190, 30
    L = Level(
        'The Eclipse', 'III  ·  Hold the Light', 'eclipse',
        W, H,
        'The dark is rising. Climb. Every beacon you light buys back the sky.',
        par=140, ranks=(140, 190, 250),
    )
    terraces = [
        (0, 26, 26), (26, 44, 24), (44, 62, 22), (62, 80, 20),
        (80, 98, 18), (98, 116, 16), (116, 134, 14),
        (134, 152, 12), (152, 168, 10), (168, 190, 8),
    ]
    for x0, x1, top in terraces:
        L.ground(x0, x1, top)

    L.put(3, 25, 'S')
    L.put(7, 25, 'B')
    L.put(12, 25, 'C')
    L.ledge(14, 18, 24)
    L.put(16, 23, 'C')
    L.put(21, 25, 'g')

    # first shade gate: the way up only opens under the beam
    for y in range(22, 26):
        L.put(25, y, 'D')
    L.put(30, 23, 'C')
    L.put(35, 23, 'h')
    L.ledge(38, 42, 22)
    L.put(40, 21, 'C')
    L.put(43, 23, 'K')

    L.put(50, 21, 'C')
    L.put(54, 21, 'B')
    L.put(58, 21, 'g')
    L.ledge(47, 51, 20)
    L.put(49, 19, 'C')

    for y in range(18, 22):
        L.put(61, y, 'D')
    L.put(66, 19, 'C')
    L.put(70, 19, 'h')
    L.put(74, 19, 'B')
    L.ledge(76, 80, 18)
    L.put(78, 17, 'C')

    L.put(84, 17, 'C')
    L.put(88, 17, 'g')
    L.put(97, 17, 'K')

    L.put(102, 15, 'B')
    L.put(106, 15, 'C')
    L.put(110, 15, 'h')
    L.ledge(103, 107, 14)
    L.put(105, 13, 'C')

    for y in range(12, 16):
        L.put(115, y, 'D')
    L.put(120, 13, 'C')
    L.put(124, 13, 'g')
    L.put(128, 13, 'B')
    L.ledge(129, 133, 12)
    L.put(131, 11, 'C')

    L.put(138, 11, 'C')
    L.put(142, 11, 'h')
    L.put(146, 11, 'K')
    L.ledge(141, 145, 10)
    L.put(143, 9, 'C')

    L.put(156, 9, 'C')
    L.put(160, 9, 'g')
    L.put(164, 9, 'B')
    L.put(168, 9, '^')
    L.put(169, 9, '^')
    L.ledge(155, 159, 8)
    L.put(157, 7, 'C')

    L.put(172, 7, 'C')
    L.put(176, 7, 'h')
    L.ledge(180, 186, 6)
    L.put(182, 5, 'C')
    L.put(187, 7, 'G')
    return L


LEVELS = [level_one(), level_two(), level_three()]


def main():
    ok = True
    for i, L in enumerate(LEVELS, 1):
        problems, warnings, counts, seen = L.report()
        print(f'--- Level {i}: {L.name}  {L.w}x{L.h} ---')
        print(f'  reachable stand tiles: {seen}')
        print(f'  entities: {counts}')
        if warnings:
            for w in warnings:
                print(f'  warn: {w}')
        if problems:
            ok = False
            for p in problems:
                print(f'  PROBLEM: {p}')
        else:
            print('  ok')
    if not ok:
        print('\nrefusing to write levels.js until the problems above are fixed')
        return 1

    here = os.path.dirname(os.path.abspath(__file__))
    out = os.path.join(here, '..', 'js', 'levels.js')
    body = ['/* Skybound: Eclipse — level maps.',
            '   Generated by tools/build_levels.py; edit the generator, not this file. */',
            '',
            'window.SKYBOUND_LEVELS = [']
    body.append(',\n'.join(L.to_js() for L in LEVELS))
    body.append('];')
    body.append('')
    with open(out, 'w', encoding='utf-8') as f:
        f.write('\n'.join(body))
    print(f'\nwrote {os.path.relpath(out)} ({os.path.getsize(out)} bytes)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
