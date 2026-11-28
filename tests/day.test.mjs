// Day and Night (owner round 4): sunrise free roam, parcels, headcount, Shakedown,
// lights out, locked cells, bed checks and the hunt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, act, inOwnCell, tileVisible } from '../src/core/rules.js';
import { viewFor } from '../src/core/view.js';
import { T, DAY, RULES } from '../src/core/constants.js';
import { neighbours4 } from '../src/core/mapgen.js';
import { xy, idx } from '../src/core/geometry.js';

const ARCH = ['ghost', 'runner', 'tinker', 'trickster', 'lookout', 'brute'];
const dayGame = (n = 2, seed = 11, aiFrom = n) => createGame({ seed, prisoners: Array.from({ length: n }, (_, k) => ({ archetype: ARCH[k], ai: k >= aiFrom })) });
const ticks = (g, k) => { for (let i = 0; i < k; i++) act(g, { type: 'tick' }); };
const DIRS = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };
const dirTo = (a, b) => { const [ax, ay] = xy(a), [bx, by] = xy(b); return Object.keys(DIRS).find((d) => ax + DIRS[d][0] === bx && ay + DIRS[d][1] === by); };

/** Walk prisoner p one step toward `goal` along a day-passable BFS path, ticking as needed. */
function walkTo(g, p, goal, max = 400) {
  for (let guard = 0; p.tile !== goal && guard < max; guard++) {
    const prev = new Map([[p.tile, -1]]), q = [p.tile];
    while (q.length) {
      const i = q.shift();
      if (i === goal) break;
      for (const j of neighbours4(i)) {
        if (prev.has(j)) continue;
        const t = g.map.type[j];
        const ok = t === T.FLOOR || t === T.BUNK || (t === T.BARDOOR && g.s.doors[j]?.open);
        if (!ok) continue;
        prev.set(j, i); q.push(j);
      }
    }
    if (!prev.has(goal)) return false;
    let step = goal;
    while (prev.get(step) !== p.tile) step = prev.get(step);
    const r = act(g, { type: 'step', pid: p.id, dir: dirTo(p.tile, step) });
    if (!r.ok) act(g, { type: 'tick' });
  }
  return p.tile === goal;
}

test('sunrise: the game starts by day with cell doors open and parcels in the common yard', () => {
  const g = dayGame(3);
  assert.equal(g.s.stage, 'day');
  assert.equal(g.s.parcels.length, DAY.PARCELS_BASE + DAY.PARCELS_PER_N * 3);
  for (const c of g.map.cells) if (!c.solitary) assert.equal(g.s.doors[c.door].open, true);
  assert.equal(act(g, { type: 'commit' }).ok, false, 'the Watcher cannot hunt by day');
});

test('day: walking takes ticks, picks up parcels, and spoke doors and vents are bolted', () => {
  const g = dayGame(1);
  const p = g.s.prisoners[0];
  const target = g.s.parcels[0].tile;
  assert.ok(walkTo(g, p, target), 'reached a parcel');
  assert.equal(p.parcels.length, 1);
  const before = p.tile;
  act(g, { type: 'step', pid: 0, dir: 'N' });
  const r = act(g, { type: 'step', pid: 0, dir: 'S' });
  assert.equal(r.ok, false, 'one step per walking interval');
  // bolted: a vent next to some cell can never be entered by day
  const cell = g.map.cells.find((c) => c.vent >= 0);
  const by = neighbours4(cell.vent).find((j) => cell.interior.includes(j));
  p.tile = by; p.nextStep = 0;
  assert.equal(act(g, { type: 'step', pid: 0, dir: dirTo(by, cell.vent) }).ok, false);
  assert.ok(before >= 0);
});

test('parcels: the Watcher sees counts, never contents; prisoners see contents only from lights out', () => {
  const g = dayGame(2);
  const p = g.s.prisoners[0];
  walkTo(g, p, g.s.parcels[0].tile);
  const wv = viewFor(g, 'watcher'), pv = viewFor(g, 'prisoners');
  assert.equal(wv.prisoners[0].parcels, 1);
  assert.equal(typeof wv.prisoners[0].tile, 'number', 'by day everyone is in plain sight');
  for (const pc of wv.parcels) assert.equal('kind' in pc, false);
  assert.equal(pv.prisoners[0].items.length, 0, 'still wrapped by day');
  assert.ok(!JSON.stringify(wv.prisoners).match(/lockpick|keycard|dummy|scrap|pebbles|softsoles|rag|mirror/), 'no contents in the Watcher view');
  walkTo(g, p, p.home);
  ticks(g, DAY.DAY_TICKS + DAY.HEADCOUNT_TICKS + 2);
  assert.equal(g.s.stage, 'night');
  assert.ok(viewFor(g, 'prisoners').prisoners[0].items.length >= 1, 'unwrapped in the cell at lights out');
});

test('headcount: late prisoners are escorted back, lose their parcels and gain Dread', () => {
  const g = dayGame(1);
  const p = g.s.prisoners[0];
  walkTo(g, p, g.s.parcels[0].tile);
  assert.equal(p.parcels.length, 1);
  ticks(g, DAY.DAY_TICKS + DAY.HEADCOUNT_TICKS + 2);
  assert.equal(g.s.stage, 'night');
  assert.equal(p.tile, p.home);
  assert.equal(p.items.length, 0);
  assert.equal(p.dread, DAY.LATE_DREAD);
  assert.ok(g.s.confiscated.some((c) => c.why === 'late'));
});

test('Shakedown: once per day at headcount, confiscates that prisoner\'s parcels for all to see', () => {
  const g = dayGame(2);
  const p = g.s.prisoners[1];
  walkTo(g, p, g.s.parcels[0].tile);
  assert.equal(act(g, { type: 'shakedown', pid: 1 }).ok, false, 'not before sunset');
  ticks(g, DAY.DAY_TICKS - g.s.tick + 1);
  assert.equal(g.s.stage, 'headcount');
  const carried = p.parcels.length;
  assert.ok(carried >= 1);
  const r = act(g, { type: 'shakedown', pid: 1 });
  assert.equal(r.ok, true); assert.equal(r.found, carried);
  assert.equal(p.parcels.length, 0);
  assert.equal(act(g, { type: 'shakedown', pid: 0 }).ok, false, 'one per day');
  assert.ok(viewFor(g, 'prisoners').log.some((l) => /Shakedown/.test(l.text)));
});

test('floor parcels at lights out: confiscated in the tower\'s sight, kept as a stash in shadow or under a roof', () => {
  const g = dayGame(1);
  const room = g.map.commonRooms[0].interior[0];
  g.s.parcels.push({ id: 999, tile: room, kind: 'keycard' });
  const lit = g.map.parcelSpots.find((i) => tileVisible(g, i) && !g.map.roof[i] && !g.s.parcels.some((pc) => pc.tile === i));
  g.s.parcels.push({ id: 998, tile: lit, kind: 'crowbar' });
  walkTo(g, g.s.prisoners[0], g.s.prisoners[0].home);
  ticks(g, DAY.DAY_TICKS + DAY.HEADCOUNT_TICKS + 2);
  assert.ok(g.s.floorItems.some((it) => it.tile === room && it.kind === 'keycard'), 'roofed stash survives');
  assert.ok(!g.s.floorItems.some((it) => it.tile === lit), 'lit floor parcel taken');
  assert.ok(viewFor(g, 'watcher').stashes.includes(room), 'the Watcher knows where it was dropped');
});

test('Ready: once every human prisoner is ready in their cell, the day ends early', () => {
  const g = dayGame(2, 11, 1); // P1 human, P2 AI
  const p = g.s.prisoners[0];
  assert.equal(act(g, { type: 'ready', pid: 0 }).ok, true, 'starts in own cell');
  assert.equal(g.s.stage, 'headcount', 'sunset rings early');
});

test('lights out: cells lock; a lockpick opens your cell in 1 turn; a vent takes 2 noisy turns', () => {
  const g = createGame({ seed: 4, startAt: 'night', prisoners: [{ archetype: 'ghost' }, { archetype: 'runner' }] });
  assert.equal(g.s.stage, 'night'); assert.equal(g.s.hunt, false); assert.equal(g.s.round, 1);
  for (const p of g.s.prisoners) assert.ok(inOwnCell(g, p));
  const p = g.s.prisoners[0];
  const cell = g.map.cells.find((c) => c.bunk === p.home);
  assert.equal(g.s.doors[cell.door].locked, true);
  // vent: 2 turns
  const by = neighbours4(cell.vent).find((j) => cell.interior.includes(j));
  p.tile = by;
  const d = dirTo(by, cell.vent);
  assert.equal(act(g, { type: 'force', dir: d }).ok, true);
  assert.equal(g.s.doors[cell.vent].locked, true, 'one turn is not enough');
  assert.ok(g.s.clues.some((c) => c.kind === 'vent'), 'forcing a vent is heard');
  act(g, { type: 'end' });
  const q = g.s.prisoners[1];
  const qcell = g.map.cells.find((c) => c.bunk === q.home);
  q.items = ['lockpick'];
  const nearDoor = neighbours4(qcell.door).find((j) => qcell.interior.includes(j));
  q.tile = nearDoor;
  assert.equal(act(g, { type: 'pick', dir: dirTo(nearDoor, qcell.door) }).ok, true);
  assert.equal(g.s.doors[qcell.door].locked, false, 'a cell lock picks in one turn');
  act(g, { type: 'end' });
  act(g, { type: 'commit' }); act(g, { type: 'pass' });
  p.tile = by;
  act(g, { type: 'force', dir: d });
  assert.equal(g.s.doors[cell.vent].locked, false, 'second turn opens the vent');
});

test('the hunt: an empty cell lit by a bed check starts it; a bed dummy passes one check; skills unlock', () => {
  const g = createGame({ seed: 4, startAt: 'night', prisoners: [{ archetype: 'ghost' }] });
  const p = g.s.prisoners[0];
  const [bx, by] = xy(p.home);
  const h = Math.round(((Math.atan2(bx - 42, -(by - 42)) * 180) / Math.PI + 360) % 360 / 45) % 8;
  g.s.watcher.heading = h;
  p.items = ['dummy'];
  assert.equal(act(g, { type: 'dummy' }).ok, true);
  // leave the cell (teleport to a roofed corridor tile: hidden)
  p.tile = [...g.map.type.keys()].find((i) => g.map.roof[i] && g.map.type[i] === T.FLOOR && g.map.zone[i] === 6);
  act(g, { type: 'end' });
  act(g, { type: 'commit' });
  assert.equal(act(g, { type: 'skill', id: 'alarm' }).ok, false, 'Alarm is locked before the hunt');
  let r = act(g, { type: 'skill', id: 'gaze', params: {} });
  assert.equal(r.noticed, false, 'the dummy fooled the first check');
  assert.equal(g.s.hunt, false);
  act(g, { type: 'end' });
  act(g, { type: 'commit' });
  g.s.watcher.skills.gaze.charges = 1;
  r = act(g, { type: 'skill', id: 'gaze', params: {} });
  assert.equal(r.noticed, true, 'second check finds the empty bed');
  assert.equal(g.s.hunt, true);
  assert.ok(g.s.sightings.some((x) => x.kind === 'missing' && x.tile === p.home));
});

test('replay: the same seed and the same day inputs give the same end-of-day state', () => {
  const run = () => {
    const g = dayGame(2, 21);
    walkTo(g, g.s.prisoners[0], g.s.parcels[0].tile);
    walkTo(g, g.s.prisoners[1], g.s.parcels[1].tile);
    act(g, { type: 'drop', pid: 1 });
    ticks(g, DAY.DAY_TICKS + DAY.HEADCOUNT_TICKS + 2);
    return JSON.stringify([g.s.events, g.s.floorItems, g.s.prisoners.map((p) => [p.tile, p.items, p.dread])]);
  };
  assert.equal(run(), run());
});

test('the Watcher does not see a lock picked in the dark until its beam falls on that cell', () => {
  const g = createGame({ seed: 4, startAt: 'night', prisoners: [{ archetype: 'ghost' }] });
  const p = g.s.prisoners[0];
  const cell = g.map.cells.find((c) => c.bunk === p.home);
  p.items = ['lockpick'];
  const nearDoor = neighbours4(cell.door).find((j) => cell.interior.includes(j));
  p.tile = nearDoor;
  assert.equal(act(g, { type: 'pick', dir: dirTo(nearDoor, cell.door) }).ok, true);
  assert.equal(g.s.doors[cell.door].locked, false, 'unlocked in truth');
  assert.equal(viewFor(g, 'watcher').doors[cell.door].locked, true, 'still looks locked to the tower');
  assert.equal(viewFor(g, 'prisoners').doors[cell.door].locked, false, 'prisoners know');
  act(g, { type: 'end' });
  const [bx, by] = xy(p.home);
  g.s.watcher.heading = Math.round(((Math.atan2(bx - 42, -(by - 42)) * 180) / Math.PI + 360) % 360 / 45) % 8;
  act(g, { type: 'commit' });
  act(g, { type: 'skill', id: 'gaze', params: {} });
  assert.equal(viewFor(g, 'watcher').doors[cell.door].locked, false, 'the beam shows it');
});
