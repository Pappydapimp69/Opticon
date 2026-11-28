import { createGame, act } from '../src/core/rules.js';
import { T, BANDS } from '../src/core/constants.js';
import { xy, radiusOf, inCast, headingAngle } from '../src/core/geometry.js';
import { tileVisible } from '../src/core/rules.js';

export function newGame(n = 1, seed = 7, extra = {}) {
  const arches = ['ghost', 'runner', 'tinker', 'trickster', 'lookout', 'brute'];
  return createGame({ seed, prisoners: Array.from({ length: n }, (_, k) => ({ archetype: arches[k % 6] })), ...extra });
}

/** Ends every remaining prisoner turn this round. */
export function endPrisoners(game) {
  let guard = 20;
  while (game.s.phase === 'prisoners' && guard--) act(game, { type: 'end' });
}

/** Finds an open floor tile in the current heading's wedge at `band` that the tower can see. */
export function visibleTileInCast(game, band, { exclude = [] } = {}) {
  const h = game.s.watcher.heading;
  for (let i = 0; i < game.map.type.length; i++) {
    if (game.map.type[i] !== T.FLOOR || exclude.includes(i)) continue;
    const [x, y] = xy(i);
    if (!inCast(x, y, headingAngle(h), band)) continue;
    if (game.s.prisoners.some((p) => p.tile === i)) continue;
    if (game.map.surf[i] === 'grate') continue;
    if (tileVisible(game, i)) return i;
  }
  return -1;
}

/** Ends the prisoner phase and casts a real Gaze. Tests that are not about
 * charges top the Gaze up so the accuracy timer cannot refuse the cast. */
export function gazeOnce(game, band, { topUp = true } = {}) {
  endPrisoners(game);
  if (topUp && game.s.watcher.skills.gaze.charges < 1) game.s.watcher.skills.gaze.charges = 1;
  act(game, { type: 'commit' });
  return act(game, { type: 'skill', id: 'gaze', params: { band } });
}

export { T, BANDS, radiusOf, xy };
