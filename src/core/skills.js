// Charge system shared by Watcher and Prisoner skills, plus skill metadata.
import { RULES } from './constants.js';
import { hash } from './rng.js';

export const WATCHER_SKILLS = Object.freeze({
  gaze: { name: 'Gaze', C: 2, start: 1, target: 'beam',
    desc: 'Your real gaze: one beam through every ring, 90° wide at the cells narrowing to 45° at the outer yard. Uncovered prisoners in the open are sent back to their cells; elsewhere they are Spotted, and a second hit sends them back.' },
  feint: { name: 'Feint', C: 1, start: 1, target: 'feint',
    desc: 'A bluff beam 45° to one side of your heading. It looks exactly like a Gaze to prisoners and raises their Dread, but you see nothing.' },
  voice: { name: 'Voice', C: 3, start: 0, target: 'sector',
    desc: 'Announce over the PA: "I see you in ___". Prisoners in that sector gain 2 Dread. You do not learn if it was true.' },
  echo: { name: 'Echo', C: 4, start: 0, target: 'octant',
    desc: 'Listen to one octant. During the next prisoner phase every step there gives you an exact tile, even quiet ones.' },
  lockdown: { name: 'Lockdown', C: 3, start: 1, target: 'octant',
    desc: 'Seal every door in one octant for 2 rounds. The clang is heard by everyone.' },
  floodlight: { name: 'Floodlight', C: 4, start: 0, target: 'sector',
    desc: 'Light one sector for 2 rounds. Wall and crate shadows there no longer hide anyone from your Gaze.' },
  alarm: { name: 'Alarm', C: 8, start: 0, max: 1, target: 'none',
    desc: 'Sirens for the next 2 rounds: everyone hears them, and every real Gaze hit becomes a capture to Solitary. Holds only one charge.' },
});
export const WATCHER_SKILL_ORDER = ['gaze', 'feint', 'voice', 'echo', 'lockdown', 'floodlight', 'alarm'];

export const PRISONER_SKILLS = Object.freeze({
  holdstill: { name: 'Hold Still', C: 3, desc: 'If you do not move this turn, casts treat you as covered until your next turn.' },
  sprint: { name: 'Sprint', C: 3, desc: '+3 movement this turn, but every step is loud.' },
  quickpick: { name: 'Quick Pick', C: 3, desc: 'Open an adjacent lock instantly, no tool needed (not the gate).' },
  decoy: { name: 'Decoy', C: 2, desc: 'Throw a pebble up to 5 tiles. The tower hears a footstep there.' },
  readtower: { name: 'Read the Tower', C: 5, desc: 'Learn which 90° the eye is turned toward (two possible headings). Shared with your team.' },
  shoulder: { name: 'Shoulder', C: 4, desc: 'Break an adjacent locked door or window with brute force. Loud.' },
});

export function newCharge(C, start = 1, max = RULES.MAX_CHARGES) {
  const charges = Math.min(max, start);
  return { C, max, charges, timer: 0, need: C * RULES.CHARGE_GROWTH ** charges, lastUse: null };
}
const maxOf = (c) => c.max ?? RULES.MAX_CHARGES;

/** Advance one tick (one round for the Watcher, one own turn for a prisoner). */
export function tickCharge(c) {
  if (c.charges >= maxOf(c)) { c.timer = 0; return; }
  c.timer += 1;
  if (c.timer >= c.need) {
    c.charges += 1;
    c.timer = 0;
    c.need = c.C * RULES.CHARGE_GROWTH ** c.charges;
    c.blurred = false; // the accuracy-scaled timer has resolved
  }
}

/** Spend one charge. `mult` is the accuracy multiplier (1 for prisoners). */
export function spendCharge(c, mult = 1, round = 0, grade = null) {
  if (c.charges <= 0) return false;
  c.charges -= 1;
  c.timer = 0;
  c.need = Math.max(1, Math.ceil(c.C * RULES.CHARGE_GROWTH ** c.charges * mult));
  c.lastUse = { round, grade };
  c.blurred = true;
  return true;
}

export function gradeAccuracy(dist) {
  if (dist <= RULES.ACC_SHARP) return 'sharp';
  if (dist <= RULES.ACC_NEAR) return 'near';
  return 'wild';
}

/**
 * What the Watcher is shown about a skill's recharge. Accuracy is hidden until
 * later: in the round of use only "recharging"; from the next round a blurred
 * estimate (true remaining +/- 1, deterministic per use).
 */
export function chargeDisplay(c, round, skillId, seed) {
  const full = c.charges >= maxOf(c);
  const remaining = c.need - c.timer;
  if (full) return { charges: c.charges, eta: null, label: 'full' };
  if (c.lastUse && c.lastUse.round === round) return { charges: c.charges, eta: null, label: 'recharging' };
  if (c.blurred && c.lastUse) {
    const j = (hash(`${seed}:${skillId}:${c.lastUse.round}`) % 3) - 1;
    const est = Math.max(1, remaining + j);
    return { charges: c.charges, eta: est, label: `~${est}` };
  }
  return { charges: c.charges, eta: remaining, label: `${remaining}` };
}
