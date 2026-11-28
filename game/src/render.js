// render.js — Three.js 3D presentation of the Opticon world.
// Builds the panopticon (tower, moat, rings, walls, props) once, then updates
// dynamic bits (prisoner avatar, gaze wedge, noise pings, lighting, FoV) each frame.

import * as THREE from "../lib/three.module.js";
import { TILE, OBJ, DIR_VEC } from "./map.js";
import { computeFoV, inWatcherGaze, isLit, VIS, GUARD_ACTION_POINTS, publicClaims } from "./rules.js";

const COLORS = {
  bg: 0x05070d,
  fog: 0x05070d,
  floorA: 0x1b2233,
  floorB: 0x141a29,
  wall: 0x2b3450,
  wallTop: 0x445070,
  moat: 0x090d18,
  tower: 0x2a2f45,
  towerEye: 0xff4d5e,
  prisoner: 0x5ad4e6,
  exit: 0x59f7a6,
  door: 0xb9793f,
  doorOpen: 0x5a3a22,
  glass: 0x7fc8ff,
  lampOn: 0xffd98a,
  lampOff: 0x40465a,
  gaze: 0x4a8ef7,
  bluff: 0xf7c14a,
  noise: 0xff5757,
  pathPreview: 0xf5e6a8,
  item: 0xffc75a,
  captureFlash: 0xffffff,
  guard: 0xff5c1a,
};

// World scale: one grid tile == TILE_W world units.
// Per-kind item silhouettes. Shape carries the meaning at distance where
// colour alone washes out, and colour separates them up close.
const ITEM_LOOK = {
  distract: { color: 0xffd166, geo: () => new THREE.SphereGeometry(0.2, 12, 10) },      // bell
  muffle:   { color: 0xc792ea, geo: () => new THREE.TorusGeometry(0.17, 0.07, 8, 16) }, // cloth loop
  lockpick: { color: 0x7fd1ff, geo: () => new THREE.ConeGeometry(0.16, 0.42, 4) },      // key spike
  cutters:  { color: 0xff8b6b, geo: () => new THREE.OctahedronGeometry(0.22) },         // blades
  feather:  { color: 0xffd76a, geo: () => new THREE.CylinderGeometry(0.02, 0.12, 0.5, 6) }, // quill
  // Custody kit. Deliberately cool/pale against the warm tools above, so a
  // glance across the floor separates "something to use now" from "insurance
  // for the worst case" without reading a single label.
  shim:     { color: 0xb9c6e4, geo: () => new THREE.TorusKnotGeometry(0.12, 0.035, 48, 6) }, // twisted pin
  transfer: { color: 0xe8e2c8, geo: () => new THREE.BoxGeometry(0.30, 0.02, 0.22) },         // sheet of paper
  flare:    { color: 0xff5a2b, geo: () => new THREE.CylinderGeometry(0.07, 0.07, 0.42, 8) }, // stick
  _default: { color: 0xffc75a, geo: () => new THREE.OctahedronGeometry(0.22) },
};

const TILE_W = 1;
const WALL_H = 1.1;
const FLOOR_H = 0.12;

// Frame-rate-independent smoothing factor (Brain dog#E10: a fixed per-frame
// fraction converges ~2x faster at 60fps than 30fps and jerks on frame
// spikes). `tau` is a time constant in seconds — larger = slower to catch up.
function smoothing(dt, tau) {
  return 1 - Math.exp(-dt / tau);
}

function easeInOutQuad(t) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = false;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(COLORS.bg);
    this.scene.fog = new THREE.Fog(COLORS.fog, 14, 42);

    this.camera = new THREE.PerspectiveCamera(55, 1, 0.1, 500);
    this.camera.position.set(0, 22, 20);
    this.camera.lookAt(0, 0, 0);

    // Camera rig state (smoothed).
    this.camTarget = new THREE.Vector3(0, 0, 0);
    this.camPos = new THREE.Vector3(0, 22, 20);
    this.viewMode = "prisoner"; // "prisoner" | "watcher" | "overview"
    this.orbit = { az: 0.6, el: 0.9, dist: 16 };

    // Lighting.
    const amb = new THREE.AmbientLight(0x33406a, 0.7);
    this.scene.add(amb);
    const key = new THREE.DirectionalLight(0x9fb4ff, 0.5);
    key.position.set(6, 18, 8);
    this.scene.add(key);
    this.ambient = amb;

    this.groups = {};
    this.dynamicLights = [];
    this.time = 0;

    this._onResize = () => this.resize();
    window.addEventListener("resize", this._onResize);
    this.resize();
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // Convert grid coords → world position (centered on tower).
  worldX(gx) {
    return (gx - this.center.x) * TILE_W;
  }
  worldZ(gy) {
    return (gy - this.center.y) * TILE_W;
  }

  // Which world cardinal (0=N,1=E,2=S,3=W) currently points toward the given
  // SCREEN direction (0=up, 1=right, 2=down, 3=left)?
  //
  // A d-pad is a spatial control: "up" means the top of the screen, not a
  // fixed compass bearing. The camera here is never at a fixed bearing — the
  // Watcher view swings to face the gaze and the other views orbit freely —
  // so a hardcoded up=North sends guards somewhere other than where the
  // player pointed as soon as the camera has turned.
  //
  // Resolved by PROJECTING each world cardinal through the live camera and
  // picking the one whose on-screen direction best matches the requested one,
  // rather than deriving it from the camera's yaw: projection is the same
  // transform that put the map on screen in the first place, so it stays
  // correct for any camera pose without a separate handedness/sign
  // convention to get wrong (and to silently invert).
  // `originTile` is the map tile the direction is being given FROM, defaulting
  // to the map centre. It matters under a perspective camera: the on-screen
  // direction of world-North is not the same at the top of the map as at the
  // bottom, so a prisoner near the edge resolving their own move against the
  // tower's tile can pick the neighbouring cardinal. The Watcher's controls
  // genuinely act from the tower, so they keep the default.
  screenDirToWorld(screenDir, originTile = null) {
    const want = [
      { x: 0, y: 1 },  // up    (NDC y is +up)
      { x: 1, y: 0 },  // right
      { x: 0, y: -1 }, // down
      { x: -1, y: 0 }, // left
    ][screenDir];
    if (!want || !this.camera) return screenDir;
    this.camera.updateMatrixWorld();
    const from = originTile || this.center;
    const originV = new THREE.Vector3(this.worldX(from.x), 0, this.worldZ(from.y));
    const origin = originV.clone().project(this.camera);
    let best = screenDir;
    let bestDot = -Infinity;
    for (let d = 0; d < 4; d++) {
      const v = DIR_VEC[d];
      const probe = new THREE.Vector3(
        originV.x + v.dx * TILE_W * 4,
        0,
        originV.z + v.dy * TILE_W * 4
      ).project(this.camera);
      let dx = probe.x - origin.x;
      let dy = probe.y - origin.y;
      const len = Math.hypot(dx, dy);
      if (!len || !Number.isFinite(len)) continue;
      dx /= len; dy /= len;
      const dot = dx * want.x + dy * want.y;
      if (dot > bestDot) { bestDot = dot; best = d; }
    }
    return best;
  }

  dispose() {
    window.removeEventListener("resize", this._onResize);
    this.renderer.dispose();
  }

  // Build the static world from a map. Call once per new game.
  buildWorld(game) {
    // clear previous
    for (const k of Object.keys(this.groups)) {
      this.scene.remove(this.groups[k]);
    }
    for (const l of this.dynamicLights) this.scene.remove(l.light);
    this.dynamicLights = [];
    this.groups = {};

    const map = game.map;
    this.center = map.center;
    const size = map.size;

    // --- Count tile categories for instancing.
    const floors = [];
    const walls = [];
    let moatCount = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const t = map.tiles[y][x];
        if (t === TILE.FLOOR) floors.push({ x, y });
        // A window tile gets its own translucent pane prop below, not the
        // solid wall block — the two would otherwise overlap at the same cell.
        else if (t === TILE.WALL && map.objects[y][x] !== OBJ.GLASS) walls.push({ x, y });
        else if (t === TILE.MOAT) moatCount++;
      }
    }
    // Walls includes the outer border (TILE.WALL). Also gather TOWER separately.

    // --- Floor instanced mesh (colored by ring parity).
    const floorGeo = new THREE.BoxGeometry(TILE_W * 0.98, FLOOR_H, TILE_W * 0.98);
    const floorMat = new THREE.MeshLambertMaterial({ vertexColors: false });
    floorMat.color = new THREE.Color(0xffffff);
    const floorMesh = new THREE.InstancedMesh(floorGeo, floorMat, floors.length);
    floorMesh.instanceColor = new THREE.InstancedBufferAttribute(
      new Float32Array(floors.length * 3),
      3
    );
    const m4 = new THREE.Matrix4();
    const col = new THREE.Color();
    this.floorIndex = new Map(); // "x,y" -> instance id
    floors.forEach((f, i) => {
      m4.makeTranslation(this.worldX(f.x), -FLOOR_H / 2, this.worldZ(f.y));
      floorMesh.setMatrixAt(i, m4);
      const ring = map.ring[f.y][f.x];
      col.setHex(ring % 2 === 1 ? COLORS.floorA : COLORS.floorB);
      floorMesh.setColorAt(i, col);
      this.floorIndex.set(`${f.x},${f.y}`, i);
    });
    floorMesh.instanceMatrix.needsUpdate = true;
    if (floorMesh.instanceColor) floorMesh.instanceColor.needsUpdate = true;
    this.floorMesh = floorMesh;
    this.floorBaseColors = floors.map((f) =>
      map.ring[f.y][f.x] % 2 === 1 ? COLORS.floorA : COLORS.floorB
    );
    this.floors = floors;
    this.groups.floor = floorMesh;
    this.scene.add(floorMesh);

    // --- Wall instanced mesh.
    const wallGeo = new THREE.BoxGeometry(TILE_W, WALL_H, TILE_W);
    const wallMat = new THREE.MeshLambertMaterial({ color: COLORS.wall });
    const wallMesh = new THREE.InstancedMesh(wallGeo, wallMat, walls.length);
    walls.forEach((w, i) => {
      m4.makeTranslation(this.worldX(w.x), WALL_H / 2, this.worldZ(w.y));
      wallMesh.setMatrixAt(i, m4);
    });
    wallMesh.instanceMatrix.needsUpdate = true;
    this.groups.wall = wallMesh;
    this.scene.add(wallMesh);

    // --- Moat: a single dark recessed ring plane approximated by boxes band.
    const moatGeo = new THREE.BoxGeometry(TILE_W, 0.05, TILE_W);
    const moatMat = new THREE.MeshBasicMaterial({ color: COLORS.moat });
    const moatMesh = new THREE.InstancedMesh(moatGeo, moatMat, moatCount);
    let mi = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (map.tiles[y][x] === TILE.MOAT) {
          m4.makeTranslation(this.worldX(x), -0.25, this.worldZ(y));
          moatMesh.setMatrixAt(mi++, m4);
        }
      }
    }
    moatMesh.instanceMatrix.needsUpdate = true;
    this.groups.moat = moatMesh;
    this.scene.add(moatMesh);

    // --- Tower: central pillar with an "eye" that shows facing.
    const towerGroup = new THREE.Group();
    const towerR = (map.cfg.towerRadius + 0.5) * TILE_W;
    const towerGeo = new THREE.CylinderGeometry(towerR, towerR * 1.05, WALL_H * 3.4, 10);
    const towerMat = new THREE.MeshLambertMaterial({ color: COLORS.tower });
    const towerMesh = new THREE.Mesh(towerGeo, towerMat);
    towerMesh.position.set(this.worldX(this.center.x), WALL_H * 1.7, this.worldZ(this.center.y));
    towerGroup.add(towerMesh);

    // Eye beacon (rotates to facing).
    const eyeGeo = new THREE.SphereGeometry(towerR * 0.5, 16, 12);
    const eyeMat = new THREE.MeshBasicMaterial({ color: COLORS.towerEye });
    const eye = new THREE.Mesh(eyeGeo, eyeMat);
    eye.position.set(0, WALL_H * 3.4, 0);
    towerMesh.add(eye);
    this.eye = eye;
    const eyeLight = new THREE.PointLight(COLORS.towerEye, 1.2, 18, 2);
    eyeLight.position.copy(eye.position);
    towerMesh.add(eyeLight);
    this.eyeLight = eyeLight;

    this.towerMesh = towerMesh;
    this.groups.tower = towerGroup;
    this.scene.add(towerGroup);

    // --- Props (doors, windows, switches, lamps, exit) as small meshes.
    this.props = { doors: new Map(), windows: new Map(), switches: [], lamps: new Map(), items: new Map(), exit: null };
    const propGroup = new THREE.Group();

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const o = map.objects[y][x];
        const t = map.tiles[y][x];
        const wx = this.worldX(x);
        const wz = this.worldZ(y);
        if (o === OBJ.DOOR) {
          const d = new THREE.Mesh(
            new THREE.BoxGeometry(TILE_W * 0.9, WALL_H * 0.9, TILE_W * 0.28),
            new THREE.MeshLambertMaterial({ color: COLORS.door })
          );
          d.position.set(wx, WALL_H * 0.45, wz);
          propGroup.add(d);
          this.props.doors.set(`${x},${y}`, d);
        } else if (o === OBJ.GLASS && t === TILE.WALL) {
          // A translucent pane filling the wall gap — hidden once broken
          // (see update()'s windows loop), revealing the passage underneath.
          const wmesh = new THREE.Mesh(
            new THREE.BoxGeometry(TILE_W * 0.92, WALL_H * 0.92, TILE_W * 0.14),
            new THREE.MeshPhysicalMaterial({
              color: COLORS.glass, transparent: true, opacity: 0.5,
              roughness: 0.1, metalness: 0, side: THREE.DoubleSide,
            })
          );
          wmesh.position.set(wx, WALL_H * 0.46, wz);
          propGroup.add(wmesh);
          this.props.windows.set(`${x},${y}`, wmesh);
        } else if (o === OBJ.ITEM) {
          // Every item kind gets its OWN silhouette and colour. A single
          // shared token told you "something is here" but not WHAT, so you
          // couldn't decide whether a detour was worth the noise until you
          // were standing on it — which is the whole decision the item
          // system is supposed to offer.
          const entry = (map.items || []).find((i) => i.x === x && i.y === y);
          const look = ITEM_LOOK[entry && entry.kind] || ITEM_LOOK._default;
          const it = new THREE.Mesh(
            look.geo(),
            new THREE.MeshBasicMaterial({ color: look.color })
          );
          it.position.set(wx, 0.45, wz);
          propGroup.add(it);
          const glow = new THREE.PointLight(look.color, 0.6, 3.4, 2);
          glow.position.set(wx, 0.5, wz);
          propGroup.add(glow);
          // A matching ground ring, readable from the high/overview cameras
          // where a small floating token is easy to miss entirely.
          const ring = new THREE.Mesh(
            new THREE.RingGeometry(0.3, 0.42, 20),
            new THREE.MeshBasicMaterial({
              color: look.color, transparent: true, opacity: 0.45,
              side: THREE.DoubleSide,
            })
          );
          ring.rotation.x = -Math.PI / 2;
          ring.position.set(wx, 0.03, wz);
          propGroup.add(ring);
          this.props.items.set(`${x},${y}`, { mesh: it, light: glow, ring });
        } else if (o === OBJ.SWITCH) {
          const s = new THREE.Mesh(
            new THREE.BoxGeometry(0.22, 0.5, 0.22),
            new THREE.MeshLambertMaterial({ color: 0x8899bb })
          );
          s.position.set(wx, 0.25, wz);
          propGroup.add(s);
          this.props.switches.push({ x, y, mesh: s, group: map.lightGroup[y][x] });
        } else if (o === OBJ.LIGHT) {
          const lampMesh = new THREE.Mesh(
            new THREE.CylinderGeometry(0.16, 0.22, WALL_H * 1.3, 8),
            new THREE.MeshBasicMaterial({ color: COLORS.lampOn })
          );
          lampMesh.position.set(wx, WALL_H * 0.65, wz);
          propGroup.add(lampMesh);
          const group = map.lightGroup[y][x];
          const pl = new THREE.PointLight(COLORS.lampOn, 1.0, 6 * TILE_W, 2);
          pl.position.set(wx, WALL_H * 1.1, wz);
          propGroup.add(pl);
          this.dynamicLights.push({ group, light: pl, mesh: lampMesh });
          this.props.lamps.set(`${x},${y}`, { mesh: lampMesh, light: pl, group });
        } else if (o === OBJ.EXIT) {
          const ex = new THREE.Mesh(
            new THREE.TorusGeometry(0.34, 0.09, 8, 20),
            new THREE.MeshBasicMaterial({ color: COLORS.exit })
          );
          ex.rotation.x = Math.PI / 2;
          ex.position.set(wx, 0.5, wz);
          propGroup.add(ex);
          const beam = new THREE.Mesh(
            new THREE.CylinderGeometry(0.3, 0.3, WALL_H * 5, 12, 1, true),
            new THREE.MeshBasicMaterial({
              color: COLORS.exit,
              transparent: true,
              opacity: 0.14,
              side: THREE.DoubleSide,
            })
          );
          beam.position.set(wx, WALL_H * 2.5, wz);
          propGroup.add(beam);
          const exLight = new THREE.PointLight(COLORS.exit, 0.8, 10, 2);
          exLight.position.set(wx, 1.4, wz);
          propGroup.add(exLight);
          this.props.exit = { mesh: ex, beam, light: exLight };
        }
      }
    }
    this.groups.props = propGroup;
    this.scene.add(propGroup);

    // --- Prisoner avatars — one per prisoner in this game (AI companions
    // included), each with its own walk-queue so a committed human move and
    // an AI companion's move never fight over shared position/animation state.
    this.avatars = game.prisoners.map(() => {
      const group = new THREE.Group();
      const body = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.24, 0.4, 6, 12),
        new THREE.MeshLambertMaterial({ color: COLORS.prisoner, emissive: 0x0a3a44 })
      );
      body.position.y = 0.5;
      group.add(body);
      const halo = new THREE.Mesh(
        new THREE.RingGeometry(0.34, 0.44, 24),
        new THREE.MeshBasicMaterial({ color: COLORS.prisoner, transparent: true, opacity: 0.5, side: THREE.DoubleSide })
      );
      halo.rotation.x = -Math.PI / 2;
      halo.position.y = 0.04;
      group.add(halo);
      const pLight = new THREE.PointLight(COLORS.prisoner, 0.5, 4, 2);
      pLight.position.y = 0.7;
      group.add(pLight);
      // A cage that only appears while this prisoner is in custody. Read from
      // across the map at overview zoom, which the halo colour alone is not —
      // and being able to SEE which teammate is held is what makes walking
      // over to free them a decision rather than a log line.
      const cage = new THREE.Mesh(
        new THREE.CylinderGeometry(0.42, 0.42, 1.0, 10, 1, true),
        new THREE.MeshBasicMaterial({
          color: COLORS.guard, wireframe: true, transparent: true, opacity: 0.85, side: THREE.DoubleSide,
        })
      );
      cage.position.y = 0.5;
      cage.visible = false;
      group.add(cage);
      return {
        group,
        halo,
        cage,
        body,
        pLight,
        // When a committed move covers multiple tiles, the avatar visibly
        // steps through each one in order (with fired arrival events)
        // instead of sliding straight from the old tile to the final one.
        walk: { queue: [], from: null, t: 0, stepDur: 0.22 },
      };
    });
    const avatarGroup = new THREE.Group();
    for (const a of this.avatars) avatarGroup.add(a.group);
    this.groups.avatars = avatarGroup;
    this.scene.add(avatarGroup);

    // --- Dispatched guards: built lazily (they don't exist until the
    // DISPATCH skill is used), synced by id in update() below. A sharp
    // angular silhouette + warning colour reads as "hostile/institutional"
    // against the prisoners' rounded cyan capsules.
    this.guardGroup = new THREE.Group();
    this.groups.guards = this.guardGroup;
    this.scene.add(this.guardGroup);
    this.guardMeshes = new Map(); // id -> { group, light }

    // --- Watcher gaze wedge (a flat sector on the ground).
    this.gazeMesh = this.makeWedge(COLORS.gaze, 0.22);
    this.bluffMesh = this.makeWedge(COLORS.bluff, 0.14);
    this.bluff2Mesh = this.makeWedge(COLORS.bluff, 0.14);
    this.groups.gaze = this.gazeMesh;
    this.groups.bluff = this.bluffMesh;
    this.groups.bluff2 = this.bluff2Mesh;
    this.scene.add(this.gazeMesh);
    this.scene.add(this.bluffMesh);
    this.scene.add(this.bluff2Mesh);

    // --- Noise ping pool.
    this.pings = [];
    const pingGroup = new THREE.Group();
    for (let i = 0; i < 12; i++) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.2, 0.32, 20),
        new THREE.MeshBasicMaterial({ color: COLORS.noise, transparent: true, opacity: 0, side: THREE.DoubleSide })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.visible = false;
      pingGroup.add(ring);
      this.pings.push({ mesh: ring, active: false, t: 0, x: 0, y: 0 });
    }
    this.groups.pings = pingGroup;
    this.scene.add(pingGroup);

    // --- Persistent noise markers (the Watcher's standing intel).
    this.noiseMarks = [];
    const noiseGroup = new THREE.Group();
    for (let i = 0; i < 24; i++) {
      const disc = new THREE.Mesh(
        new THREE.CircleGeometry(0.4, 20),
        new THREE.MeshBasicMaterial({ color: COLORS.noise, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false })
      );
      disc.rotation.x = -Math.PI / 2;
      disc.visible = false;
      noiseGroup.add(disc);
      this.noiseMarks.push(disc);
    }
    this.groups.noiseMarks = noiseGroup;
    this.scene.add(noiseGroup);

    // --- Self-noise markers: a prisoner's OWN feedback ("I heard that") for
    // sound they personally made this turn. Same visual language as the
    // Watcher's noise intel (same color, same shape) — the meaning is
    // identical ("sound happened here"), only who may see it differs. Gated
    // by role (showPrisoner), not camera, and cleared every turn by rules.js.
    this.selfNoiseMarks = [];
    const selfNoiseGroup = new THREE.Group();
    for (let i = 0; i < 12; i++) {
      const disc = new THREE.Mesh(
        new THREE.CircleGeometry(0.4, 20),
        new THREE.MeshBasicMaterial({ color: COLORS.noise, transparent: true, opacity: 0.4, side: THREE.DoubleSide, depthWrite: false })
      );
      disc.rotation.x = -Math.PI / 2;
      disc.visible = false;
      selfNoiseGroup.add(disc);
      this.selfNoiseMarks.push(disc);
    }
    this.groups.selfNoiseMarks = selfNoiseGroup;
    this.scene.add(selfNoiseGroup);

    // --- Staged movement path preview: a trace over dark tiles, not a light
    // source. Pool sized to MP_PER_TURN; markers + connecting line rebuilt
    // only when the staged path actually changes (cheap either way at 3 tiles).
    this.pathMarkers = [];
    const pathGroup = new THREE.Group();
    for (let i = 0; i < 6; i++) {
      const group = new THREE.Group();
      const fill = new THREE.Mesh(
        new THREE.CircleGeometry(0.34, 24),
        new THREE.MeshBasicMaterial({
          color: COLORS.pathPreview,
          transparent: true,
          opacity: 0,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.32, 0.46, 28),
        new THREE.MeshBasicMaterial({
          color: COLORS.pathPreview,
          transparent: true,
          opacity: 0,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      fill.rotation.x = -Math.PI / 2;
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.002;
      group.add(fill);
      group.add(ring);
      group.visible = false;
      pathGroup.add(group);
      this.pathMarkers.push({ group, fill, ring });
    }
    const pathLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: COLORS.pathPreview, transparent: true, opacity: 0.85 })
    );
    pathLine.visible = false;
    pathGroup.add(pathLine);
    this.pathLine = pathLine;
    this.groups.pathPreview = pathGroup;
    this.scene.add(pathGroup);
    this._pathSig = "";

    // Reach radius for gaze wedge = whole play area.
    this.playRadius =
      (map.cfg.towerRadius + map.cfg.moatThickness + map.cfg.ringCount * map.cfg.ringThickness) * TILE_W;

    this.resize();
  }

  makeWedge(color, opacity) {
    // A 90-degree sector fan lying on the ground, apex at tower center.
    const seg = 16;
    const geo = new THREE.BufferGeometry();
    const verts = [0, 0.02, 0];
    const R = 30;
    for (let i = 0; i <= seg; i++) {
      const a = -Math.PI / 4 + (Math.PI / 2) * (i / seg);
      verts.push(Math.sin(a) * R, 0.02, -Math.cos(a) * R);
    }
    const idx = [];
    for (let i = 1; i <= seg; i++) idx.push(0, i, i + 1);
    geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.visible = false;
    return mesh;
  }

  // A dispatched guard: sharp cone body (vs. the prisoners' rounded capsule)
  // in a warning colour, plus a ground ring so it reads from the overview
  // camera the same way item pickups do.
  makeGuardMesh() {
    const group = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.ConeGeometry(0.26, 0.55, 5),
      new THREE.MeshLambertMaterial({ color: COLORS.guard, emissive: 0x3a1200 })
    );
    body.position.y = 0.4;
    group.add(body);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.32, 0.42, 20),
      new THREE.MeshBasicMaterial({ color: COLORS.guard, transparent: true, opacity: 0.55, side: THREE.DoubleSide })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.03;
    group.add(ring);
    const light = new THREE.PointLight(COLORS.guard, 0.7, 4, 2);
    light.position.y = 0.6;
    group.add(light);
    return { group, body, ring, light };
  }

  // Enqueue a sequence of grid tiles {x,y,event} for prisoner `prisonerIndex`'s
  // avatar to visibly walk through in order, starting from `from`. Replaces
  // any prior queue for that specific prisoner only.
  // `stepDur` overrides the per-tile pace. AI companions walk a touch slower
  // than the human's own committed move so their routes are actually
  // readable as movement rather than a blur.
  walkTo(prisonerIndex, from, steps, stepDur) {
    const a = this.avatars[prisonerIndex];
    if (!a) return;
    a.walk.queue = steps.slice();
    a.walk.from = { x: from.x, y: from.y };
    // Start the tween from where the avatar ACTUALLY is, not from where the
    // grid says it should be. The idle path uses exponential smoothing, which
    // is asymptotic and never exactly arrives — so if any frame renders
    // between a sim move and this call, `from` and the rendered position
    // disagree and the tween opens with a jump. Measured in
    // sandbox/smoothing-to-tween-handoff.mjs: up to ~0.85 tiles after a
    // 0.02s idle. Both current callers happen to invoke walkTo in the same
    // tick as the move, so the residual is ~0 today and this changes nothing
    // — it exists so that stops being load-bearing.
    a.walk.fromWorld = { x: a.group.position.x, z: a.group.position.z };
    a.walk.t = 0;
    a.walk.stepDur = stepDur || 0.22;
  }

  // `color` defaults to the noise-ping red; pass COLORS.captureFlash for a
  // distinct white flash at a capture — same pooled ring, own material
  // instance per slot, so recoloring one trigger never bleeds into another.
  triggerPing(x, y, color = COLORS.noise) {
    const slot = this.pings.find((p) => !p.active) || this.pings[0];
    slot.active = true;
    slot.t = 0;
    slot.x = x;
    slot.y = y;
    slot.mesh.material.color.setHex(color);
    slot.mesh.visible = true;
    slot.mesh.position.set(this.worldX(x), 0.05, this.worldZ(y));
  }

  // A capture had no in-world visual moment before this — just a banner and
  // a sound cue, with nothing spatial in the Watcher's own tower view. Reuses
  // the same pooled ping ring, recolored, rather than a whole new effect.
  triggerCaptureFlash(x, y) {
    this.triggerPing(x, y, COLORS.captureFlash);
  }

  setViewMode(mode) {
    this.viewMode = mode;
    // Fog is a claustrophobia tool for the prisoner; the tower views need reach.
    if (mode === "prisoner") {
      this.scene.fog.near = 9;
      this.scene.fog.far = 30;
    } else {
      const r = (this.playRadius || 25) * 3;
      this.scene.fog.near = r * 0.6;
      this.scene.fog.far = r * 2.4;
    }
  }

  // Per-frame update. `game` is current state; `dt` seconds.
  update(game, dt, opts = {}) {
    this.time += dt;
    // Stashed for computeCameraTarget(), which runs on its own from
    // updateCamera() and has no access to this frame's opts.
    this.previewFacing = opts.previewFacing != null ? opts.previewFacing : null;
    const map = game.map;
    // Camera/FoV/path-preview below are about the HUMAN's own vantage point,
    // not whoever's turn is currently resolving — `game.activePrisoner`
    // cycles through AI companions automatically, and following it here
    // would yank the camera onto a teammate mid-turn. The caller (main.js)
    // knows which prisoner is the human's and passes it explicitly.
    const viewedIdx = opts.viewedPrisoner != null ? opts.viewedPrisoner : 0;
    const p = game.prisoners[viewedIdx] || game.prisoners[0];

    // Avatar position, per prisoner: walk a queued path tile-by-tile if one
    // is active for THAT prisoner (a just-committed move — Brain
    // telegraph#E6: the sim already resolved this, only the visual catches
    // up), otherwise smoothly settle toward its real tile (AI moves,
    // teleports, idle). Fairness: the Watcher never sees prisoners directly
    // — `showPrisoner` (decided by the caller) applies to the whole group
    // uniformly, hidden for a pure Watcher or on the Watcher's turn in hotseat.
    const showPrisoner = opts.showPrisoner !== undefined ? opts.showPrisoner : true;
    const arrived = [];
    for (let i = 0; i < game.prisoners.length; i++) {
      const pr = game.prisoners[i];
      const av = this.avatars[i];
      if (!av) continue;
      if (av.walk.queue.length) {
        const target = av.walk.queue[0];
        av.walk.t = Math.min(1, av.walk.t + dt / av.walk.stepDur);
        const te = easeInOutQuad(av.walk.t);
        // First leg interpolates from the avatar's real position (see
        // walkTo); every later leg starts exactly on a tile by construction.
        const fx = av.walk.fromWorld ? av.walk.fromWorld.x : this.worldX(av.walk.from.x);
        const fz = av.walk.fromWorld ? av.walk.fromWorld.z : this.worldZ(av.walk.from.y);
        av.group.position.x = fx + (this.worldX(target.x) - fx) * te;
        av.group.position.z = fz + (this.worldZ(target.y) - fz) * te;
        if (av.walk.t >= 1) {
          av.walk.from = { x: target.x, y: target.y };
          av.walk.fromWorld = { x: this.worldX(target.x), z: this.worldZ(target.y) };
          av.walk.queue.shift();
          av.walk.t = 0;
          arrived.push(target);
        }
      } else {
        const targetAX = this.worldX(pr.x);
        const targetAZ = this.worldZ(pr.y);
        const k = smoothing(dt, 0.1);
        av.group.position.x += (targetAX - av.group.position.x) * k;
        av.group.position.z += (targetAZ - av.group.position.z) * k;
      }
      av.group.visible = showPrisoner && pr.alive && !pr.escaped;
      // Custody: caged, drained of the prisoner's own colour, and spinning
      // slowly so it reads as a live countdown rather than a dead marker.
      const held = pr.custody > 0;
      if (av.cage) {
        av.cage.visible = held;
        if (held) av.cage.rotation.y = this.time * 0.8;
      }
      if (av.body) {
        av.body.material.color.setHex(held ? COLORS.guard : COLORS.prisoner);
        av.body.material.emissive.setHex(held ? 0x3a1200 : 0x0a3a44);
      }
      if (av.pLight) av.pLight.color.setHex(held ? COLORS.guard : COLORS.prisoner);
      av.halo.material.color.setHex(held ? COLORS.guard : COLORS.prisoner);
      // Pulse halo, phase-offset per prisoner so a group doesn't pulse in lockstep.
      av.halo.material.opacity = held
        ? 0.55 + 0.35 * Math.sin(this.time * 6)
        : 0.4 + 0.2 * Math.sin(this.time * 4 + i * 0.7);
    }

    // Eye faces watcher facing; color shifts if it just scanned.
    // `previewFacing` is a STAGED, uncommitted rotation (main.js). Aiming it
    // is only meaningful if the eye and the gaze wedge actually swing to it —
    // previewing a direction you cannot see is the same blind guess the
    // staging exists to remove. The rules still hold the old facing until the
    // player commits; this is presentation only.
    const facing = opts.previewFacing != null ? opts.previewFacing : game.watcher.facing;
    const eyeAngle = [Math.PI, -Math.PI / 2, 0, Math.PI / 2][facing];
    if (this.eye) {
      // Position the eye offset toward facing direction on top of tower.
      const off = (map.cfg.towerRadius + 0.2);
      const v = DIR_VEC[facing];
      const eyeK = smoothing(dt, 0.125);
      this.eye.position.x += (v.dx * off - this.eye.position.x) * eyeK;
      this.eye.position.z += (v.dy * off - this.eye.position.z) * eyeK;
    }

    // Dynamic lights follow light state.
    for (const dl of this.dynamicLights) {
      const on = game.lightState[dl.group];
      dl.light.intensity += ((on ? 1.0 : 0) - dl.light.intensity) * smoothing(dt, 0.167);
      dl.mesh.material.color.setHex(on ? COLORS.lampOn : COLORS.lampOff);
    }

    // Doors: show open/closed.
    for (const [k, mesh] of this.props.doors) {
      const [dx, dy] = k.split(",").map(Number);
      const open = game.openedDoors.has(dy * map.size + dx);
      mesh.visible = !open;
    }

    // Items: spin/bob while present, vanish the moment they're collected
    // (game.takenItems is the authority — the visual never gates the pickup).
    for (const [k, it] of this.props.items) {
      const [ix, iy] = k.split(",").map(Number);
      const gone = game.takenItems && game.takenItems.has(iy * map.size + ix);
      it.mesh.visible = !gone;
      it.light.visible = !gone;
      if (it.ring) it.ring.visible = !gone;
      if (!gone) {
        it.mesh.rotation.y = this.time * 1.6;
        it.mesh.position.y = 0.45 + Math.sin(this.time * 2.4 + ix) * 0.07;
      }
    }

    // Windows: hide the pane once broken (permanent — unlike a door, never
    // toggles back).
    for (const [k, mesh] of this.props.windows) {
      const [wx2, wy2] = k.split(",").map(Number);
      const broken = game.brokenWindows.has(wy2 * map.size + wx2);
      mesh.visible = !broken;
    }

    // Guards (DISPATCH skill): sync by stable id, not position — a guard's
    // (x,y) changes every round via moveGuards(). Visible in every view (not
    // gated like prisoner avatars): unlike the abstract tower gaze, a
    // physically dispatched squad is a real hazard a Prisoner should be able
    // to see coming.
    const liveIds = new Set();
    for (const guard of game.watcher.guards) {
      liveIds.add(guard.id);
      let m = this.guardMeshes.get(guard.id);
      if (!m) {
        m = this.makeGuardMesh();
        this.guardGroup.add(m.group);
        m.group.position.set(this.worldX(guard.x), 0, this.worldZ(guard.y));
        this.guardMeshes.set(guard.id, m);
      }
      const tx = this.worldX(guard.x);
      const tz = this.worldZ(guard.y);
      const k = smoothing(dt, 0.15);
      m.group.position.x += (tx - m.group.position.x) * k;
      m.group.position.z += (tz - m.group.position.z) * k;
      m.body.rotation.y = this.time * 3; // spinning "on alert" tell
      // Action bar as a visible tell: a guard running low burns dimmer and
      // spins its ring tighter, so "this one is nearly recalled" is readable
      // from the board instead of only from the rules.
      const fuel = Math.max(0, Math.min(1, guard.ap / GUARD_ACTION_POINTS));
      m.ring.material.opacity = 0.18 + 0.42 * fuel;
      m.ring.scale.setScalar(0.7 + 0.3 * fuel);
      m.light.intensity = 0.2 + 0.55 * fuel;
    }
    for (const [id, m] of this.guardMeshes) {
      if (liveIds.has(id)) continue;
      this.guardGroup.remove(m.group);
      this.guardMeshes.delete(id);
    }

    // Self-noise: this prisoner's own "I heard that" markers. Role-gated only
    // (showPrisoner), independent of camera — it's private feedback, not tied
    // to a particular viewing angle.
    const selfNoise = opts.selfNoise || [];
    for (let i = 0; i < this.selfNoiseMarks.length; i++) {
      const disc = this.selfNoiseMarks[i];
      const n = selfNoise[i];
      if (opts.showPrisoner && n) {
        disc.visible = true;
        disc.position.set(this.worldX(n.x), 0.055, this.worldZ(n.y));
        disc.material.opacity = 0.3 + 0.1 * Math.sin(this.time * 4 + i);
      } else {
        disc.visible = false;
      }
    }

    // Gaze + bluff wedges: only for whoever is legitimately "being" the Watcher
    // right now (role-gated, not just camera-gated) — a Prisoner-role human
    // must never see the true gaze, even by cycling their own camera to the
    // watcher/overview angle. Also hidden on the ground-level prisoner camera
    // for the legitimate Watcher, for atmosphere/clutter reasons.
    const showGaze = this.viewMode !== "prisoner" && !!opts.showWatcherInfo;
    this.updateWedge(this.gazeMesh, facing, showGaze);
    // Claim wedges are different: a claim is PUBLIC, made to be read by the
    // prisoners it targets. The Watcher sees its live claims beside its gaze;
    // anyone else sees the same claims publicClaims() hands the AI prisoners,
    // in every camera, because on a Prisoner's turn this is the decision.
    const claims = opts.showWatcherInfo
      ? [game.watcher.bluff, game.watcher.bluff2].filter((d) => d != null)
      : publicClaims(game);
    const showClaims = opts.showWatcherInfo ? showGaze : true;
    this.updateWedge(this.bluffMesh, claims[0], showClaims && claims[0] != null);
    this.updateWedge(this.bluff2Mesh, claims[1], showClaims && claims[1] != null);

    // Persistent noise markers — the Watcher's standing intel, same role gate.
    const showNoise = this.viewMode !== "prisoner" && !!opts.showWatcherInfo;
    for (let i = 0; i < this.noiseMarks.length; i++) {
      const disc = this.noiseMarks[i];
      const n = game.noise[i];
      if (showNoise && n) {
        disc.visible = true;
        disc.position.set(this.worldX(n.x), 0.06, this.worldZ(n.y));
        disc.material.opacity = 0.2 + 0.25 * (n.ttl / 2) + 0.08 * Math.sin(this.time * 5 + i);
      } else {
        disc.visible = false;
      }
    }

    // Noise pings expand & fade.
    for (const ping of this.pings) {
      if (!ping.active) continue;
      ping.t += dt;
      const s = 1 + ping.t * 3;
      ping.mesh.scale.set(s, s, s);
      ping.mesh.material.opacity = Math.max(0, 0.8 - ping.t * 0.8);
      if (ping.t > 1) {
        ping.active = false;
        ping.mesh.visible = false;
      }
    }
    // Keep persistent noise markers softly visible in watcher view.

    // FoV darkening (prisoner view only): dim floor tiles outside FoV.
    this.applyFoV(game, p, this.viewMode === "prisoner");

    // Staged path preview (prisoner-view affordance; visible even on dark
    // unlit tiles by design — it traces, it doesn't reveal or emit light).
    this.updatePathPreview(p, opts.stagedPath || []);

    // Camera behaviour — the intro cutscene (if playing) owns the camera
    // outright; normal viewMode-driven follow resumes once it resolves.
    if (this.cutscene) this._advanceCutscene(dt);
    else this.updateCamera(game, p, dt);

    this.renderer.render(this.scene, this.camera);
    return { arrived };
  }

  renderOnce() {
    this.renderer.render(this.scene, this.camera);
  }

  updateWedge(mesh, dir, visible) {
    if (dir == null || !visible) {
      mesh.visible = false;
      return;
    }
    mesh.visible = true;
    mesh.position.set(this.worldX(this.center.x), 0.03, this.worldZ(this.center.y));
    // Wedge default points North (-Z). Rotate to dir.
    const rot = [0, -Math.PI / 2, Math.PI, Math.PI / 2][dir];
    mesh.rotation.set(0, rot, 0);
  }

  // Trace a staged (uncommitted) prisoner path: a ring per tile + a thin line
  // through them, warm and distinct from noise (red) / gaze (blue) / bluff
  // (amber). Purely decorative — MeshBasicMaterial, no PointLight, no effect
  // on isLit()/FoV — so it never "lights" a dark tile, only marks it.
  updatePathPreview(prisoner, path) {
    const sig = path.map((s) => `${s.x},${s.y}`).join("|");
    if (sig === this._pathSig) {
      // Unchanged: just keep the tip pulsing for legibility against a dark floor.
      if (path.length) {
        const tip = this.pathMarkers[path.length - 1];
        const pulse = 0.6 + 0.3 * Math.sin(this.time * 6);
        tip.ring.material.opacity = pulse;
        tip.fill.material.opacity = pulse * 0.35;
      }
      return;
    }
    this._pathSig = sig;

    this.pathMarkers.forEach((m) => {
      m.group.visible = false;
      m.ring.material.opacity = 0;
      m.fill.material.opacity = 0;
    });
    if (!path.length) {
      this.pathLine.visible = false;
      return;
    }

    const pts = [new THREE.Vector3(this.worldX(prisoner.x), 0.06, this.worldZ(prisoner.y))];
    path.forEach((step, i) => {
      const m = this.pathMarkers[i];
      if (m) {
        const isTip = i === path.length - 1;
        m.group.visible = true;
        m.group.position.set(this.worldX(step.x), 0.06, this.worldZ(step.y));
        m.ring.material.opacity = isTip ? 0.9 : 0.55 + 0.1 * i;
        m.fill.material.opacity = isTip ? 0.3 : 0.15 + 0.05 * i;
      }
      pts.push(new THREE.Vector3(this.worldX(step.x), 0.06, this.worldZ(step.y)));
    });

    this.pathLine.geometry.dispose();
    this.pathLine.geometry = new THREE.BufferGeometry().setFromPoints(pts);
    this.pathLine.visible = true;
  }

  applyFoV(game, prisoner, enabled) {
    if (!this.floorMesh) return;
    const col = new THREE.Color();
    if (!enabled) {
      // Full brightness.
      this.floors.forEach((f, i) => {
        col.setHex(this.floorBaseColors[i]);
        this.floorMesh.setColorAt(i, col);
      });
      if (this.floorMesh.instanceColor) this.floorMesh.instanceColor.needsUpdate = true;
      this.ambient.intensity = 0.7;
      return;
    }
    this.ambient.intensity = 0.28;
    const vis = computeFoV(game, prisoner);
    this.floors.forEach((f, i) => {
      const key = `${f.x},${f.y}`;
      const level = vis.get(key);
      let mul;
      if (level === VIS.CLEAR) mul = 1.35;
      else if (level === VIS.FOGGY) mul = 0.9;
      else if (level === VIS.OUTLINE) mul = 0.5;
      else mul = 0.12; // unseen
      col.setHex(this.floorBaseColors[i]).multiplyScalar(mul);
      this.floorMesh.setColorAt(i, col);
    });
    if (this.floorMesh.instanceColor) this.floorMesh.instanceColor.needsUpdate = true;
  }

  // The steady-state camera pos/target for the current viewMode. Pulled out
  // of updateCamera so the intro cutscene's FINAL waypoint can call this
  // exact same formula — skip and full-playback then provably converge on
  // the identical camera state, by construction, not by keeping two
  // hand-tuned camera rigs in sync.
  computeCameraTarget(game, prisoner) {
    const cx = this.worldX(prisoner.x);
    const cz = this.worldZ(prisoner.y);
    const towerX = this.worldX(this.center.x);
    const towerZ = this.worldZ(this.center.y);

    const tPos = new THREE.Vector3();
    const tTarget = new THREE.Vector3();

    if (this.viewMode === "watcher") {
      // High over the tower looking outward toward the facing direction.
      const v = DIR_VEC[this.previewFacing != null ? this.previewFacing : game.watcher.facing];
      tTarget.set(towerX + v.dx * 8, 0, towerZ + v.dy * 8);
      tPos.set(towerX - v.dx * 4, this.playRadius * 1.5 + 6, towerZ - v.dy * 4);
    } else if (this.viewMode === "overview") {
      tTarget.set(towerX, 0, towerZ);
      const a = this.orbit.az;
      const d = this.playRadius * 2.1;
      tPos.set(towerX + Math.sin(a) * d, d * 0.85, towerZ + Math.cos(a) * d);
    } else {
      // Prisoner third-person: behind & above, orbitable.
      const a = this.orbit.az;
      const d = this.orbit.dist;
      const el = this.orbit.el;
      tTarget.set(cx, 0.6, cz);
      tPos.set(
        cx + Math.sin(a) * d * Math.cos(el),
        d * Math.sin(el) + 2,
        cz + Math.cos(a) * d * Math.cos(el)
      );
    }
    return { pos: tPos, target: tTarget };
  }

  updateCamera(game, prisoner, dt) {
    const { pos: tPos, target: tTarget } = this.computeCameraTarget(game, prisoner);
    const k = smoothing(dt, 0.25);
    this.camPos.lerp(tPos, k);
    this.camTarget.lerp(tTarget, k);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camTarget);
  }

  // ---- Intro cutscene ------------------------------------------------
  // A scripted "lay of the land" flythrough played once at game start: wide
  // establishing sweep over the map, the gate, then (Prisoner-side only —
  // see the `showPrisoners` gate below) a close-up on each prisoner's spawn.
  // Driven as ONE continuous exponentially-smoothed chase across a waypoint
  // list rather than discrete hold/move/hold segments (Brain
  // one-continuous-eased-curve-beats-punch-hold-release: a literal flat
  // hold between eased moves reads as mechanical even with smooth edges) —
  // the camera is always still chasing *some* target, and the target simply
  // advances over time, so there's never a dead stop.
  buildIntroWaypoints(game, endCam, showPrisoners) {
    const towerX = this.worldX(this.center.x);
    const towerZ = this.worldZ(this.center.y);
    const r = this.playRadius || 20;
    const waypoints = [];
    waypoints.push({
      pos: new THREE.Vector3(towerX + r * 1.6, r * 1.6 + 4, towerZ + r * 1.8),
      target: new THREE.Vector3(towerX, 0, towerZ),
      dur: 3.0,
    });
    waypoints.push({
      pos: new THREE.Vector3(towerX - r * 1.2, r * 1.0 + 3, towerZ + r * 0.35),
      target: new THREE.Vector3(towerX, 0, towerZ),
      dur: 2.6,
    });
    const exitProp = this.props && this.props.exit;
    if (exitProp) {
      const ep = exitProp.mesh.position;
      waypoints.push({
        pos: new THREE.Vector3(ep.x + 3, 3, ep.z + 3),
        target: new THREE.Vector3(ep.x, 0.6, ep.z),
        dur: 2.2,
      });
    }
    // Per-prisoner close-ups — ONLY when the viewer is legitimately allowed
    // to know where prisoners start (never a Watcher-role human: seeing
    // every spawn up front would hand them perfect intel the fog-of-war
    // design exists specifically to deny — the same class of leak as the
    // HUD/log gating elsewhere in this file).
    if (showPrisoners) {
      for (const pr of game.prisoners) {
        const wx = this.worldX(pr.x);
        const wz = this.worldZ(pr.y);
        waypoints.push({
          pos: new THREE.Vector3(wx + 1.6, 1.4, wz + 1.7),
          target: new THREE.Vector3(wx, 0.6, wz),
          dur: 2.0,
        });
      }
    }
    // Settle into the REAL starting gameplay camera — identical formula the
    // skip path snaps to directly.
    waypoints.push({ pos: endCam.pos.clone(), target: endCam.target.clone(), dur: 1.8 });
    return waypoints;
  }

  // Returns a Promise that resolves when the cutscene finishes (naturally or
  // via skipIntro()). `opts.viewedPrisoner` picks whose eyes the sequence
  // settles into; `opts.showPrisoners` gates the per-spawn close-ups.
  playIntro(game, opts = {}) {
    const viewed = game.prisoners[opts.viewedPrisoner || 0] || game.prisoners[0];
    const endCam = this.computeCameraTarget(game, viewed);
    const waypoints = this.buildIntroWaypoints(game, endCam, !!opts.showPrisoners);
    const totalDur = waypoints.reduce((s, w) => s + w.dur, 0);
    return new Promise((resolve) => {
      this.cutscene = { waypoints, totalDur, elapsed: 0, endCam, resolve };
    });
  }

  // Skip and full playback both terminate by copying the SAME endCam values
  // computed once in playIntro() — provable watch/skip parity by
  // construction, not by two independently-tuned end states.
  skipIntro() {
    if (!this.cutscene) return;
    this._finishCutscene();
  }

  _finishCutscene() {
    const cs = this.cutscene;
    if (!cs) return;
    this.camPos.copy(cs.endCam.pos);
    this.camTarget.copy(cs.endCam.target);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camTarget);
    this.cutscene = null;
    cs.resolve();
  }

  _advanceCutscene(dt) {
    const cs = this.cutscene;
    cs.elapsed += dt;
    if (cs.elapsed >= cs.totalDur) {
      this._finishCutscene();
      return;
    }
    let segStart = 0;
    let seg = cs.waypoints[cs.waypoints.length - 1];
    for (const w of cs.waypoints) {
      if (cs.elapsed <= segStart + w.dur) { seg = w; break; }
      segStart += w.dur;
    }
    // Cheap, map-relative safety floor (not a path-specific hard clamp —
    // every waypoint above is already derived from real map/spawn/gate
    // positions, so this only ever needs to catch a camera dipping below
    // the floor plane, not steer around scripted geometry).
    const k = smoothing(dt, 0.55);
    this.camPos.lerp(seg.pos, k);
    this.camPos.y = Math.max(this.camPos.y, 1.2);
    this.camTarget.lerp(seg.target, k);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camTarget);
  }
}
