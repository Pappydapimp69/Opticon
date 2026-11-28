import { createGame, act } from '../src/core/rules.js';
import { T, ZONE, OPEN_ZONES } from '../src/core/constants.js';
import { xy, radiusOf, inBeam, headingAngle } from '../src/core/geometry.js';
import { tileVisible } from '../src/core/rules.js';

/** A game already at night with the hunt on: the setting the night-rule tests are about.
 * Pass { day: true } for a game at sunrise, or { hunt: false } for the quiet night. */
export function newGame(n = 1, seed = 7, extra = {}) {
  const arches = ['ghost', 'runner', 'tinker', 'trickster', 'lookout', 'brute'];
  const { day, hunt = true, ...rest } = extra;
  const g = createGame({ seed, startAt: day ? 'day' : 'night', prisoners: Array.from({ length: n }, (_, k) => ({ archetype: arches[k % 6] })), ...rest });
  if (!day && hunt) g.s.hunt = true;
  return g;
}

/** Ends every remaining prisoner turn this round. */
export function endPrisoners(game) {
  let guard = 20;
  while (game.s.phase === 'prisoners' && guard--) act(game, { type: 'end' });
}

/** Finds a floor tile in the current heading's beam that the tower can see.
 * `open`: true = open ground (atrium/yards), false = indoors but visible (e.g. a cell), undefined = either. */
export function visibleTileInCast(game, { open, exclude = [] } = {}) {
  const h = game.s.watcher.heading;
  for (let i = 0; i < game.map.type.length; i++) {
    if (game.map.type[i] !== T.FLOOR || exclude.includes(i)) continue;
    const [x, y] = xy(i);
    if (!inBeam(x, y, headingAngle(h))) continue;
    if (open !== undefined && OPEN_ZONES.has(game.map.zone[i]) !== open) continue;
    if (game.s.prisoners.some((p) => p.tile === i)) continue;
    if (game.map.surf[i] === 'grate') continue;
    if (tileVisible(game, i)) return i;
  }
  return -1;
}

/** Ends the prisoner phase and casts a real Gaze. Tests that are not about
 * charges top the Gaze up so the accuracy timer cannot refuse the cast. */
export function gazeOnce(game, { topUp = true } = {}) {
  endPrisoners(game);
  if (topUp && game.s.watcher.skills.gaze.charges < 1) game.s.watcher.skills.gaze.charges = 1;
  act(game, { type: 'commit' });
  return act(game, { type: 'skill', id: 'gaze', params: {} });
}

export { T, ZONE, radiusOf, xy };
