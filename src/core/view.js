// Per-role projections of the game state. The UI, the audio cues and the AIs
// read ONLY these views, never `game.s`, so a hidden fact cannot leak through
// a side channel. "What may this viewer see" lives here; "may this viewer act"
// is a separate check (see canAct).
import { WATCHER_SKILLS, WATCHER_SKILL_ORDER, PRISONER_SKILLS, chargeDisplay } from './skills.js';
import { ARCHETYPES, DAY } from './constants.js';
import { escapeTarget } from './rules.js';

function publicMap(map) {
  const { items, ...rest } = map; // initial item spots are not public
  return rest;
}

function common(game) {
  const { s } = game;
  return {
    seed: s.seed, round: s.round, dawn: s.dawn, phase: s.phase,
    turnPid: s.phase === 'prisoners' ? s.prisoners[s.turn]?.id ?? null : null,
    need: escapeTarget(s), total: s.prisoners.length,
    winner: s.winner, endReason: s.endReason,
    doors: structuredClone(s.doors), windows: { ...s.windows }, boarded: { ...(s.boarded || {}) },
    announcements: s.announcements.map((a) => ({ ...a })),
    // day and night: all public. Parcel CONTENTS are never in here.
    stage: s.stage, tick: s.tick, dayTicks: DAY.DAY_TICKS, headcountEnd: s.headcountEnd,
    hunt: s.hunt, huntRound: s.huntRound, shakedownUsed: s.shakedownUsed, shakedown: s.shakedown ? { ...s.shakedown } : null,
    parcels: s.parcels.map((pc) => ({ id: pc.id, tile: pc.tile })),
    stashes: [...s.stashes],
    confiscated: s.confiscated.map((c) => ({ ...c })),
  };
}
const isDay = (s) => s.stage === 'day' || s.stage === 'headcount';

export function viewFor(game, role) {
  const { s, map } = game;
  if (role === 'spectator') return { role, ...common(game), map, full: structuredClone(s) };
  if (role === 'watcher') {
    const w = s.watcher;
    return {
      role, ...common(game), map: publicMap(map),
      // cell doors and vents as last seen in the beam, not as they are now
      doors: Object.fromEntries(Object.entries(structuredClone(s.doors)).map(([k, d]) => [k, s.doorSeen?.[k] ? { ...d, ...s.doorSeen[k] } : d])),
      watcher: {
        heading: w.heading, pending: w.pending, committed: w.committed, used: w.used,
        skills: Object.fromEntries(WATCHER_SKILL_ORDER.map((id) => [id, {
          id, ...WATCHER_SKILLS[id], ...chargeDisplay(w.skills[id], s.round, id, s.seed),
          lastGrade: w.skills[id].lastUse && w.skills[id].lastUse.round < s.round ? w.skills[id].lastUse.grade : null,
        }])),
      },
      prisoners: s.prisoners.map((p) => ({
        id: p.id, name: p.name, archetype: p.archetype, status: p.status, hunted: p.hunted,
        // by day everyone is in plain sight; at night only Solitary is known
        tile: isDay(s) || p.status === 'solitary' ? p.tile : null, exitVia: p.exitVia, home: p.home, // the warden knows every prisoner's cell
        parcels: p.parcels.length, ready: p.ready,
      })),
      clues: s.clues.map((c) => ({
        id: c.id, round: c.round, pid: c.pid, kind: c.kind, surface: c.surface, sector: c.sector,
        exact: c.exact, tile: c.exact ? c.tile : null,
      })),
      sightings: s.sightings.map((x) => ({ ...x })),
      casts: s.casts.map((c) => ({ id: c.id, round: c.round, centerDeg: c.centerDeg, real: c.real,
        spotted: [...c.spotted], caught: [...c.caught], sentBack: [...(c.sentBack || [])] })),
      effects: s.effects.map((e) => ({ ...e })),
      bedChecks: s.bedChecks.map((b) => ({ round: b.round, castId: b.castId, cells: b.cells.map((c) => ({ ...c })) })),
      log: s.log.filter((l) => l.vis !== 'prisoners').map((l) => ({ ...l })),
    };
  }
  // prisoners (shared team view)
  return {
    role: 'prisoners', ...common(game), map: publicMap(map),
    prisoners: s.prisoners.map((p) => ({
      id: p.id, name: p.name, archetype: p.archetype, ai: p.ai, status: p.status, tile: p.tile,
      hunted: p.hunted, dread: p.dread, panic: p.panic, items: [...p.items], gait: p.gait, mp: p.mp,
      moved: p.moved, acted: p.acted, holdStill: p.holdStill, sprinting: p.sprinting, pick: p.pick ? { ...p.pick } : null,
      pry: p.pry, exitVia: p.exitVia, home: p.home,
      parcels: p.parcels.length, ready: p.ready, dummyOnBunk: p.dummyOnBunk, force: p.force ? { ...p.force } : null, nextStep: p.nextStep,
      skill: { id: ARCHETYPES[p.archetype].skill, ...PRISONER_SKILLS[ARCHETYPES[p.archetype].skill],
        charges: p.skill.charges, eta: p.skill.charges >= 3 ? null : p.skill.need - p.skill.timer },
    })),
    floorItems: s.floorItems.map((it) => ({ ...it })),
    casts: s.casts.map((c) => {
      const mirror = s.mirrors.find((m) => m.castId === c.id);
      const known = c.spotted.length || c.caught.length || c.sentBack?.length ? true : mirror ? mirror.real : null;
      return { id: c.id, round: c.round, centerDeg: c.centerDeg, touched: [...c.touched],
        spotted: [...c.spotted], caught: [...c.caught], sentBack: [...(c.sentBack || [])], knownReal: known };
    }),
    noises: s.clues.filter((c) => c.round >= s.round - 1).map((c) => ({ round: c.round, pid: c.pid, kind: c.kind, tile: c.tile, decoy: c.decoy })),
    sightings: s.sightings.map((x) => ({ ...x })),
    lookouts: s.lookouts.map((l) => ({ ...l, headings: [...l.headings] })),
    mirrors: s.mirrors.map((m) => ({ ...m })),
    effects: s.effects.filter((e) => e.kind !== 'echo').map((e) => ({ ...e })), // Echo is silent listening
    log: s.log.filter((l) => l.vis !== 'watcher').map((l) => ({ ...l })),
  };
}

/** Input authority: may a viewer with this role act right now? */
export function canAct(game, role, pid = null) {
  const { s } = game;
  if (s.phase === 'over') return false;
  if (role === 'watcher') return s.phase === 'watcher';
  if (role === 'prisoners') return s.phase === 'prisoners' && (pid === null || s.prisoners[s.turn]?.id === pid);
  return false;
}
