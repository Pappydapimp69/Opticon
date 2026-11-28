// ui.js — DOM HUD, menu, overlays, log. Presentation only; main.js drives it.

import { DIRS } from "./map.js";
import { ROUND_LIMIT, publicClaims } from "./rules.js";

export class UI {
  constructor(root) {
    this.root = root;
    this.el = {
      menu: document.getElementById("menu"),
      hud: document.getElementById("hud"),
      turn: document.getElementById("turnLabel"),
      role: document.getElementById("roleLabel"),
      roster: document.getElementById("rosterLabel"),
      facing: document.getElementById("facingLabel"),
      mp: document.getElementById("mpLabel"),
      mpStat: document.getElementById("mpStat"),
      custody: document.getElementById("custodyLabel"),
      custodyStat: document.getElementById("custodyStat"),
      grace: document.getElementById("graceLabel"),
      graceStat: document.getElementById("graceStat"),
      gazeStat: document.getElementById("gazeStat"),
      round: document.getElementById("roundLabel"),
      view: document.getElementById("viewLabel"),
      overlay: document.getElementById("overlay"),
      overlayTitle: document.getElementById("overlayTitle"),
      overlayText: document.getElementById("overlayText"),
      banner: document.getElementById("banner"),
      watcherControls: document.getElementById("watcherControls"),
      prisonerControls: document.getElementById("prisonerControls"),
      hint: document.getElementById("hint"),
    };
    this._bannerTimer = null;
  }

  showMenu() {
    this.el.menu.classList.remove("hidden");
    this.el.hud.classList.add("hidden");
    this.el.overlay.classList.add("hidden");
  }

  showHud() {
    this.el.menu.classList.add("hidden");
    this.el.hud.classList.remove("hidden");
    this.el.overlay.classList.add("hidden");
  }

  // `showWatcherInfo`: only true for whoever is legitimately "being" the
  // Watcher right now. The prisoner must never learn the true gaze this way
  // either — that's the entire point of the asymmetry.
  // `humanControlsTurn`: a DIFFERENT question — is the human the one acting
  // RIGHT NOW (vs an AI opponent, or an AI companion's own turn within a
  // human-Prisoner group)? Gates which touch panel shows: the old code
  // toggled purely on game.turn, so a human Watcher saw the Prisoner's full
  // movement D-pad (and its on-screen hint text) appear during the AI's own
  // turn — controls that would silently no-op if tapped, since input
  // handling is already correctly gated elsewhere, but confusing to see.
  // `previewFacing`: the gaze the player is currently AIMING (a staged, not
  // yet committed rotation), or undefined when there is nothing staged. Shown
  // with a marker so a preview can never be mistaken for the real facing —
  // the whole point of staging is to decide before spending the turn's one
  // rotation, which needs the preview to be visibly provisional.
  // `revealGaze`: a Golden Feather was spent this round, so the TRUE facing
  // is shown to a Prisoner who would normally see "?". Narrower than
  // showWatcherInfo on purpose — it unlocks the facing and nothing else.
  updateHud(game, viewMode, humanRole, showWatcherInfo, humanControlsTurn, previewFacing, revealGaze) {
    const p = game.prisoners[game.activePrisoner] || game.prisoners[0];
    // With AI companions in play, name which one is acting — otherwise a
    // group of 3 reads identically to a lone prisoner on the Turn stat.
    this.el.turn.textContent =
      game.turn === "Prisoner" && game.prisoners.length > 1
        ? `Prisoner ${game.activePrisoner + 1}/${game.prisoners.length}`
        : game.turn;
    this.el.turn.className = "val " + (game.turn === "Watcher" ? "watcher" : "prisoner");
    const staged = previewFacing != null && previewFacing !== game.watcher.facing;
    // The Watcher's public claims. A Prisoner sees these and only these: the
    // bluff exists to be read by the people it is aimed at, and for a long
    // time it reached no human at all (it lived only in the undrawn log).
    const claims = publicClaims(game).map((d) => DIRS[d]).join(" + ");
    this.el.facing.textContent = showWatcherInfo
      ? (staged ? `${DIRS[previewFacing]} ?` : DIRS[game.watcher.facing]) +
        (claims ? `  (claims ${claims})` : "")
      : revealGaze
        ? `${DIRS[game.watcher.facing]} 🪶` + (claims ? `  (claims ${claims})` : "")
        : claims ? `claims ${claims}?` : "?";
    this.el.facing.classList.toggle("staged", !!staged && !!showWatcherInfo);
    this.el.facing.classList.toggle("revealed", !showWatcherInfo && !!revealGaze);
    // The Gaze slot is hidden for a Prisoner (it is a permanent "?"), but a
    // spent feather is exactly the moment it has something to say.
    if (this.el.gazeStat) this.el.gazeStat.classList.toggle("hidden", !showWatcherInfo && !revealGaze && !claims);
    this.el.mp.textContent = "●".repeat(Math.max(0, p.mp)) + "○".repeat(Math.max(0, p.mpMax ? p.mpMax - p.mp : 3 - p.mp));
    // Move is the Prisoner's resource; Gaze is the Watcher's. Showing both to
    // both roles meant a Watcher read a movement meter that was never theirs
    // and a Prisoner read a permanent "?" — two dead slots on a rail that has
    // to fit one line on a phone.
    const humanIsWatcher = humanRole === "Watcher";
    // The processing clock replaces Move while the acting prisoner is held:
    // Move is stuck at ○○○ in a cell and says nothing, while "2 turns left"
    // is the only number the player can still act on.
    const held = !humanIsWatcher && p.custody > 0;
    if (this.el.mpStat) this.el.mpStat.classList.toggle("hidden", humanIsWatcher || held);
    if (this.el.custodyStat) this.el.custodyStat.classList.toggle("hidden", !held);
    if (this.el.custody && held) {
      this.el.custody.textContent = `${p.custody} turn${p.custody === 1 ? "" : "s"}`;
    }
    // Just out of a cell: the eye cannot take them for this many more of their
    // own turns. Never shown at the same time as Held — you are in one state
    // or the other — so the rail never grows a slot.
    const loose = !humanIsWatcher && !held && p.graceTurns > 0;
    if (this.el.graceStat) this.el.graceStat.classList.toggle("hidden", !loose);
    if (this.el.grace && loose) {
      this.el.grace.textContent = `${p.graceTurns} turn${p.graceTurns === 1 ? "" : "s"}`;
    }
    // Show the cap, and warn once it's genuinely close — a limit nobody can
    // see isn't pressure, it's an ambush.
    this.el.round.textContent = `${game.round}/${ROUND_LIMIT}`;
    const left = ROUND_LIMIT - game.round;
    this.el.round.classList.toggle("urgent", left <= 10);
    this.el.view.textContent = viewMode;
    this.el.role.textContent = humanRole;
    this.renderRoster(game);

    const prisonerTurn = game.turn === "Prisoner";
    this.el.prisonerControls.classList.toggle("active", prisonerTurn && humanControlsTurn);
    this.el.watcherControls.classList.toggle("active", !prisonerTurn && humanControlsTurn);
  }

  // `showWatcherInfo`: same gate as updateHud — only true for whoever is
  // legitimately "being" the Watcher right now. A `watcherOnly` log entry
  // (the real rotation) is dropped entirely for anyone else, not just
  // hidden in the HUD — a text log the Prisoner could read was leaking the
  // Watcher's true facing on every rotation.
  // The scrolling event log was removed from the HUD: it competed with the
  // 3D scene for attention and players reported never reading it. The
  // banner + exposure vignette + noise pings carry the same information
  // diegetically. game.log is still maintained in rules.js (it's the
  // authoritative event record the tests assert against, and the
  // `watcherOnly` filtering below is the leak guard), it just isn't drawn.
  renderLog(game, showWatcherInfo) {
    return game.log.filter((l) => !l.watcherOnly || showWatcherInfo);
  }

  // One pip per prisoner: filled = still running, struck = caught, ringed =
  // already out through the gate. Replaces the removed log as the way you
  // learn a companion went down. Hidden entirely for a lone prisoner, where
  // it would just restate the Move stat.
  renderRoster(game) {
    const el = this.el.roster;
    if (!el) return;
    if (game.prisoners.length < 2) {
      el.textContent = "";
      el.parentElement.classList.add("hidden");
      return;
    }
    el.parentElement.classList.remove("hidden");
    el.innerHTML = game.prisoners
      .map((p, i) => {
        // Held is its own state, not a shade of "down" — a companion in a
        // cell is someone you can still walk over and let out, and the roster
        // is the only place a player sees that it happened to someone else.
        const state = p.escaped ? "out" : !p.alive ? "down" : p.custody ? "held" : "run";
        const active = game.turn === "Prisoner" && game.activePrisoner === i ? " act" : "";
        const glyph = p.escaped ? "◎" : !p.alive ? "✕" : p.custody ? "⛓" : "●";
        const title = p.custody
          ? `Prisoner ${i + 1} — held, ${p.custody} turn${p.custody === 1 ? "" : "s"} left`
          : `Prisoner ${i + 1}`;
        return `<span class="pip ${state}${active}" title="${title}">${glyph}</span>`;
      })
      .join("");
  }

  banner(text, cls = "", ms = 1600) {
    const b = this.el.banner;
    b.textContent = text;
    b.className = "banner show " + cls;
    if (this._bannerTimer) clearTimeout(this._bannerTimer);
    this._bannerTimer = setTimeout(() => (b.className = "banner"), ms);
  }

  hint(text) {
    if (this.el.hint) this.el.hint.textContent = text || "";
  }

  // A lesson that ends mid-game (not by a win or a loss) gets its own result
  // screen on the same overlay. "Play again" becomes "Next lesson": main.js
  // has already pointed the config at it.
  lessonComplete(title, nextTitle) {
    this.el.overlay.classList.remove("hidden");
    this.el.overlayTitle.textContent = "LESSON COMPLETE";
    this.el.overlayTitle.className = "escaped";
    this.el.overlayText.textContent = nextTitle
      ? `${title} — done. Next: ${nextTitle}.`
      : `${title} — done. That is every lesson. Pick Prisoner or Watcher on the menu for a real game.`;
    this._setPlayAgain(nextTitle ? "Next lesson" : "Play again");
  }

  _setPlayAgain(label) {
    const b = document.getElementById("btnRestart2");
    if (b) b.textContent = label;
  }

  gameOver(game, meta = {}) {
    this._setPlayAgain(meta.nextLabel || "Play again");
    const won = game.winner === "Prisoner";
    this.el.overlay.classList.remove("hidden");
    this.el.overlayTitle.textContent = won ? "ESCAPED" : game.timedOut ? "TIME UP" : "CAPTURED";
    this.el.overlayTitle.className = won ? "escaped" : "captured";
    const flavor = won
      ? "You slipped past the eye and reached the gate. Freedom."
      : game.timedOut
        ? "Time ran out. Nobody reached the gate — the panopticon holds."
        : "The Watcher's gaze found you. The panopticon holds.";
    const roundWord = game.round === 1 ? "round" : "rounds";
    // What the REST of the group managed. Never the verdict when a human is
    // holding a prisoner — that is decided by their own fate — but it is the
    // difference between walking out alone and walking out last, so it is
    // worth a line.
    const group = game.prisoners.length > 1
      ? (() => {
          const out = game.prisoners.filter((p) => p.escaped).length;
          const taken = game.prisoners.filter((p) => !p.alive).length;
          const n = game.prisoners.length;
          if (out === n) return `All ${n} of you made it out.`;
          if (out === 0) return taken === n ? `The whole group was taken.` : `Nobody else reached the gate.`;
          return `${out} of ${n} got out${taken ? `; ${taken} taken` : ""}.`;
        })()
      : "";
    const stats = `${flavor} (${game.round} ${roundWord}${meta.difficulty ? `, ${meta.difficulty}` : ""})`;
    // The running record is the reason to press Play again, so it belongs on
    // the screen that offers that button — not only back on the menu.
    this.el.overlayText.textContent = [stats, group, meta.record, meta.note].filter(Boolean).join("\n");
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}
