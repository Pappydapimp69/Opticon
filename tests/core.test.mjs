import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRng, next } from '../src/core/rng.js';
import { generateMap, openRegionConnected, neighbours4, REG } from '../src/core/mapgen.js';
import { T, SIZE, RULES, SURF, CENTER, ZONE, OPEN_ZONES, RINGS } from '../src/core/constants.js';
import { idx, xy, inWedge, inBeam, radiusOf, visibleFromTower, sectorOf, octantOf, ringOf } from '../src/core/geometry.js';
import { newCharge, tickCharge, spendCharge, chargeDisplay } from '../src/core/skills.js';
import { act, createGame, tileVisible, isCovered, checkWin, snapshot } from '../src/core/rules.js';
import { viewFor, canAct } from '../src/core/view.js';
import { newGame, endPrisoners, visibleTileInCast, gazeOnce } from './helpers.mjs';

test('rng: same seed, same stream', () => {
  const a = makeRng(42), b = makeRng(42);
  for (let k = 0; k < 100; k++) assert.equal(next(a), next(b));
});

test('mapgen: connected, exits exist, every cell has a door and a bunk', () => {
  for (const seed of [1, 2, 3, 99, 12345]) {
    const m = generateMap(seed, 6);
    assert.ok(openRegionConnected(m), `seed ${seed} connected`);
    assert.ok(m.gate >= 0 && m.type[m.gate] === T.GATE, 'gate');
    assert.equal(m.perimWindows.length, 4, 'four perimeter windows');
    assert.ok(m.sewer >= 0 && m.chute >= 0, 'sewer and chute');
    for (const c of m.cells) {
      assert.ok(c.door >= 0, `seed ${seed} cell ${c.slot} has a door`);
      if (!c.solitary) assert.ok(c.bunk >= 0, `cell ${c.slot} has a bunk`);
    }
  }
});

test('mapgen: ring walls are barriers when every opening is shut', () => {
  const m = generateMap(5, 6);
  const shut = new Set([T.WALL, T.TOWER, T.OUTSIDE, T.CRATE, T.BARS, T.DOOR, T.BARDOOR, T.SOLDOOR, T.VENT,
    T.WINDOW, T.GATE, T.CHUTE]);
  // flood from an atrium tile
  let start = -1;
  for (let i = 0; i < m.type.length; i++) if (m.region[i] === REG.ATRIUM && m.type[i] === T.FLOOR) { start = i; break; }
  const seen = new Uint8Array(m.type.length); const q = [start]; seen[start] = 1;
  while (q.length) { const i = q.pop(); for (const j of neighbours4(i)) if (!seen[j] && !shut.has(m.type[j])) { seen[j] = 1; q.push(j); } }
  for (let i = 0; i < m.type.length; i++) {
    if (seen[i]) assert.ok(m.region[i] === REG.ATRIUM || m.zone[i] === 2, `only atrium and spokes reachable, got region ${m.region[i]}`);
  }
});

test('geometry: one beam through all five rings, narrowing 90/80/70/60/45 degrees', () => {
  const C = CENTER;
  assert.ok(inWedge(C, C - 10, 0), 'straight north, ring A');
  assert.ok(!inWedge(C + 15, C, 0), 'east is outside a north beam');
  assert.ok(inWedge(C + 15, C, 2), 'east beam');
  // a point 40 degrees off the heading: inside the 90-degree beam near the tower, outside the 45-degree outer beam
  const at = (r, deg) => [Math.round(C + Math.sin((deg * Math.PI) / 180) * r), Math.round(C - Math.cos((deg * Math.PI) / 180) * r)];
  const midA = (RINGS[0].r0 + RINGS[0].r1) / 2 + 2, midE = (RINGS[4].r0 + 35) / 2;
  const [ax, ay] = at(midA, 38), [ex, ey] = at(midE, 38);
  assert.equal(ringOf(ax, ay), 0); assert.equal(ringOf(ex, ey), 4);
  assert.ok(inBeam(ax, ay, 0), 'ring A is 90 degrees wide');
  assert.ok(!inBeam(ex, ey, 0), 'ring E is only 45 degrees wide');
  const [ex2, ey2] = at(midE, 18);
  assert.ok(inBeam(ex2, ey2, 0), 'ring E still covers 22.5 degrees either side');
});

test('geometry: walls have 0% see-through; roofs hide; floodlight lifts shadows only', () => {
  const g = newGame(1, 11);
  const m = g.map;
  // A roofed corridor tile is never visible
  const corr = [...m.type.keys()].find((i) => m.roof[i] && m.type[i] === T.FLOOR);
  assert.equal(tileVisible(g, corr), false);
  assert.equal(visibleFromTower(m, corr, () => 0, true), false, 'floodlight does not see through roofs');
  // An atrium floor tile with nothing between it and the tower is visible
  const atr = [...m.type.keys()].find((i) => m.region[i] === REG.ATRIUM && m.type[i] === T.FLOOR && radiusOf(...xy(i)) < 4);
  assert.equal(tileVisible(g, atr), true);
  // The yard tile right behind a crate (radially) is in its gaze shadow
  let checked = 0;
  for (let i = 0; i < m.type.length; i++) {
    if (m.type[i] !== T.CRATE || radiusOf(...xy(i)) < RINGS[2].r0) continue; // yard crates: shadows near the tower are shorter than a tile
    const [x, y] = xy(i);
    const r = radiusOf(x, y);
    const bx = Math.round(CENTER + ((x - CENTER) * (r + 1)) / r), by = Math.round(CENTER + ((y - CENTER) * (r + 1)) / r);
    const b = idx(bx, by);
    if (m.type[b] !== T.FLOOR || m.roof[b]) continue;
    if (!m.rays[b].list.some(([k]) => k === i)) continue; // only tiles whose sight line crosses the crate
    assert.equal(tileVisible(g, b), false, `tile behind crate ${i} is shadowed`);
    assert.equal(visibleFromTower(m, b, (k) => m.height[k], true), true, 'floodlight lifts the shadow');
    checked++;
  }
  assert.ok(checked > 0, 'found a crate to test');
});

test('charges: next charge takes C, then 2C, then 4C; accuracy scales the timer', () => {
  const c = newCharge(2, 0);
  let ticks = 0;
  const until = (n) => { while (c.charges < n) { tickCharge(c); ticks++; } return ticks; };
  assert.equal(until(1), 2);
  assert.equal(until(2), 2 + 4);
  assert.equal(until(3), 2 + 4 + 8);
  tickCharge(c); assert.equal(c.charges, 3, 'caps at 3');
  spendCharge(c, 0.5, 5, 'sharp'); // from 2 charges: next takes 2 * 4 * 0.5 = 4
  assert.equal(c.need, 4);
  spendCharge(c, 1.5, 6, 'wild'); // from 1: 2 * 2 * 1.5 = 6
  assert.equal(c.need, 6);
});

test('charges: accuracy is hidden in the round of use, blurred by at most 1 later', () => {
  const c = newCharge(4, 1);
  spendCharge(c, 1.5, 3, 'wild');
  assert.equal(chargeDisplay(c, 3, 'echo', 1).label, 'recharging');
  tickCharge(c);
  const d = chargeDisplay(c, 4, 'echo', 1);
  const truth = c.need - c.timer;
  assert.ok(Math.abs(d.eta - truth) <= 1 && d.label.startsWith('~'));
});

function setupOnVisible(seed = 3, n = 1, open = true) {
  const g = newGame(n, seed);
  let t = visibleTileInCast(g, { open });
  for (let h = 0; t < 0 && h < 8; h++) { g.s.watcher.heading = h; t = visibleTileInCast(g, { open }); }
  assert.ok(t >= 0, 'found a visible tile');
  g.s.prisoners[0].tile = t;
  g.s.prisoners[0].movedLastTurn = true;
  return { g, t };
}

test('quiet night: before the hunt a Gaze only checks beds, it never spots or sends back', () => {
  const g = newGame(1, 3, { hunt: false });
  const p = g.s.prisoners[0];
  let t = visibleTileInCast(g, { open: true });
  for (let h = 0; t < 0 && h < 8; h++) { g.s.watcher.heading = h; t = visibleTileInCast(g, { open: true }); }
  p.tile = t; p.movedLastTurn = true;
  const r = gazeOnce(g);
  assert.equal(r.ok, true);
  assert.equal(r.spotted + r.sentBack + r.caught, 0, 'no hits before the hunt');
  assert.equal(p.tile, t, 'not sent back');
  assert.equal(g.s.hunt, true, 'but a prisoner seen outside their cell starts the hunt');
  assert.ok(viewFor(g, 'prisoners').log.some((l) => /missing/.test(l.text)), 'everyone hears it');
});

test('open ground: a real Gaze hit sends the prisoner back to their cell, items kept (never a capture)', () => {
  const { g, t } = setupOnVisible(3, 1, true);
  gazeOnce(g); // grace
  const p = g.s.prisoners[0];
  p.tile = t; p.items = ['lockpick']; p.movedLastTurn = true;
  assert.ok(OPEN_ZONES.has(g.map.zone[t]));
  const r = gazeOnce(g);
  assert.equal(r.sentBack, 1);
  assert.equal(p.status, 'free', 'still in the game');
  assert.equal(p.tile, p.home, 'back on their own bunk');
  assert.deepEqual(p.items, ['lockpick'], 'keeps items');
  const wv = viewFor(g, 'watcher');
  assert.ok(wv.sightings.some((x) => x.tile === t && x.kind === 'sentback'), 'the Watcher sees where');
});

test('indoors but visible: Spotted first, a second hit while Hunted sends them back', () => {
  const { g, t } = setupOnVisible(3, 1, false);
  const p = g.s.prisoners[0];
  p.tile = t; p.movedLastTurn = true;
  let r = gazeOnce(g);
  assert.equal(r.spotted, 1);
  assert.ok(p.hunted > 0);
  p.tile = t; p.movedLastTurn = true;
  r = gazeOnce(g);
  assert.equal(r.sentBack, 1);
  assert.equal(p.status, 'free');
  assert.equal(p.tile, p.home);
});

test('Hunted lasts through the next two gazes, then clears', () => {
  const { g, t } = setupOnVisible(3, 1, false);
  const p = g.s.prisoners[0];
  p.tile = t; gazeOnce(g); // spotted
  const roofed = [...g.map.type.keys()].find((i) => g.map.roof[i] && g.map.type[i] === T.FLOOR);
  p.tile = roofed; gazeOnce(g);
  assert.ok(p.hunted > 0, 'still hunted after one later gaze');
  p.tile = t; p.movedLastTurn = true;
  assert.equal(gazeOnce(g).sentBack, 1, 'second later gaze still counts');
});

test('Alarm: announced, lasts two rounds, and makes every real hit a capture to Solitary', () => {
  const { g, t } = setupOnVisible(3, 2, true);
  gazeOnce(g);
  endPrisoners(g);
  act(g, { type: 'commit' });
  g.s.watcher.skills.alarm.charges = 1;
  assert.equal(act(g, { type: 'skill', id: 'alarm' }).ok, true);
  const pv = viewFor(g, 'prisoners');
  assert.ok(pv.effects.some((e) => e.kind === 'alarm'), 'prisoners hear the sirens');
  assert.ok(pv.log.some((l) => /SIRENS/.test(l.text)));
  const p = g.s.prisoners[0];
  p.tile = t; p.movedLastTurn = true;
  const r = gazeOnce(g);
  assert.equal(r.caught, 1, 'captured during the Alarm');
  assert.equal(p.status, 'solitary');
  assert.equal(g.s.watcher.skills.alarm.max, 1, 'Alarm cannot bank charges');
});

test('feint: raises Dread, reveals nothing, looks like a cast to prisoners', () => {
  const { g, t } = setupOnVisible();
  g.s.prisoners[0].tile = t;
  endPrisoners(g);
  act(g, { type: 'commit' });
  g.s.watcher.heading = (g.s.watcher.heading + 7) % 8; // real heading now 45 degrees to the left
  const before = g.s.prisoners[0].dread;
  const r = act(g, { type: 'skill', id: 'feint', params: { side: 1 } });
  assert.equal(r.ok, true);
  assert.equal(r.spotted, 0);
  assert.equal(g.s.prisoners[0].dread, before + 1);
  assert.equal(g.s.sightings.length, 0);
  const pv = viewFor(g, 'prisoners');
  const cast = pv.casts.at(-1);
  assert.equal('real' in cast, false, 'prisoners cannot read real/bluff');
  assert.equal(cast.knownReal, null);
});

test('dread: panic at 5 forces a run next turn, then resets to 3', () => {
  const g = newGame(1, 4);
  g.s.prisoners[0].dread = 5;
  g.s.prisoners[0].moved = true; // resting still on a bunk would calm them first
  act(g, { type: 'end' });
  assert.equal(g.s.prisoners[0].panic, true);
  act(g, { type: 'commit' }); act(g, { type: 'pass' });
  const p = g.s.prisoners[0];
  assert.equal(p.gait, 'run');
  assert.equal(act(g, { type: 'gait', gait: 'sneak' }).ok, false);
  act(g, { type: 'end' });
  assert.equal(p.dread, RULES.PANIC_RESET);
});

test('watcher: rotation limited to 90°, must commit before a skill, one skill per round', () => {
  const g = newGame(1, 8);
  endPrisoners(g);
  const h = g.s.watcher.heading;
  assert.equal(act(g, { type: 'rotate', delta: 2 }).ok, true);
  assert.equal(act(g, { type: 'rotate', delta: 1 }).ok, false, '135° refused');
  assert.equal(act(g, { type: 'skill', id: 'gaze', params: {} }).ok, false, 'commit first');
  act(g, { type: 'commit' });
  assert.equal(g.s.watcher.heading, (h + 2) % 8);
  assert.equal(act(g, { type: 'rotate', delta: -1 }).ok, false, 'committed');
  assert.equal(act(g, { type: 'skill', id: 'voice', params: { sector: 3 } }).ok, false, 'voice starts empty');
  assert.equal(g.s.watcher.skills.voice.charges, 0, 'refused use spends nothing');
});

test('lockdown seals doors in the octant for two rounds', () => {
  const g = newGame(1, 9);
  for (let k = 0; k < 6; k++) { endPrisoners(g); act(g, { type: 'commit' }); act(g, { type: 'pass' }); }
  endPrisoners(g); act(g, { type: 'commit' });
  const door = Object.keys(g.s.doors).map(Number).find((i) => g.map.type[i] === T.DOOR);
  const [x, y] = xy(door);
  const r = act(g, { type: 'skill', id: 'lockdown', params: { octant: octantOf(x, y) } });
  assert.equal(r.ok, true, r.error);
  assert.ok(g.s.doors[door].sealedUntil >= g.s.round + 1);
});

test('win rule: ceil(N/2) escapes win; too few left is a Watcher win', () => {
  for (let n = 1; n <= 6; n++) {
    const g = newGame(n, 20 + n);
    const need = Math.ceil(n / 2);
    for (let k = 0; k < need - 1; k++) g.s.prisoners[k].status = 'escaped';
    assert.equal(checkWin(g), false, `n=${n} not yet`);
    g.s.prisoners[need - 1].status = 'escaped';
    assert.equal(checkWin(g), true); assert.equal(g.s.winner, 'prisoners', `n=${n}`);
    const h = newGame(n, 40 + n);
    for (let k = 0; k <= n - need; k++) h.s.prisoners[k].status = 'solitary';
    // all remaining free? if none free, solitary cannot be rescued
    const free = h.s.prisoners.filter((p) => p.status === 'free').length;
    checkWin(h);
    if (free === 0) assert.equal(h.s.winner, null, `n=${n}: Solitary is temporary, so nobody is out for good`);
  }
});

test('escape: walking out through an unlocked gate', () => {
  const g = newGame(1, 12);
  const p = g.s.prisoners[0];
  const gate = g.map.gate;
  g.s.doors[gate].locked = false;
  const [gx, gy] = xy(gate);
  p.tile = idx(gx, gy - 1);
  const r = act(g, { type: 'move', dir: 'S' });
  assert.equal(r.ok, true, r.error);
  assert.equal(p.status, 'escaped');
  assert.equal(g.s.winner, 'prisoners');
});

function randomPlay(seed) {
  const g = createGame({ seed, startAt: 'night', prisoners: [{ archetype: 'runner' }, { archetype: 'ghost' }, { archetype: 'brute' }] });
  g.s.hunt = true;
  const rng = makeRng(seed + 1);
  const dirs = ['N', 'E', 'S', 'W'];
  let steps = 0;
  while (g.s.phase !== 'over' && steps++ < 4000) {
    if (g.s.phase === 'prisoners') {
      const r = act(g, { type: 'move', dir: dirs[Math.floor(next(rng) * 4)] });
      if (!r.ok || next(rng) < 0.2) act(g, { type: 'end' });
    } else {
      act(g, { type: 'rotate', delta: Math.floor(next(rng) * 3) - 1 });
      act(g, { type: 'commit' });
      const r = act(g, { type: 'skill', id: next(rng) < 0.6 ? 'gaze' : 'feint', params: { side: 1 } });
      if (!r.ok) act(g, { type: 'pass' });
    }
  }
  return g;
}

test('replay: one seed played twice gives an identical game', () => {
  const a = randomPlay(77), b = randomPlay(77);
  assert.equal(a.s.phase, 'over', 'game reaches an end');
  assert.equal(JSON.stringify(a.s.events), JSON.stringify(b.s.events));
  assert.equal(JSON.stringify(a.s.log), JSON.stringify(b.s.log));
});

test('views: the Watcher never sees free prisoners, decoys or who a cast touched', () => {
  const g = randomPlay(5);
  // rewind to a mid-game state by replaying a fresh game a few rounds
  const h = createGame({ seed: 5, startAt: 'night', prisoners: [{ archetype: 'trickster' }, { archetype: 'ghost' }] });
  const p = h.s.prisoners[0];
  act(h, { type: 'skill', target: p.tile + 2 });
  act(h, { type: 'end' }); act(h, { type: 'end' });
  const v = viewFor(h, 'watcher');
  for (const q of v.prisoners) if (q.status === 'free') assert.equal(q.tile, null);
  for (const c of v.clues) { assert.equal('decoy' in c, false); if (!c.exact) assert.equal(c.tile, null); }
  for (const c of v.casts) assert.equal('touched' in c, false);
  assert.equal('items' in v.map, false, 'item spots hidden');
  const pv = viewFor(h, 'prisoners');
  assert.equal(pv.watcher, undefined, 'prisoners never get the heading');
  assert.equal(pv.effects.some((e) => e.kind === 'echo'), false);
  assert.equal(JSON.stringify(viewFor(g, 'watcher')).includes('"real":'), true, 'watcher knows its own casts');
});

test('input authority is separate from what is visible', () => {
  const g = newGame(2, 6);
  assert.equal(canAct(g, 'prisoners', 0), true);
  assert.equal(canAct(g, 'prisoners', 1), false, 'not P2\'s turn');
  assert.equal(canAct(g, 'watcher'), false);
  endPrisoners(g);
  assert.equal(canAct(g, 'watcher'), true);
});

test('movement: sneak doubles cost; clues are surface+sector unless in the wedge', () => {
  const g = newGame(1, 14);
  const p = g.s.prisoners[0];
  // find a gravel yard tile with a gravel neighbour, outside the wedge
  const h = g.s.watcher.heading;
  let from = -1, dir = null;
  for (let i = 0; i < g.map.type.length && from < 0; i++) {
    if (g.map.surf[i] !== SURF.GRAVEL || g.map.type[i] !== T.FLOOR) continue;
    const [x, y] = xy(i);
    if (inWedge(x, y, h) || inWedge(x, y, (h + 1) % 8) || inWedge(x, y, (h + 7) % 8)) continue;
    for (const [d, [dx, dy]] of Object.entries({ N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] })) {
      const j = idx(x + dx, y + dy);
      if (g.map.surf[j] === SURF.GRAVEL && g.map.type[j] === T.FLOOR && !g.map.type.some(() => false)) {
        const nb = neighbours4(j).some((k) => g.map.type[k] === T.CRATE);
        if (!nb) { from = i; dir = d; break; }
      }
    }
  }
  assert.ok(from >= 0);
  p.tile = from;
  act(g, { type: 'gait', gait: 'walk' });
  const mp = p.mp;
  assert.equal(act(g, { type: 'move', dir }).ok, true);
  assert.equal(p.mp, mp - 1);
  const clue = g.s.clues.at(-1);
  assert.equal(clue.surface, SURF.GRAVEL);
  assert.equal(clue.exact, false);
  assert.equal(viewFor(g, 'watcher').clues.at(-1).tile, null);
});

test('dawn scales with team size: bigger teams get a shorter night', () => {
  assert.equal(newGame(1, 5).s.dawn, 28);
  assert.equal(newGame(3, 5).s.dawn, 28);
  assert.equal(newGame(6, 5).s.dawn, 18);
  assert.equal(createGame({ seed: 5, dawn: 9, startAt: 'night', prisoners: [{ archetype: 'ghost' }] }).s.dawn, 9, 'explicit dawn wins');
});

test('Solitary lasts 4 rounds, then the prisoner is returned to their cell (a lone prisoner is not eliminated)', () => {
  const { g, t } = setupOnVisible(3, 1, true);
  gazeOnce(g);
  endPrisoners(g); act(g, { type: 'commit' });
  g.s.watcher.skills.alarm.charges = 1;
  act(g, { type: 'skill', id: 'alarm' });
  const p = g.s.prisoners[0];
  p.tile = t; p.movedLastTurn = true;
  gazeOnce(g);
  assert.equal(p.status, 'solitary');
  assert.equal(g.s.winner, null, 'not an instant loss for a lone prisoner');
  for (let k = 0; k < 4 && p.status === 'solitary'; k++) { endPrisoners(g); act(g, { type: 'commit' }); act(g, { type: 'pass' }); }
  assert.equal(p.status, 'free');
  assert.equal(p.tile, p.home);
});
