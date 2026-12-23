/* The passage behind an open side door: a short corridor that turns a corner.

   Two side doors on one storey join into a passage, and walking into one
   brings you out of the other. From the room you see where it starts: the
   boards run on through the opening into a corridor a little wider and
   taller than the door, kept dimmer than the galleries, with a downlight
   at its turn and more light round the corner from wherever it goes.

   It is built and lit the way the stair hall is (stairs.js), as a piece of
   its own with its own light map. Coordinates are that hall's too: x across
   (the wall's own axis), z away from the room, y up. */

import { Geo, mul, norm, comb, DOWN, disc } from "./geo.js";
import { surface, planeFns, planeMesh, buildSkirting, SKIRT_H, WASH } from "./arch.js";
import { PLASTER_RGB, CEILING_RGB, FLOOR_RGB, OAK_RGB, finished, hexToLinear } from "./materials.js";
import { PLASTER_TILE } from "./textures.js";

const DEEP = 300;            // from the door to the end wall
const TURN = 150;            // the branch round the corner: how wide,
const LEG = 100;             // and how much of it is built
const LEVEL = 0.62;          // how brightly it's lit, the galleries being 1

export function buildPassage(st) {
  const { w, d, room } = st;
  const X = w.a, Z = mul(w.n, -1);
  const H0 = comb(w.O, w.a, d.uc, w.n, -((w.inset || 0) + 2));
  const side = d.end === "b" ? -1 : 1;                   // its two ends turn opposite ways
  const L = (x, y, z) => [H0[0] + X[0] * x * side + Z[0] * z, y, H0[2] + X[2] * x * side + Z[2] * z];
  const D = (x, y, z) => norm([X[0] * x * side + Z[0] * z, y, X[2] * x * side + Z[2] * z]);
  const S = [], plain = [];
  const out = { lights: [], emitters: [], openings: [], signs: [], arts: [] };
  const A = d.ow / 2 + 28, B = A + LEG, H = d.oh + 34, z1 = DEEP - TURN;
  const wallRGB = room.color ? hexToLinear(room.color) : PLASTER_RGB;

  // the corner it turns stands in the light's way
  const p = L(A + 1, 0, -1), q = L(B + 1, H, z1 - 1);
  const occ = [{ min: p.map((v, k) => Math.min(v, q[k])), max: p.map((v, k) => Math.max(v, q[k])) }];

  /* ---- walls, in turn round the plan: [from, to, facing, which ends are
     inside corners (1) or stand out (-1)] ---- */
  const run = (a, b, face, ends, opt) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const f = { O: L(a[0], 0, a[1]), a: D((b[0] - a[0]) / len, 0, (b[1] - a[1]) / len), n: D(face[0], 0, face[1]), len, doors: [], ends };
    const g = new Geo();
    const pts = (opt && opt.contour) || [[0, 0], [len, 0], [len, H], [0, H]];
    planeMesh(g, pts, null, f.O, f.a, [0, 1, 0], f.n, PLASTER_TILE);
    S.push(surface(Object.assign({ mat: "plaster", U: len, V: H, t: 5, geo: g, kind: "wall", rho: wallRGB, occ, occAll: true,
      foot: { v: SKIRT_H, rho: finished(OAK_RGB) } }, opt && opt.on, planeFns(f.O, f.a, [0, 1, 0], f.n))));
    if (!opt) buildSkirting(f, S, plain);
  };
  run([-A, 0], [-A, DEEP], [1, 0], [1, 1]);
  run([-A, DEEP], [B, DEEP], [0, -1], [1, 1]);
  run([B, DEEP], [B, z1], [-1, 0], [1, 1]);
  run([B, z1], [A, z1], [0, 1], [1, -1]);
  run([A, z1], [A, 0], [-1, 0], [-1, 1]);
  {
    // the back of the room's own wall, cut for the door
    const l = A - d.ow / 2, r = A + d.ow / 2;
    run([A, 0], [-A, 0], [0, 1], [1, 1], {
      contour: [[0, 0], [l, 0], [l, d.oh], [r, d.oh], [r, 0], [2 * A, 0], [2 * A, H], [0, H]],
      on: { cutU: [l, r], cutV: [d.oh], inside: (u, v) => u < l || u > r || v > d.oh },
    });
  }

  /* ---- floor and ceiling, the same L ---- */
  const plan = [[0, 0], [2 * A, 0], [2 * A, z1], [A + B, z1], [A + B, DEEP], [0, DEEP]];
  const slab = (mat, y, ny, rho, more) => {
    const O = L(-A, y, 0), a = D(1, 0, 0), b = D(0, 0, 1), n = [0, ny, 0], g = new Geo();
    planeMesh(g, plan, null, O, a, b, n, PLASTER_TILE);
    S.push(surface(Object.assign({ mat, U: A + B, V: DEEP, t: 6, geo: g, kind: "hall", rho, occ, occAll: true,
      cutU: [2 * A], cutV: [z1], inside: (u, v) => u < 2 * A || v > z1 }, more, planeFns(O, a, b, n))));
  };
  slab("floor", 0, 1, finished(FLOOR_RGB), {
    sills: [{ axis: "u", at: 0, from: A - d.ow / 2, to: A + d.ow / 2, shared: true }] });
  slab("ceiling", H, -1, CEILING_RGB);

  /* ---- light: a downlight at the turn, one round it, and the room ---- */
  [[0, DEEP - TURN / 2 - 10], [A + LEG / 2, DEEP - TURN / 2]].forEach(([x, z]) => {
    const rim = new Geo(), face = new Geo();
    disc(rim, L(x, H - 0.2, z), DOWN, 9, 20);
    disc(face, L(x, H - 0.4, z), DOWN, 5, 20);
    plain.push({ mat: "metalWhite", geo: rim }, { mat: "lampFace", geo: face });
    out.lights.push({ type: "down", p: L(x, H - 1, z), d: DOWN, m: 2, I: mul(WASH, Math.PI * 0.5 * H * H) });
  });
  const at = (x, y) => L(x, y, 0.5), h = d.ow / 2;
  out.openings.push({ pts: [at(-h, 0), at(h, 0), at(h, d.oh), at(-h, d.oh)], n: D(0, 0, 1), L: [0.6, 0.58, 0.55], w: true,
    samples: [at(0, d.oh / 2), at(-h * 0.66, d.oh * 0.25), at(h * 0.66, d.oh * 0.75)] });

  return { S, plain, out, level: LEVEL, frame: { H0, X: mul(X, side), Z }, ground: [-A, B, 0, DEEP] };
}
