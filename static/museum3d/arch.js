/* The architecture of one room, as geometry and as light.

   A room arrives from the walk's planner as a box — centre, width, depth,
   wall height — with its doorways and its paintings. This module dresses it
   the way the galleries of the Centro Cultural de Cascais are dressed:

   - thick walls of warm white plaster, and every doorway — from room to
     room, the front door, the stairs, a closed door — a squared opening cut
     deep through the wall and framed in a limestone architrave: three
     fasciae stepping outward to a raised backband, mitred at the corners
     and standing on a low base of the same stone;
   - a vault over the room: a run of groin vaults (two barrels crossing, so
     each bay draws an arch on the side walls), a single barrel with a
     frosted half-round window in each free end wall, or — for the largest
     rooms — a flat ceiling opened in the middle into a tall skylight well
     edged in LED. In a building with floors one over another (room.sky) a
     room with another above it has a vault that stays under that floor, and
     windows are only where the wall is an outside one;
   - a slim plaster cornice where the vault springs, its ledge hiding the
     lamps that wash the vault;
   - oak-board floors and an oak skirting;
   - a white track hung on rods along each hung wall, one spotlight per
     painting aimed at it (for a big canvas, an even flood over the whole
     picture), small recessed downlights in the vault, and a
     green exit sign over the doors that lead back toward the entrance.

   Its output is what the light baker and the renderer need: SURFACES (the
   pieces that get a baked light map, each with a parametrisation and a
   mesh; the mouldings among them come from mould.js), PLAIN meshes (fittings
   lit by the reflection probe alone), and the LIGHTS, EMITTERS and OPENINGS
   that light the room. */

import * as THREE from "../vendor/three/three.module.min.js";
import { Geo, add, sub, mul, dot, norm, comb, UP, DOWN, box, obox, cylinder, disc } from "./geo.js";
import { profile, runMoulding, horizon, ovolo, cavetto, join } from "./mould.js";
import { PLASTER_RGB, CEILING_RGB, FLOOR_RGB, STONE_RGB, OAK_RGB, finished, hexToLinear } from "./materials.js";
import { PLASTER_TILE, STONE_TILE, OAK_TILE, STAVES, FRAME_PNG } from "./textures.js";
import { LEAVES } from "./oakleaves.js";

export const REVEAL = 40;          // the walls' thickness at a doorway, cm (keep = MU_REVEAL)
const STONE_W = 24;                // the limestone architrave's width round a door
const E_ART = Math.PI * 0.3;       // irradiance a spotlight lays on its painting's centre: a lift, not a blaze
const WARM = [1.0, 0.96, 0.905];   // the spots' 3800 K
export const WASH = [1.0, 0.97, 0.93];    // the cove's, and the downlights'
const DAY = [0.88, 0.94, 1.0];

/* ------------------------------------------------------------- the frame */

/* Wall faces of the room's interior box, in walk order (as app.js muWalls):
   each with its left end O at the floor, its axis a along the wall, inward
   normal n, and length. */
function roomFrame(room) {
  const half = REVEAL / 2;
  const doored = { n: 0, s: 0, e: 0, w: 0 };
  room.doors.forEach((d) => { doored[d.wall] = 1; });
  const x0 = room.cx - room.W / 2 + doored.w * half, x1 = room.cx + room.W / 2 - doored.e * half;
  const z0 = room.cz - room.D / 2 + doored.n * half, z1 = room.cz + room.D / 2 - doored.s * half;
  const walls = {
    w: { id: "w", O: [x0, 0, z1], a: [0, 0, -1], n: [1, 0, 0], len: z1 - z0 },
    n: { id: "n", O: [x0, 0, z0], a: [1, 0, 0], n: [0, 0, 1], len: x1 - x0 },
    e: { id: "e", O: [x1, 0, z0], a: [0, 0, 1], n: [-1, 0, 0], len: z1 - z0 },
    s: { id: "s", O: [x1, 0, z1], a: [-1, 0, 0], n: [0, 0, -1], len: x1 - x0 },
  };
  // the room-box wall centres app.js measures door offsets from
  const wc = { w: [room.cx - room.W / 2, room.cz], n: [room.cx, room.cz - room.D / 2],
               e: [room.cx + room.W / 2, room.cz], s: [room.cx, room.cz + room.D / 2] };
  Object.values(walls).forEach((w) => {
    w.doors = [];
    w.inset = doored[w.id] * half;
  });
  room.doors.forEach((d) => {
    const w = walls[d.wall];
    const c = wc[d.wall];
    const px = c[0] + w.a[0] * (d.at || 0), pz = c[1] + w.a[2] * (d.at || 0);
    const uc = (px - w.O[0]) * w.a[0] + (pz - w.O[2]) * w.a[2];
    // every doorway squared and dressed in limestone, like the front door and
    // the stairs (a door given arch: true would still get its round head)
    w.doors.push(Object.assign({}, d, { uc: uc, arch: false, stone: true }));
  });
  return { x0, x1, z0, z1, walls, xc: (x0 + x1) / 2, zc: (z0 + z1) / 2 };
}

/* ---------------------------------------------------------- the ceiling

   One function answers "how high is the ceiling here" for any point in the
   room, whatever the vault; the walls' tops, the track rods and the lights
   all ask it. */
function chooseCeiling(room, fr) {
  const W = fr.x1 - fr.x0, D = fr.z1 - fr.z0;
  let alongX = W >= D, along = alongX ? W : D, across = alongX ? D : W;
  const Hs = room.H, sky = room.sky, roof = sky && sky.rise != null ? sky.rise : Infinity;
  const area = W * D / 1e4;
  let type;
  if (room.layout === "breezeway") type = "barrel";
  else if (sky && room.layout === "hall" && roof === Infinity) type = "skylight";
  else if (area > 70 && along / across < 1.45 && roof === Infinity) type = "skylight";
  else type = room.i % 3 === 1 ? "barrel" : "groin";
  // a barrel runs in from an outside wall, whose window lights the length of it
  if (sky && type === "barrel" && room.layout !== "breezeway") {
    const free = sky.out.find((k) => !fr.walls[k].doors.length);
    if (free) {
      alongX = free === "e" || free === "w";
      along = alongX ? W : D;
      across = alongX ? D : W;
    }
  }
  const c = { type, alongX, along, across, Hs, a: across / 2, Lh: along / 2,
              A: alongX ? [1, 0, 0] : [0, 0, 1], C: alongX ? [0, 0, 1] : [1, 0, 0],
              ctr: [fr.xc, 0, fr.zc] };
  if (type === "groin") {
    c.bays = Math.max(1, Math.round(along / across));
    c.Lb = along / c.bays;
    c.R = Math.min(roof, Math.max(120, Math.min(240, 0.36 * Math.min(across, c.Lb))));
  } else if (type === "barrel") {
    c.R = Math.min(roof, Math.max(140, Math.min(280, 0.42 * across)));
  } else {
    // a skylit hall stands tall for its width, as the reference's does
    c.Hc = Math.max(Hs + 40, Math.min(640, 0.5 * Math.min(W, D)));
    c.mx = Math.max(140, 0.3 * W);
    c.mz = Math.max(140, 0.3 * D);
    c.well = 150;
  }
  return c;
}
const ell = (t) => (t >= 1 ? 0 : Math.sqrt(1 - t * t));

function ceilingY(c, x, z) {
  if (c.type === "skylight") return c.Hc;
  const s = (x - c.ctr[0]) * c.A[0] + (z - c.ctr[2]) * c.A[2];
  const q = (x - c.ctr[0]) * c.C[0] + (z - c.ctr[2]) * c.C[2];
  const hL = c.R * ell(Math.abs(q) / c.a);
  if (c.type === "barrel") return c.Hs + hL;
  const k = Math.max(0, Math.min(c.bays - 1, Math.floor((s + c.Lh) / c.Lb)));
  const ds = s - (-c.Lh + (k + 0.5) * c.Lb);
  const hT = c.R * ell(Math.abs(ds) / (c.Lb / 2));
  return c.Hs + Math.max(hL, hT);
}

/* -------------------------------------------------------------- surfaces

   A Surface is a baked piece: U×V centimetres of parameter space, a map from
   (u, v) to world position and normal, which (u, v) are really on it, its
   reflectance, and its mesh, whose vertices carry their (u, v) so the baker
   can place them in the room's light-map atlas. What else the baker reads:
     cutU, cutV     where its patches must break (a door's edges)
     gridU, gridV   the edges its light is gathered more closely along
     side(u, v)     ≥ 0 on the surface, falling through 0 at its edge
     clampIn(u, v)  the nearest place that is on it
     boxes, near    what stands proud of it: throwing lamp shadows, and
                    dimming it close by */
let SID = 0;
export function surface(o) {
  return Object.assign({ id: SID++, t: 5, patch: true, occ: null, special: null }, o);
}

/* A planar surface on a frame: P = O + a*u + b*v (+ n*off), normal n. */
export function planeFns(O, a, b, n) {
  return {
    O, a, b, n,
    P: (u, v) => [O[0] + a[0] * u + b[0] * v, O[1] + a[1] * u + b[1] * v, O[2] + a[2] * u + b[2] * v],
    N: () => n,
  };
}

/* Triangulate a (u, v) contour (CCW, closed implicitly) with optional holes
   onto a plane frame. */
export function planeMesh(geo, contour, holes, O, a, b, n, uvScale, tint) {
  // triangulateShape drops a closing point equal to the first; drop it here
  // too, so its indices and ours stay the same list
  const trim = (c) => (c.length > 1 && Math.hypot(c[0][0] - c[c.length - 1][0], c[0][1] - c[c.length - 1][1]) < 1e-6
    ? c.slice(0, -1) : c);
  contour = trim(contour);
  holes = (holes || []).map(trim);
  const pts = contour.map(([u, v]) => new THREE.Vector2(u, v));
  const hs = holes.map((h) => h.map(([u, v]) => new THREE.Vector2(u, v)));
  const tris = THREE.ShapeUtils.triangulateShape(pts, hs);
  const all = contour.concat(...holes);
  const ids = all.map(([u, v]) =>
    geo.v(comb(O, a, u, b, v), n, [u / uvScale, v / uvScale], [u, v], tint));
  tris.forEach((t) => geo.tri(ids[t[0]], ids[t[1]], ids[t[2]]));
}

/* ------------------------------------------------------------------ walls

   A wall is two pieces, parted by the cornice: below it the plain wall with
   its doorways, above it the lunette the vault draws on it. */
function wallContour(w, H) {
  const pts = [[0, 0]];
  w.doors.slice().sort((p, q) => p.uc - q.uc).forEach((d) => {
    const l = d.uc - d.ow / 2, r = d.uc + d.ow / 2;
    pts.push([l, 0]);
    if (d.arch) {
      const rr = d.ow / 2, hj = d.oh - rr;
      pts.push([l, hj]);
      const n = 28;
      for (let k = 1; k < n; k++) {
        const th = Math.PI - (k / n) * Math.PI;
        pts.push([d.uc + rr * Math.cos(th), hj + rr * Math.sin(th)]);
      }
      pts.push([r, hj]);
    } else {
      pts.push([l, d.oh]);
      pts.push([r, d.oh]);
    }
    pts.push([r, 0]);
  });
  pts.push([w.len, 0], [w.len, H], [0, H]);
  // drop consecutive duplicates (earcut dislikes them)
  return pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 0.01);
}

/* The arches a vault draws on a wall, as [u, height above the springing]:
   the very points the vault's own mesh has along that wall, so the two meet
   edge to edge. The wall is carried on a little behind the vault. */
const ARC = 48;              // segments to a half ellipse
function archesOn(w, c) {
  const alongWall = Math.abs(w.a[0] * c.A[0] + w.a[2] * c.A[2]) > 0.5;
  const arcs = [];
  if (!alongWall) arcs.push([w.len / 2, w.len / 2]);                 // [middle, half span]
  else if (c.type === "groin") for (let k = 0; k < c.bays; k++) arcs.push([(k + 0.5) * c.Lb, c.Lb / 2]);
  return arcs.map(([m, a]) => {
    const pts = [];
    for (let k = 0; k <= ARC; k++) {
      const th = (k / ARC) * Math.PI;
      pts.push([m - a * Math.cos(th), c.R * Math.sin(th)]);
    }
    return pts;
  });
}

function inDoor(w, u, v) {
  for (const d of w.doors) {
    if (Math.abs(u - d.uc) >= d.ow / 2) continue;
    if (d.arch) {
      const rr = d.ow / 2, hj = d.oh - rr;
      if (v < hj || (u - d.uc) ** 2 + (v - hj) ** 2 < rr * rr) return true;
    } else if (v < d.oh) return true;
  }
  return false;
}

/* --------------------------------------------------------------- vaults */

/* One web of a groin bay or a whole barrel: part of an elliptic cylinder.
   Frame: origin o (on the axis, at springing height), axis unit A (u runs
   along it from `u0` to `u1`), profile unit C across, half-span `a`, rise R.
   The profile point at angle th: across = -a cos th, up = R sin th. A groin's
   web is only the part of the cylinder with |u| ≥ web·|cos th|, which is where
   its neighbours cut it off; `domain` spreads the mesh over what is left. */
export function vaultSurface({ o, A, C, u0, u1, a, R, web, nP, nQ, domain, gridU, t }) {
  const rAvg = (a + R) / 2;
  const V = Math.PI * rAvg;
  const P = (u, v) => {
    const th = v / rAvg;
    return [o[0] + A[0] * u - C[0] * a * Math.cos(th),
            o[1] + R * Math.sin(th),
            o[2] + A[2] * u - C[2] * a * Math.cos(th)];
  };
  const N = (u, v) => {
    const th = v / rAvg;
    // inward: (across, up) ∝ (R cos th, -a sin th)
    const nc = R * Math.cos(th), ny = -a * Math.sin(th);
    const l = Math.hypot(nc, ny) || 1;
    return [C[0] * nc / l, ny / l, C[2] * nc / l];
  };
  // the true length round the profile, for the plaster's texture
  const arc = [0];
  for (let k = 1; k <= 96; k++) {
    const th = (k - 0.5) / 96 * Math.PI;
    arc.push(arc[k - 1] + Math.hypot(a * Math.sin(th), R * Math.cos(th)) * Math.PI / 96);
  }
  const round = (th) => { const x = Math.min(95.999, Math.max(0, th / Math.PI * 96)), k = Math.floor(x); return arc[k] + (arc[k + 1] - arc[k]) * (x - k); };
  const geo = new Geo();
  const ids = [];
  for (let i = 0; i <= nP; i++) {
    const row = [];
    for (let j = 0; j <= nQ; j++) {
      const [u, th] = domain(i / nP, j / nQ);
      const v = th * rAvg;
      row.push(geo.v(P(u, v), N(u, v), [u / PLASTER_TILE, round(th) / PLASTER_TILE], [u - u0, v]));
    }
    ids.push(row);
  }
  for (let i = 0; i < nP; i++) for (let j = 0; j < nQ; j++)
    geo.quad(ids[i][j], ids[i + 1][j], ids[i + 1][j + 1], ids[i][j + 1]);
  const s = surface({
    mat: "ceiling", U: u1 - u0, V: V, t: t || 6, rho: CEILING_RGB,
    P: (u, v) => P(u + u0, v), N: (u, v) => N(u + u0, v),
    TU: () => A,
    TV: (u, v) => {
      const th = v / rAvg, x = a * Math.sin(th), y = R * Math.cos(th), l = Math.hypot(x, y) || 1;
      return [C[0] * x / l, y / l, C[2] * x / l];
    },
    gridU: gridU || [0, u1 - u0], gridV: web ? [] : [0, V],
    geo: geo, kind: "vault",
  });
  if (web) {
    s.side = (u, v) => Math.abs(u + u0) - web * Math.abs(Math.cos(v / rAvg));
    s.clampIn = (u, v) => {
      const least = Math.min(web, web * Math.abs(Math.cos(v / rAvg)) + 0.4), x = u + u0;
      return Math.abs(x) >= least ? [u, v] : [(u1 <= 0 ? -least : least) - u0, v];
    };
  }
  return s;
}

function buildCeiling(c, fr, S, plain, M, out) {
  const Hs = c.Hs;
  if (c.type === "barrel") {
    S.push(vaultSurface({ o: [c.ctr[0], Hs, c.ctr[2]], A: c.A, C: c.C, u0: -c.Lh, u1: c.Lh, a: c.a, R: c.R,
      nP: Math.max(4, Math.ceil(c.along / 60)), nQ: ARC, domain: (p, q) => [-c.Lh + p * c.along, q * Math.PI] }));
    return;
  }
  if (c.type === "groin") {
    // A web's mesh fans out from the crown: p walks to the wall along the
    // groins, by equal angles so they stay round, and q crosses from one
    // groin to the other. Its neighbour's mesh has the same points along the
    // groin they share.
    const fan = (half) => (sgn) => (p, q) => {
      const f = p * Math.PI / 2;
      return [sgn * half * Math.sin(f), Math.PI / 2 + f * (2 * q - 1)];
    };
    const b = c.Lb / 2, longWeb = fan(b), sideWeb = fan(c.a);
    for (let k = 0; k < c.bays; k++) {
      const o = comb(c.ctr, c.A, -c.Lh + (k + 0.5) * c.Lb, UP, Hs);
      [1, -1].forEach((sgn) => {
        // toward the bay's ends: along the room's axis, its profile across
        S.push(vaultSurface({ o, A: c.A, C: c.C, u0: sgn > 0 ? 0 : -b, u1: sgn > 0 ? b : 0, a: c.a, R: c.R, web: b,
          nP: 24, nQ: ARC, domain: longWeb(sgn), gridU: [sgn > 0 ? b : 0] }));
        // toward the side walls: across the room, its profile along it
        S.push(vaultSurface({ o, A: c.C, C: c.A, u0: sgn > 0 ? 0 : -c.a, u1: sgn > 0 ? c.a : 0, a: b, R: c.R, web: c.a,
          nP: 24, nQ: ARC, domain: sideWeb(sgn), gridU: [sgn > 0 ? c.a : 0] }));
      });
    }
    return;
  }
  // skylight: a flat ceiling with a well in its middle
  const W = fr.x1 - fr.x0, D = fr.z1 - fr.z0;
  const wx0 = c.mx, wx1 = W - c.mx, wz0 = c.mz, wz1 = D - c.mz;
  const O = [fr.x0, c.Hc, fr.z0];
  const geo = new Geo();
  // facing down: u along +x, v along +z, normal -y
  planeMesh(geo, [[0, 0], [W, 0], [W, D], [0, D]],
    [[[wx0, wz0], [wx0, wz1], [wx1, wz1], [wx1, wz0]]], O, [1, 0, 0], [0, 0, 1], DOWN, PLASTER_TILE);
  S.push(surface(Object.assign({ mat: "ceiling", U: W, V: D, t: 7, geo, kind: "ceiling", rho: CEILING_RGB,
    cutU: [wx0, wx1], cutV: [wz0, wz1], gridU: [0, wx0, wx1, W], gridV: [0, wz0, wz1, D],
    inside: (u, v) => !(u > wx0 && u < wx1 && v > wz0 && v < wz1) },
    planeFns(O, [1, 0, 0], [0, 0, 1], DOWN))));
  // the well's four walls, rising to the glass
  const H2 = c.well;
  const wells = [
    { O: [fr.x0 + wx0, c.Hc, fr.z0 + wz0], a: [1, 0, 0], n: [0, 0, 1], len: wx1 - wx0 },
    { O: [fr.x0 + wx1, c.Hc, fr.z0 + wz0], a: [0, 0, 1], n: [-1, 0, 0], len: wz1 - wz0 },
    { O: [fr.x0 + wx1, c.Hc, fr.z0 + wz1], a: [-1, 0, 0], n: [0, 0, -1], len: wx1 - wx0 },
    { O: [fr.x0 + wx0, c.Hc, fr.z0 + wz1], a: [0, 0, -1], n: [1, 0, 0], len: wz1 - wz0 },
  ];
  wells.forEach((w) => {
    const g = new Geo();
    planeMesh(g, [[0, 0], [w.len, 0], [w.len, H2], [0, H2]], null, w.O, w.a, UP, w.n, PLASTER_TILE);
    S.push(surface(Object.assign({ mat: "ceiling", U: w.len, V: H2, t: 7, geo: g, kind: "well", rho: CEILING_RGB },
      planeFns(w.O, w.a, UP, w.n))));
    // the LED line at the well's mouth
    const led = new Geo();
    const lo = comb(w.O, w.n, 0.4, UP, 0);
    const q = [[0, 0.5], [w.len, 0.5], [w.len, 3.5], [0, 3.5]].map(([u, v]) =>
      led.v(comb(lo, w.a, u, UP, v), w.n, [0, 0]));
    led.quad(q[0], q[1], q[2], q[3]);
    plain.push({ mat: "led", geo: led });
  });
  // the glass, and its steel glazing bars
  const glass = new Geo();
  const gy = c.Hc + H2;
  const gq = [[wx0, wz0], [wx1, wz0], [wx1, wz1], [wx0, wz1]].map(([u, v]) =>
    glass.v([fr.x0 + u, gy, fr.z0 + v], DOWN, [0, 0]));
  glass.quad(gq[0], gq[1], gq[2], gq[3]);
  plain.push({ mat: "daylight", geo: glass });
  const bars = new Geo();
  const nbx = Math.max(1, Math.round((wx1 - wx0) / 125)), nbz = Math.max(1, Math.round((wz1 - wz0) / 125));
  for (let k = 1; k < nbx; k++) {
    const x = fr.x0 + wx0 + (k / nbx) * (wx1 - wx0);
    box(bars, x, gy - 1.5, fr.z0 + (wz0 + wz1) / 2, 2, 3, wz1 - wz0);
  }
  for (let k = 1; k < nbz; k++) {
    const z = fr.z0 + wz0 + (k / nbz) * (wz1 - wz0);
    box(bars, fr.x0 + (wx0 + wx1) / 2, gy - 1.5, z, wx1 - wx0, 3, 2);
  }
  plain.push({ mat: "metalWhite", geo: bars });
  // the glass is the room's daylight
  out.emitters.push({
    pts: [[fr.x0 + wx0, gy - 0.5, fr.z0 + wz0], [fr.x0 + wx1, gy - 0.5, fr.z0 + wz0],
          [fr.x0 + wx1, gy - 0.5, fr.z0 + wz1], [fr.x0 + wx0, gy - 0.5, fr.z0 + wz1]],
    n: DOWN, L: mul(DAY, 3.4),
  });
}

/* ------------------------------------------------------------- stonework

   The limestone is cut from blocks: every stone shows its own place in the
   quarry (a different piece of the texture) and its own slight tone, so a
   surround reads as laid, not wrapped. */
function rand(seed) {
  let x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return () => { x = Math.sin(x * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); };
}
const seedOf = (p) => Math.round(p[0]) * 0.013 + Math.round(p[1]) * 0.71 + Math.round(p[2]) * 0.0377;
/* Texture place and tone for each stone of a run. */
function stones(seed) {
  const r = rand(seed), list = [];
  for (let k = 0; k < 8; k++) list.push({ x: r(), y: r(), t: 0.95 + 0.09 * r(), w: 0.985 + 0.03 * r() });
  return {
    uv: (a, b, k) => [a / STONE_TILE + list[k & 7].x, b / STONE_TILE + list[k & 7].y],
    tint: (k) => { const q = list[k & 7]; return [q.t * q.w, q.t, q.t / q.w]; },
  };
}

/* Is there another lit place through this door, or something shut? */
const opensOn = (d) => !d.closed && d.kind !== "front";

/* -------------------------------------------------------------- doorways

   The reveal of an opening through the wall's thickness: two jambs, the
   arch's intrados (or a flat lintel), and the floor across it. Built by the
   room the door belongs to (for a passage, the room it leads out of); depth
   runs from this room's face (0) back through the wall (T). */
function buildReveal(w, d, T, S, plain) {
  const back = mul(w.n, -1);
  const l = d.uc - d.ow / 2, r = d.uc + d.ow / 2;
  const mat = d.stone ? "stone" : "plaster";
  const rr = d.ow / 2, hj = d.arch ? d.oh - rr : d.oh;
  const open = opensOn(d);
  const special = (reveal) => ({ reveal, w, d, T, door: d, open });
  const seed = seedOf(comb(w.O, w.a, d.uc, UP, 0));
  const jamb = (u, nrm, side) => {
    const O = comb(w.O, w.a, u, [0, 0, 0], 0);
    const g = new Geo();
    g.tinted = true;
    // param: u' = depth (0..T), v = height; the same courses as the jamb of
    // the architrave in front
    const st = stones(seed + side);
    const course = (v0, v1, st, k, out) => {
      const q = [[0, v0], [T, v0], [T, v1], [0, v1]].map(([a, v]) =>
        g.v(add(comb(O, back, a, UP, v), mul(nrm, out)), nrm, st.uv(a, v, k), [a, v], st.tint(k)));
      g.quad(q[0], q[1], q[2], q[3]);
    };
    const cs = d.stone ? [BASE_H].concat(jambCourses(seed + side, hj), [hj]) : [0, hj];
    for (let k = 0; k < cs.length - 1; k++) course(cs[k], cs[k + 1], st, k, 0);
    if (d.stone) {
      // the base of the surround, turning in and running through, and its slope
      const bs = stones(seed + side + BASE_STONE);
      course(0, BASE_H, bs, 0, BASE_E);
      const W = comb(O, UP, BASE_H, nrm, BASE_E), up = norm(sub(UP, nrm)), n = norm(add(UP, nrm)), V = BASE_E * Math.SQRT2;
      const wash = new Geo();
      wash.tinted = true;
      const q = [[0, 0], [T, 0], [T, V], [0, V]].map(([a, v]) =>
        wash.v(comb(W, back, a, up, v), n, bs.uv(a, BASE_H + v, 0), [a, v], mul(bs.tint(0), WASH_TONE)));
      wash.quad(q[0], q[1], q[2], q[3]);
      S.push(surface(Object.assign({ mat, U: T, V, tu: 2.5, tv: 1, geo: wash, kind: "reveal", patch: false,
        special: Object.assign(special("jamb"), { slight: true }) }, planeFns(W, back, up, n))));
    }
    footShade(plain, add(O, mul(nrm, d.stone ? BASE_E : 0)), back, nrm, T, 6);
    S.push(surface(Object.assign({ mat, U: T, V: hj, tu: 2.5, tv: 6, geo: g, kind: "reveal", patch: false,
      special: special("jamb") }, planeFns(O, back, UP, nrm))));
  };
  jamb(l, w.a, 1);
  jamb(r, mul(w.a, -1), 2);
  const st = stones(seed + 3);
  if (d.arch) {
    // intrados: param u' = depth, v = arc length from the right springing
    const n = 32;
    const g = new Geo();
    g.tinted = true;
    const ids = [];
    for (let k = 0; k <= n; k++) {
      const th = (k / n) * Math.PI;
      const pu = d.uc + rr * Math.cos(th), pv = hj + rr * Math.sin(th);
      const nrm = norm(add(mul(w.a, -Math.cos(th)), mul(UP, -Math.sin(th))));
      const base = comb(w.O, w.a, pu, UP, pv);
      ids.push([g.v(base, nrm, st.uv(0, th * rr, 0), [0, th * rr]),
                g.v(add(base, mul(back, T)), nrm, st.uv(T, th * rr, 0), [T, th * rr])]);
    }
    for (let k = 0; k < n; k++) g.quad(ids[k][0], ids[k][1], ids[k + 1][1], ids[k + 1][0]);
    S.push(surface({
      mat, U: T, V: Math.PI * rr, t: 4, geo: g, kind: "reveal", patch: false, special: special("jamb"),
      P: (u, v) => { const th = v / rr; return add(comb(w.O, w.a, d.uc + rr * Math.cos(th), UP, hj + rr * Math.sin(th)), mul(back, u)); },
      N: (u, v) => { const th = v / rr; return norm(add(mul(w.a, -Math.cos(th)), mul(UP, -Math.sin(th)))); },
    }));
  } else {
    const O = comb(w.O, w.a, l, UP, d.oh);
    const g = new Geo();
    g.tinted = true;
    const q = [[0, 0], [d.ow, 0], [d.ow, T], [0, T]].map(([a, b]) =>
      g.v(comb(O, w.a, a, back, b), DOWN, st.uv(a, b, 0), [a, b], st.tint(0)));
    g.quad(q[0], q[1], q[2], q[3]);
    S.push(surface(Object.assign({ mat, U: d.ow, V: T, tu: 6, tv: 2.5, geo: g, kind: "reveal", patch: false,
      special: special("soffit") }, planeFns(O, w.a, back, DOWN))));
  }
  // the floor through the opening: the same boards, running on
  const O = comb(w.O, w.a, l, UP, 0);
  const g = new Geo();
  const ids = [[0, 0], [d.ow, 0], [d.ow, T], [0, T]].map(([u, v]) =>
    g.v(comb(O, w.a, u, back, v), UP, [0, 0], [u, v]));
  g.quad(ids[0], ids[1], ids[2], ids[3]);
  S.push(surface(Object.assign({ mat: "floor", U: d.ow, V: T, t: 3, geo: g, kind: "reveal", patch: false,
    special: special("floor") }, planeFns(O, w.a, back, UP))));
}

/* The heights at which a jamb's stones meet, above its base. */
const BASE_H = 15, BASE_E = 0.9;      // the base's height, and how far it stands out all round
const BASE_STONE = 7.7;               // its own stone, the same on every face of it
function jambCourses(seed, top) {
  const r = rand(seed * 3.7 + 1.3), a = 27 + (top - 27) * (0.33 + 0.07 * r());
  return [a, a + (top - a) * (0.46 + 0.08 * r())];
}

/* The architrave: from the opening outward, an eased arris, three fasciae
   each standing further out than the last behind a bead with a sunk quirk
   beside it, an ogee rising to the backband, and its return to the wall. */
const QUIRK = 0.35, BEAD = 0.75;
const step = (c, p, up) => {
  // from a face p proud, at c: the quirk, the bead, and the side of the next
  // face, `up` further out
  const c1 = c + QUIRK, c2 = c1 + 2 * BEAD, base = p + 0.45, over = [[c1, p - 0.5]];
  for (let k = 0; k <= 10; k++) {
    const t = Math.PI * (1 - k / 10);
    over.push([c1 + BEAD + BEAD * Math.cos(t), base + BEAD * Math.sin(t)]);
  }
  return [[[c, p], [c, p - 0.5]], [[c, p - 0.5], [c1, p - 0.5]], over, [[c2, base], [c2, p + up]]];
};
const ARCHITRAVE = profile([
  [[0, 0], [0, 1.8]],
  [[0, 1.8], [0.45, 2.25]],
  [[0.45, 2.25], [5.65, 2.25]],
  ...step(5.65, 2.25, 1.75),
  [[7.5, 4.0], [12.55, 4.0]],
  ...step(12.55, 4.0, 1.8),
  [[14.4, 5.8], [17.4, 5.8]],
  join(cavetto(17.4, 5.8, 19.2, 7.2, 6), ovolo(19.2, 7.2, 21.0, 9.2, 6)),
  [[21.0, 9.2], [21.0, 9.8]],
  [[21.0, 9.8], [23.6, 9.8]],
  [[23.6, 9.8], [24, 9.4]],
  [[24, 9.4], [24, 0]],
], 0.9);
const TRIM_P = 9.8;          // how proud the backband stands

/* What each side of it stands on: a low base of the same stone that keeps a
   finger's breadth outside the trim all the way round, step for step, and
   turns with it into the opening. Its top is cut to a slope, a wash, that
   dies into the trim, so there is no ledge anywhere, only an edge that
   catches the light. BASE_PLAN is its outline looked down on, from inside the
   opening round to the wall. */
const BASE_PLAN = [[-BASE_E, 0], [-BASE_E, 2.25 + BASE_E], [5.65, 2.25 + BASE_E], [5.65, 4 + BASE_E], [12.55, 4 + BASE_E],
  [12.55, 5.8 + BASE_E], [17.2, 5.8 + BASE_E], [20.5, TRIM_P + BASE_E], [STONE_W + BASE_E, TRIM_P + BASE_E], [STONE_W + BASE_E, 0]];
const WASH_TONE = 0.83;               // a sawn slope, where dust settles: duller than the faces
const [BASE, WASHES, BASE_EDGES] = (() => {
  const Q = BASE_PLAN, last = Q.length - 1, dot = (a, b) => a[0] * b[0] + a[1] * b[1];
  const edges = Q.slice(1).map((q, k) => {
    const dc = q[0] - Q[k][0], dp = q[1] - Q[k][1], l = Math.hypot(dc, dp);
    return { d: [dc / l, dp / l], n: [-dp / l, dc / l], len: l, a: Q[k], b: q };
  });
  // the upright faces, the corners that stand out eased
  const EASE = 0.3, strips = [];
  const stands = (k) => k > 0 && k < last && edges[k - 1].d[0] * edges[k].d[1] - edges[k - 1].d[1] * edges[k].d[0] < -0.5;
  const inset = (k, d, s) => (stands(k) ? [Q[k][0] + d[0] * EASE * s, Q[k][1] + d[1] * EASE * s] : Q[k]);
  edges.forEach((e, k) => {
    const from = inset(k, e.d, 1), to = inset(k + 1, e.d, -1);
    strips.push([from, to]);
    if (stands(k + 1)) strips.push([to, inset(k + 1, edges[k + 1].d, 1)]);
  });
  // the slope over each, mitred with its neighbours'; it runs on in, out of
  // sight, to the bottom of the deepest quirk
  const IN = 3.2;
  const mitre = (k) => {
    if (k === 0 || k === last) return [0, 0];
    const p = edges[k - 1].n, q = edges[k].n, f = -1 / (1 + dot(p, q));
    return [(p[0] + q[0]) * f, (p[1] + q[1]) * f];
  };
  const washes = edges.map((e, k) => {
    const out = dot(e.a, e.n), s0 = dot(e.a, e.d), s1 = dot(e.b, e.d), m0 = dot(mitre(k), e.d), m1 = dot(mitre(k + 1), e.d);
    // those that face one way share their light: one span for them all
    const like = edges.filter((o) => dot(o.d, e.d) > 0.999), along = like.flatMap((o) => [dot(o.a, e.d), dot(o.b, e.d)]);
    return { d: e.d, n: e.n, span: [Math.min(...along), Math.max(...along)],
      probe: [BASE_H + 1, 1 + Math.max(...like.map((o) => dot(o.a, e.n)))],
      prof: profile([[[BASE_H, out], [BASE_H + IN, out - IN]]], 1.7, [[BASE_H + 90, out - BASE_E]]),
      s0: (c) => s0 + m0 * (c - BASE_H), s1: (c) => s1 + m1 * (c - BASE_H) };
  });
  return [profile(strips, 2.2), washes, edges];
})();

function buildSurround(w, d, S, plain) {
  const l = d.uc - d.ow / 2, r = d.uc + d.ow / 2, N = w.n;
  const seed = seedOf(comb(w.O, w.a, d.uc, UP, 0));
  const probe = [STONE_W * 0.5, 6.5];
  [[l, mul(w.a, -1), 1], [r, w.a, 2]].forEach(([u, C, side]) => {
    const O = comb(w.O, w.a, u, UP, 0), st = stones(seed + side + 0.31);
    runMoulding(S, { mat: "stone", prof: ARCHITRAVE, O, R: UP, C, N, s0: () => BASE_H, s1: (c) => d.oh + c,
      joints: jambCourses(seed + side, d.oh), uv: st.uv, tint: st.tint, probe, rho: STONE_RGB });
    // what it stands on
    const bs = stones(seed + side + BASE_STONE), shared = new Map();
    runMoulding(S, { mat: "stone", prof: BASE, O, R: UP, C, N, s0: () => 0, s1: () => BASE_H,
      uv: bs.uv, tint: bs.tint, probe: [STONE_W / 2, TRIM_P + BASE_E + 1], rho: STONE_RGB, tu: 5 });
    const way = ([c, p]) => add(mul(C, c), mul(N, p));
    WASHES.forEach((e) => {
      const like = e.span.join();
      if (!shared.has(like)) shared.set(like, { span: e.span });
      runMoulding(S, { mat: "stone", prof: e.prof, O, R: way(e.d), C: UP, N: way(e.n),
        s0: e.s0, s1: e.s1, share: shared.get(like), uv: bs.uv, tint: (k) => mul(bs.tint(k), WASH_TONE), probe: e.probe, rho: STONE_RGB });
    });
    // and how that sits on the boards, step by step
    BASE_EDGES.forEach((e) => {
      if (e.n[1] > 0.1) footShade(plain, comb(O, C, e.a[0], N, e.a[1]), way(e.d), way(e.n), e.len, 0.96 * e.a[1]);
    });
  });
  const O = comb(w.O, w.a, l, UP, d.oh), st = stones(seed + 3.31);
  runMoulding(S, { mat: "stone", prof: ARCHITRAVE, O, R: w.a, C: UP, N, s0: (c) => -c, s1: (c) => d.ow + c,
    uv: st.uv, tint: st.tint, probe, rho: STONE_RGB });
}
/* What a door's trim is to the wall it stands on: three bars in the lamps'
   way, and one broad shape dimming the wall beside it. */
function trimBoxes(d) {
  const l = d.uc - d.ow / 2, r = d.uc + d.ow / 2, W = STONE_W, h = TRIM_P;
  return [{ u0: l - W, u1: l, v0: -5, v1: d.oh + W, h }, { u0: r, u1: r + W, v0: -5, v1: d.oh + W, h },
          { u0: l - W, u1: r + W, v0: d.oh, v1: d.oh + W, h }];
}
const trimNear = (d) => ({ u0: d.uc - d.ow / 2 - STONE_W, u1: d.uc + d.ow / 2 + STONE_W, v0: -80, v1: d.oh + STONE_W, h: TRIM_P, rho: 0.45 });

/* The cornice at the springing: a cove under a plain corona, and on its
   ledge, out of sight from the floor, the strip that lights the vault. */
const CORNICE_H = 13, CORNICE_P = 8.6;
const CORNICE = profile([
  [[0, 0], [0, 1.0]],
  [[0, 1.0], [1.4, 1.0]],
  cavetto(1.4, 1.0, 5.9, 6.3, 7),
  [[5.9, 6.3], [6.4, 6.3]],
  [[6.4, 6.3], [6.4, 7.4]],
  [[6.4, 7.4], [10.6, 7.4]],
  ovolo(10.6, 7.4, 11.5, CORNICE_P, 4),
  [[11.5, CORNICE_P], [CORNICE_H, CORNICE_P]],
], 0.9);
function buildCornice(w, yTop, S, plain) {
  const O = comb(w.O, w.a, 0, UP, yTop - CORNICE_H);
  runMoulding(S, { mat: "trim", prof: CORNICE, O, R: w.a, C: UP, N: w.n, s0: (c, p) => p, s1: (c, p) => w.len - p,
    probe: [CORNICE_H * 0.4, CORNICE_P + 1.5], rho: CEILING_RGB, bounce: 0.7, tu: 14 });
  // its ledge, closed off; nobody stands high enough to see it
  const g = new Geo();
  const q = [[0, 0], [w.len, 0], [w.len - CORNICE_P, CORNICE_P], [CORNICE_P, CORNICE_P]].map(([u, p]) =>
    g.v(comb(w.O, w.a, u, UP, yTop, w.n, p), UP, [0, 0]));
  g.quad(q[0], q[1], q[2], q[3]);
  plain.push({ mat: "metalWhite", geo: g });
}

/* The oak skirting along a wall, broken at its doors: a flat board with its
   top edge rounded over, the grain running along it. */
export const SKIRT_H = 9;
const SKIRT_P = 1.7;
const SKIRTING = profile([
  [[0, SKIRT_P], [SKIRT_H - 1.1, SKIRT_P]],
  ovolo(SKIRT_H, 0.35, SKIRT_H - 1.1, SKIRT_P, 4).reverse(),
  [[SKIRT_H, 0.35], [SKIRT_H, 0]],
], 2.2);
export function buildSkirting(w, S, plain) {
  const [e0, e1] = w.ends || [1, 1];       // its ends turn inside corners, or (-1) outside ones
  const gaps = w.doors.map((d) => {
    const pad = d.stone ? STONE_W + BASE_E - 0.3 : 0;
    return [d.uc - d.ow / 2 - pad, d.uc + d.ow / 2 + pad];
  }).sort((p, q) => p[0] - q[0]);
  const runs = [];
  let u = 0;
  gaps.forEach(([g0, g1]) => { if (g0 > u) runs.push([u, g0]); u = Math.max(u, g1); });
  if (u < w.len) runs.push([u, w.len]);
  runs.forEach(([u0, u1], k) => {
    if (plain) footShade(plain, comb(w.O, w.a, u0, w.n, SKIRT_P), w.a, w.n, u1 - u0, 8);
    const r = rand(seedOf(w.O) + k * 3.1 + w.a[0] * 1.7 + w.a[2] * 2.9), at = [r(), r(), r(), r(), r(), r(), r(), r()];
    const joints = [];
    for (let x = u0 + 150 + 90 * r(); x < u1 - 60; x += 220 + 20 * r()) joints.push(x);
    runMoulding(S, { mat: "oak", prof: SKIRTING, O: w.O, R: w.a, C: UP, N: w.n,
      s0: (c, p) => (u0 <= 0.01 ? p * e0 : u0), s1: (c, p) => (u1 >= w.len - 0.01 ? w.len - p * e1 : u1), joints,
      // each length from one stave of the texture
      uv: (s, v, b) => [(v + 0.2) / OAK_TILE[0] + Math.floor(at[b & 7] * STAVES) / STAVES, s / OAK_TILE[1] + at[(b + 3) & 7]],
      tint: (b) => { const t = 0.82 + 0.1 * at[(b + 5) & 7]; return [t, 0.97 * t, 0.98 * t]; },
      probe: [SKIRT_H * 0.55, SKIRT_P + 1], rho: OAK_RGB, bounce: 0.3, tu: 12 });
  });
}

/* ------------------------------------------------------------ the frames

   A gilt moulding run round the canvas and mitred at the corners: a profile
   of (out from the sight edge, proud of the wall) points extruded along each
   side, every side lengthening with its distance out so the corners meet on
   the diagonal. The first two any painting may wear; one after them belongs
   to a single painting, the frame it was photographed in (app.js says whose).
   `w` is the moulding's width (keep = MU_FRAME, MU_OWN_FRAME). */

/* Rubens's Death of Adonis: gilt reeds bound with oak leaves, measured off
   the museum's own photograph. From the sight edge out: the lip, a strip of
   shallow mouldings, a deep hollow, six reeds laid over a cushion, a bead, a
   flat band. The grooves between the reeds lie where the picture has them. */
const GROOVES = [[3.57, 3.6], [4.48, 4.95], [5.58, 5.95], [6.85, 6.4], [8.0, 6.2], [9.25, 5.45], [10.07, 4.75], [10.56, 4.45]];
const reed = ([c0, p0], [c1, p1]) => [0, 0.15, 0.32, 0.5, 0.68, 0.85, 1].map((t) => {
  const r = 0.9 * t * (1 - t);                          // how far it rounds over the chord
  return [c0 + (c1 - c0) * t - (p1 - p0) * r, p0 + (p1 - p0) * t + (c1 - c0) * r];
});
const OAK_LEAVES = {
  w: 12,
  strips: [
    [[0, 1.4], [0.07, 2.2], [0.2, 2.55]],
    [[0.2, 2.55], [0.48, 2.5], [0.78, 2.66], [1.2, 2.45], [1.5, 2.55], [1.78, 2.78], [2.0, 2.74]],
    [[2.0, 2.74], [2.15, 2.86], [2.35, 2.9], [2.52, 2.8], [2.64, 2.55]],
    [[2.64, 2.55], [2.8, 2.2], [3.1, 2.05], [3.45, 2.35], [3.57, 3.6]],
    ...GROOVES.slice(1).map((g, k) => reed(GROOVES[k], g)),
    [[10.56, 4.45], [11.42, 4.45]],
    [[11.42, 4.45], [11.52, 4.25], [11.8, 4.15], [12, 3.9]],
    [[12, 3.9], [12, 0]],
  ],
  // what is carved over them, and the level it lies on: the backs of the
  // reeds, and straight across the hollow
  carved: LEAVES,
  over: [[2, 2.8], [2.6, 3], [3.7, 4.5], [4.8, 5.7], [6.1, 6.46], [7.46, 6.55], [8.8, 6.1], [9.8, 5.28], [10.4, 4.7], [11.4, 4.45], [12, 3.9]],
  // the brass plate on its foot rail, laid from the inner strip (`top`) onto
  // the carving (`foot`), so its face tips up toward whoever reads it; how far
  // off the rail's middle it sits, and its outline in cm across and down
  plate: { mid: 0.67, top: [1.1, 2.95], foot: [6.1, 7.2], thick: 0.14, edge: plateEdge(), high: 4.98 },
};
/* Straight along the top and the foot, a round end each side set in by a
   small step. */
function plateEdge() {
  const end = (s) => Array.from({ length: 13 }, (_, k) => {
    const f = (k / 12 - 0.5) * 2.94;
    return [s * (7.49 + 2.24 * Math.cos(f)), 2.32 + 2.14 * Math.sin(f)];
  });
  return [[-7.58, 0], [7.58, 0], ...end(1), [7.72, 4.62], [7.72, 4.98], [-7.72, 4.98], [-7.72, 4.62], ...end(-1).reverse()];
}

const FRAMES = [
  // classic: sight lip, bead, a sunk scotia, a rounded top, the outer side
  { w: 9, facets: [[0, 1.4], [0.5, 2.9], [1.0, 3.5], [1.6, 3.8], [2.2, 3.5], [2.6, 3.1], [3.6, 2.7],
    [4.8, 2.9], [5.8, 3.8], [6.6, 5.2], [7.3, 6.3], [8.1, 6.8], [8.7, 6.4], [9.0, 5.6], [9.0, 0]] },
  // antique: a broad cove sweeping up to a flat outer band
  { w: 9, facets: [[0, 1.2], [0.6, 2.4], [1.2, 2.6], [2.4, 3.0], [3.8, 3.8], [5.0, 4.9], [6.0, 6.0],
    [6.6, 6.5], [8.4, 6.5], [9.0, 6.0], [9.0, 0]] },
  OAK_LEAVES,
].map(rowsOf);

/* A frame's profile as chains of rows, the surface smooth along each chain,
   every row with the way it faces: (nc, np) out and proud, and the share of
   the room its neighbours leave it. A facet is two rows that face alike. */
function rowsOf(f) {
  const pts = f.facets || f.strips.flat();
  const facing = (c, p, nc, np) => Object.assign({ nc, np }, horizon(pts, c, p, nc, np));
  const chains = f.strips
    ? profile(f.strips, 1).strips.map((s) => s.pts.map(([c, p], k) => ({ c, p, face: facing(c, p, ...s.nrm[k]) })))
    : pts.slice(1).map(([c1, p1], k) => {
      const [c0, p0] = pts[k], l = Math.hypot(c1 - c0, p1 - p0) || 1;
      const face = facing((c0 + c1) / 2, (p0 + p1) / 2, (p0 - p1) / l, (c1 - c0) / l);
      return [{ c: c0, p: p0, face }, { c: c1, p: p1, face }];
    });
  return Object.assign({ chains }, f);
}

/* The frame's face is the photograph of a real gilt frame (static/img/
   frame1.webp to frame3.webp). The two that any painting may wear are mapped
   the way a CSS border-image slices them: each side takes its edge strip of
   the picture, the corners keep their carving at its own scale, the long runs
   stretch. A painting's own frame is as long as the painting, and every rail
   of it is there whole. The moulding underneath gives it depth and
   silhouette, and its light comes from a small baked plane of its own (the
   spotlight's pool where the frame stands), of which bake.js then gives each
   row its share: by which way the row faces and what its neighbours hide
   from it. */

function buildFrame(C, a, n, cw, ch, style) {
  const geo = new Geo();
  geo.tinted = true;
  const { w: F, chains, plate, carved } = FRAMES[style], png = FRAME_PNG[style];
  // which vertices take the light of one facing, on which side; those of a
  // carved skin have no `face` in common, each has its own
  const facets = [];
  const lit = (side, face, from) => {
    const last = facets[facets.length - 1];
    if (last && face && last.side === side && last.face === face) last.to = geo.count;
    else facets.push({ side, face, from, to: geo.count });
  };
  // frame-plane coordinates: from the outer bottom-left corner, along a and up
  const ox = -cw / 2 - F, oy = -ch / 2 - F;
  const plane = (p) => [(p[0] - C[0]) * a[0] + (p[2] - C[2]) * a[2] - ox, p[1] - C[1] - oy];
  // Per side: its run direction, outward direction, half length (sight),
  // the half extent across, and how its picture strip is read.
  const sides = [
    { key: "b", dir: a, out: mul(UP, -1), half: cw / 2, perp: ch / 2 },
    { key: "r", dir: UP, out: a, half: ch / 2, perp: cw / 2 },
    { key: "t", dir: mul(a, -1), out: UP, half: cw / 2, perp: ch / 2 },
    { key: "l", dir: mul(UP, -1), out: mul(a, -1), half: ch / 2, perp: cw / 2 },
  ];
  // the picture's coordinates (px) for a point `along` the side (from its
  // start, -half-c … half+c, in the side's run direction) at offset c out
  // from the sight edge, `p` proud of the wall
  const sliced = (side, along, c, p, outer) => {
    // the moulding's outer side has no strip of its own in the picture: it
    // takes the plain gilding of the cove, read by depth, and keeps clear of
    // the corners and their carving
    if (outer) { along *= 0.95 * side.half / (side.half + c); c = F * (0.7 - 0.34 * p / 6); }
    const f = c / F;                                   // 0 at the sight edge, 1 outside
    const run = (lo, hi, span, t0, t1) => {
      // corner zone below -half, stretch zone between, corner zone above
      if (along < -side.half) return lo - (-side.half - along) * t0 / F;
      if (along > side.half) return hi + (along - side.half) * t1 / F;
      return lo + (along + side.half) / (2 * side.half) * (hi - lo);
    };
    switch (side.key) {
      case "b": return [run(png.l, png.W - png.r, 0, png.l, png.r), png.H - png.b + f * png.b];
      case "t": return [png.W - run(png.r, png.W - png.l, 0, png.r, png.l), png.t - f * png.t];
      case "r": return [png.W - png.r + f * png.r, png.H - run(png.b, png.H - png.t, 0, png.b, png.t)];
      default: return [png.l - f * png.l, run(png.t, png.H - png.b, 0, png.t, png.b)];
    }
  };
  const whole = (side, along, c, p, outer) => {
    const [x, y, w, h] = outer ? png.outer : png.rails[side.key];
    return [x + (0.5 + along / (2 * (side.half + F))) * w, y + (outer ? 1 - p / chains[chains.length - 1][0].p : c / F) * h];
  };
  const pngXY = png.rails ? whole : sliced;
  sides.forEach((s, si) => {
    chains.forEach((chain) => {
      const outer = Math.abs(chain[1].c - chain[0].c) < 1e-6;
      const rows = chain.map((r) => {
        const from = geo.count, at = comb(C, s.out, s.perp + r.c, n, r.p);
        const nw = norm(add(mul(s.out, r.face.nc), mul(n, r.face.np)));
        // three spans along the side, so the corners map as corners
        const ids = [-(s.half + r.c), -s.half, s.half, s.half + r.c].map((al) => {
          const p = add(at, mul(s.dir, al)), [px, py] = pngXY(s, al, r.c, r.p, outer);
          return geo.v(p, nw, [px / png.W, 1 - py / png.H], plane(p));
        });
        lit(si, r.face, from);
        return ids;
      });
      for (let k = 1; k < rows.length; k++) for (let j = 0; j < 3; j++) {
        if (j !== 1 && chain[k - 1].c === 0 && chain[k].c === 0) continue;
        geo.quad(rows[k - 1][j], rows[k - 1][j + 1], rows[k][j + 1], rows[k][j]);
      }
    });
  });
  if (carved) sides.forEach((s, si) => {
    const from = geo.count;
    carving(geo, FRAMES[style], s, { C, n, plane, uv: (al, c) => {
      const [px, py] = pngXY(s, al, c);
      return [px / png.W, 1 - py / png.H];
    } });
    lit(si, null, from);
  });
  if (plate) namePlate(geo, plate, { s: sides[0], C, n, png, plane, lit });
  // its light: a plane the size of the frame, a few centimetres proud
  const O = comb(C, a, ox, UP, oy, n, 4);
  const surf = surface(Object.assign({ mat: "frameLight", U: cw + 2 * F, V: ch + 2 * F, t: 5,
    geo: null, kind: "frame", rho: [0.4, 0.3, 0.15], patch: false },
    planeFns(O, a, UP, n)));
  return { geo, surf, facets: { geo, n, facets,
    sides: sides.map((s) => ({ out: s.out, dir: s.dir, at: add(add(C, mul(s.out, s.perp + F / 2)), mul(n, 5)) })) } };
}

/* Carving laid over a rail, a skin of its own: the moulding runs on beneath
   it, so that a leaf stands clear of the reeds it crosses and its edge dips
   in among them. */
const levelAt = (pts, c) => {
  let k = 1;
  while (k < pts.length - 1 && pts[k][0] < c) k++;
  const [c0, p0] = pts[k - 1], [c1, p1] = pts[k];
  return p0 + (p1 - p0) * Math.max(0, Math.min(1, (c - c0) / ((c1 - c0) || 1)));
};
function carving(geo, { w: F, strips, over, carved }, s, { C, n, plane, uv }) {
  const { step, rows, cols, low, h } = carved[s.key], end = cols - 1, along = 2 * (s.half + F) / end;
  const under = strips.flat().slice(0, -1);
  const lie = Array.from({ length: rows }, (_, j) => {
    const c = F - j * step;
    return { c, top: (levelAt(over, c - step) + 2 * levelAt(over, c) + levelAt(over, c + step)) / 4, foot: levelAt(under, c) - 0.3 };
  });
  // past the mitre a row stops on the diagonal, where the next rail's begins
  const on = (i, j) => Math.max(j, Math.min(end - j, i));
  const height = (i, j) => h[j * cols + on(i, j)];
  const proud = (i, j) => {
    const q = height(i, j), { top, foot } = lie[j];
    return q >= 0 ? top + q : top + (foot - top) * q / low;
  };
  const slope = (d) => Math.max(-1.2, Math.min(1.2, d));
  const made = new Map();
  const vert = (i, j) => {
    const key = j * cols + on(i, j);
    if (made.has(key)) return made.get(key);
    const k = on(i, j), { c } = lie[j], al = -(s.half + F) + k * along;
    const i0 = Math.max(0, k - 1), i1 = Math.min(end, k + 1), j0 = Math.max(0, j - 1), j1 = Math.min(rows - 1, j + 1);
    const da = slope((proud(i1, j) - proud(i0, j)) / ((i1 - i0) * along)), dc = slope((proud(k, j0) - proud(k, j1)) / ((j1 - j0) * step));
    const p = add(comb(C, s.out, s.perp + c, n, proud(k, j)), mul(s.dir, al));
    const v = geo.v(p, norm(comb(n, s.dir, -da, s.out, -dc)), uv(al, c), plane(p));
    made.set(key, v);
    return v;
  };
  for (let j = 0; j < rows - 1; j++) for (let i = j; i < end - j; i++) {
    if (Math.max(height(i, j), height(i + 1, j), height(i, j + 1), height(i + 1, j + 1)) <= low) continue;
    geo.quad(vert(i, j), vert(i + 1, j), vert(i + 1, j + 1), vert(i, j + 1));
  }
}

/* The name plate on a frame's foot rail `s`: a thin flat sheet and its rim. */
function namePlate(geo, { mid, top, foot, thick, edge, high }, { s, C, n, png, plane, lit }) {
  const [x0, y0, w, , k] = png.plate;
  const dc = foot[0] - top[0], dp = foot[1] - top[1], l = Math.hypot(dc, dp), nc = -dp / l, np = dc / l;
  const at = (u, v, sunk) => comb(C, s.dir, mid + u, s.out, s.perp + top[0] + dc * v / high - nc * sunk, n, top[1] + dp * v / high - np * sunk);
  const vert = (u, v, sunk, normal) => {
    const p = at(u, v, sunk);
    return geo.v(p, normal, [(x0 + w / 2 + u * k) / png.W, 1 - (y0 + (v + 0.05) * k) / png.H], plane(p));
  };
  const up = norm(add(mul(s.out, nc), mul(n, np))), down = norm(add(mul(s.out, np), mul(n, -nc)));
  let from = geo.count;
  const mid0 = vert(0, high / 2, 0, up), ring = edge.map(([u, v]) => vert(u, v, 0, up));
  ring.forEach((v, i) => geo.tri(mid0, v, ring[(i + 1) % ring.length]));
  lit(0, { nc, np, vis: 1 }, from);
  from = geo.count;
  edge.forEach(([u, v], i) => {
    const [u1, v1] = edge[(i + 1) % edge.length], d = Math.hypot(u1 - u, v1 - v) || 1;
    const out = add(mul(s.dir, (v - v1) / d), mul(down, (u1 - u) / d)).map((q) => -q);
    const q = [[u, v, 0], [u1, v1, 0], [u1, v1, thick], [u, v, thick]].map((c) => vert(...c, out));
    geo.quad(...q);
  });
  lit(0, { nc: 0.6, np: 0.6, vis: 0.6 }, from);
}

/* The shade a small thing fixed to a wall throws round itself: hw×hh cm each
   way from (u, v), its face `deep` cm proud. The light falls from above, so
   the shade hangs a little below. */
function castShade(plain, w, u, v, hw, hh, deep, dark, off) {
  const blur = 0.45 + 0.4 * deep, out = 2.4 * blur, y = v - 0.45 * deep;
  const g = new Geo();
  g.tinted = true;
  const q = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, t]) => {
    const x = s * (hw + out), z = t * (hh + out);
    return g.v(comb(w.O, w.a, u + x, UP, y + z, w.n, off == null ? 0.1 : off), w.n, [x / blur, z / blur], null, [hw / blur, hh / blur, dark]);
  });
  g.quad(q[0], q[1], q[2], q[3]);
  plain.push({ mat: "shade", geo: g });
}
/* The same on the floor, round the foot of what stands on it: the dark that
   gathers where two things meet and, closest in, the hairline between them.
   The foot's front runs from O along R for `len`; it reaches `deep` back from
   there, away from N. */
const CLOSE = [[3, 0.38], [0.2, 0.4]];             // how far each spreads, and how dark
function footShade(plain, O, R, N, len, deep) {
  const g = new Geo();
  g.tinted = true;
  CLOSE.forEach(([blur, dark], k) => {
    const out = 2.4 * blur, hu = len / 2, hp = deep / 2;
    const q = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, t]) => {
      const x = s * (hu + out), z = t * (hp + out);
      return g.v(add(comb(O, R, hu + x, N, z - hp), [0, 0.04 + 0.02 * k, 0]), UP, [x / blur, z / blur], null, [hu / blur, hp / blur, dark]);
    });
    g.quad(q[0], q[1], q[2], q[3]);
  });
  plain.push({ mat: "shade", geo: g });
}

/* ------------------------------------------------------------- the room */

export function buildRoom(room, opts) {
  const fr = roomFrame(room);
  const c = chooseCeiling(room, fr);
  const wallRGB = room.color ? hexToLinear(room.color) : PLASTER_RGB;
  const S = [], plain = [];
  const out = { lights: [], emitters: [], openings: [], picks: [], signs: [], arts: [], halls: [] };
  // where the wall ends and the vault's lunettes begin; under a flat ceiling
  // the cornice runs a little below it instead, washing its edge
  const flat = c.type === "skylight";
  const yC = flat ? c.Hc - 40 : c.Hs;

  /* ---- walls ---- */
  const wallSurf = {};
  Object.values(fr.walls).forEach((w) => {
    w.top = (u) => { const p = comb(w.O, w.a, u, w.n, 1); return ceilingY(c, p[0], p[2]); };
    const g = new Geo();
    planeMesh(g, wallContour(w, yC), null, w.O, w.a, UP, w.n, PLASTER_TILE);
    const s = surface(Object.assign({
      mat: "plaster", U: w.len, V: yC, t: opts.texel, geo: g, kind: "wall", wall: w, rho: wallRGB,
      cutU: w.doors.flatMap((d) => [d.uc - d.ow / 2, d.uc + d.ow / 2]), cutV: w.doors.map((d) => d.oh),
      inside: (u, v) => !inDoor(w, u, v),
      foot: { v: SKIRT_H, rho: finished(OAK_RGB) }, hung: [], boxes: w.doors.flatMap(trimBoxes),
      near: w.doors.map(trimNear).concat([{ u0: -200, u1: w.len + 200, v0: yC - CORNICE_H, v1: yC + 200, h: CORNICE_P, rho: 0.6 }]),
    }, planeFns(w.O, w.a, UP, w.n)));
    S.push(s);
    wallSurf[w.id] = s;
    // Above the cornice the wall is the vault's: white whatever the room is
    // painted, as a palace's would be.
    const O = comb(w.O, w.a, 0, UP, yC);
    const upper = (pts, V, o) => {
      const ug = new Geo();
      planeMesh(ug, pts, null, O, w.a, UP, w.n, PLASTER_TILE);
      S.push(surface(Object.assign({ mat: "ceiling", U: w.len, V, t: opts.texel + 2, geo: ug, kind: "lunette", rho: CEILING_RGB },
        o, planeFns(O, w.a, UP, w.n))));
    };
    if (flat) {
      const h = c.Hc - yC;
      upper([[0, 0], [w.len, 0], [w.len, h], [0, h]], h, {});
    } else {
      const arcs = archesOn(w, c);
      if (arcs.length) {
        // carried on behind the vault, so no seam can show between them
        const over = 3, pts = [[0, 0], [w.len, 0]];
        arcs.slice().reverse().forEach((a) => a.slice().reverse().forEach(([u, h]) => pts.push([u, h + over])));
        const top = (u) => Math.max(0, w.top(u) - yC);
        upper(pts.filter((p, k) => k === 0 || Math.hypot(p[0] - pts[k - 1][0], p[1] - pts[k - 1][1]) > 0.01), c.R + over, {
          gridU: [0, w.len].concat(arcs.slice(1).map((a) => a[0][0])), gridV: [0],
          side: (u, v) => top(u) - v, clampIn: (u, v) => [u, Math.min(v, Math.max(0.3, top(u) - 0.4))],
        });
      }
    }
    buildCornice(w, yC, S, plain);
    buildSkirting(w, S, plain);
  });

  /* ---- floor ----
     One plane of boards, its edge broken where a doorway's floor joins it so
     the two share their corners. */
  {
    const W = fr.x1 - fr.x0, D = fr.z1 - fr.z0;
    const cutX = [0, W], cutZ = [0, D], sills = [];
    Object.values(fr.walls).forEach((w) => w.doors.forEach((d) => {
      const p = comb(w.O, w.a, d.uc - d.ow / 2, UP, 0), q = comb(w.O, w.a, d.uc + d.ow / 2, UP, 0);
      const k = Math.abs(w.a[0]) > 0.5 ? 0 : 2, base = k ? fr.z0 : fr.x0;
      const from = Math.min(p[k], q[k]) - base, to = Math.max(p[k], q[k]) - base;
      (k ? cutZ : cutX).push(from, to);
      sills.push({ axis: k ? "v" : "u", at: w.id === "n" || w.id === "w" ? 0 : (k ? W : D), from, to, door: d, shared: opensOn(d) });
    }));
    const xs = [...new Set(cutX)].sort((p, q) => p - q), zs = [...new Set(cutZ)].sort((p, q) => p - q);
    const g = new Geo();
    const ids = xs.map((x) => zs.map((z) => g.v([fr.x0 + x, 0, fr.z0 + z], UP, [0, 0], [x, z])));
    for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < zs.length - 1; j++)
      g.quad(ids[i][j], ids[i + 1][j], ids[i + 1][j + 1], ids[i][j + 1]);
    S.push(surface(Object.assign({ mat: "floor", U: W, V: D, t: opts.texel + 1, geo: g, kind: "floor", sills,
      rho: finished(FLOOR_RGB) }, planeFns([fr.x0, 0, fr.z0], [1, 0, 0], [0, 0, 1], UP))));
  }

  /* ---- ceiling ---- */
  buildCeiling(c, fr, S, plain, null, out);

  /* ---- doorways ---- */
  Object.values(fr.walls).forEach((w) => {
    w.doors.forEach((d) => {
      // a passage's reveal belongs to the room it leads out of
      if (d.kind !== "entry") buildReveal(w, d, d.kind === "exit" ? REVEAL : REVEAL / 2 + 2, S, plain);
      if (d.stone) buildSurround(w, d, S, plain);
      // what lies beyond the opening, for the light: the next room or a stair
      // glowing through it, a dimmer passage, dark leaves
      const glow = !opensOn(d) ? 0.08 : d.kind === "pass" ? 0.3 : 0.5;
      const l = d.uc - d.ow / 2, r = d.uc + d.ow / 2;
      out.openings.push({
        pts: [comb(w.O, w.a, l, UP, 0), comb(w.O, w.a, r, UP, 0),
              comb(w.O, w.a, r, UP, d.oh), comb(w.O, w.a, l, UP, d.oh)],
        n: w.n, L: [glow, glow * 0.97, glow * 0.92], w: w, d: d,
      });
      buildDoorFill(w, d, room, S, plain, out);
      // exit signs over the ways back toward the entrance (and the front door)
      if (d.out || d.kind === "stairup" || d.kind === "stairdown") {
        // between the surround and the cornice
        const foot = d.oh + (d.stone ? STONE_W : 0), sy = Math.min(foot + 16, yC - CORNICE_H - 11.5);
        if (sy - 9.5 > foot) {
          out.signs.push({ p: comb(w.O, w.a, d.uc, UP, sy, w.n, 2.6), a: w.a, n: w.n });
          castShade(plain, w, d.uc, sy, 17, 8.5, 3.7, 0.4);
        }
      }
      // a fire-alarm call point beside the doors that lead out
      if (d.out) {
        const u = d.uc + d.ow / 2 + (d.stone ? STONE_W : 0) + 34;
        if (u < w.len - 30) {
          const g = new Geo();
          const p = comb(w.O, w.a, u, UP, 138, w.n, 2.2);
          obox(g, p, w.a, UP, w.n, 4.5, 4.5, 2.2);
          plain.push({ mat: "red", geo: g });
          castShade(plain, w, u, 138, 4.5, 4.5, 4.4, 0.5);
          // its break-glass window: a white square in the red frame
          const win = new Geo();
          obox(win, comb(p, w.n, 2.25, UP, 0.3), w.a, UP, w.n, 2.9, 2.9, 0.15);
          plain.push({ mat: "metalWhite", geo: win });
        }
      }
    });
  });

  /* ---- lunettes: a frosted half-round window in each free end wall of a
     barrel, where there's an outside for it to look on ---- */
  if (c.type === "barrel") {
    Object.values(fr.walls).forEach((w) => {
      const endWall = c.alongX ? (w.id === "e" || w.id === "w") : (w.id === "n" || w.id === "s");
      if (!endWall || w.doors.length || (room.sky && !room.sky.out.includes(w.id))) return;
      buildLunette(w, c, plain, out);
    });
  }

  /* ---- paintings, their lights and fittings ---- */
  const tracks = {};
  (room.arts || []).forEach((art) => {
    const w = fr.walls[art.wall];
    if (!w) return;
    const n = w.n, a = w.a;
    // the wall face behind the piece; app.js placed it 2.4 cm proud
    const face = [art.x - n[0] * 2.4, 0, art.z - n[2] * 2.4];
    const u = (face[0] - w.O[0]) * a[0] + (face[2] - w.O[2]) * a[2];
    const cy = art.cy;
    const C = [face[0], cy, face[2]];
    const cw = art.cw, ch = art.ch, style = FRAMES[art.frame] ? art.frame : 0, fw = FRAMES[style].w;
    // canvas, sunk a little into the frame
    const depth = 1.6;
    const O = comb(C, a, -cw / 2, UP, -ch / 2, n, depth);
    const g = new Geo();
    const ids = [[0, 0], [cw, 0], [cw, ch], [0, ch]].map(([uu, vv]) =>
      g.v(comb(O, a, uu, UP, vv), n, [uu / cw, vv / ch], [uu, vv]));
    g.quad(ids[0], ids[1], ids[2], ids[3]);
    // the frame's rails round it: what they shade of it, lamp by lamp, is
    // set by the lip they show it, and they dim its edges a little
    const rails = (off, h, rho) => [
      { u0: -fw, u1: cw + fw, v0: ch + off, v1: ch + fw, h, rho },
      { u0: -fw, u1: cw + fw, v0: -fw, v1: -off, h, rho },
      { u0: -fw, u1: -off, v0: -fw, v1: ch + fw, h, rho },
      { u0: cw + off, u1: cw + fw, v0: -fw, v1: ch + fw, h, rho },
    ];
    const cs = surface(Object.assign({ mat: "canvas", U: cw, V: ch, t: Math.max(2, Math.min(5, Math.max(cw, ch) / 40)),
      geo: g, kind: "canvas", art: art, rho: [0.22, 0.2, 0.17], patch: false, boxes: rails(1, 2), near: rails(0.4, 3, 0.25) },
      planeFns(O, a, UP, n)));
    S.push(cs);
    // the frame, and the little baked plane that lights it
    const fr2 = buildFrame(C, a, n, cw, ch, style);
    S.push(fr2.surf);
    out.arts.push({ art, canvas: cs, frame: fr2.geo, frameLight: fr2.surf, facets: fr2.facets, wall: wallSurf[w.id] });
    if (art.label) castShade(plain, w, (art.lx - w.O[0]) * a[0] + (art.lz - w.O[2]) * a[2], art.ly, 11, 7, 0.9, 0.42);
    // the whole framed piece shadows the wall behind it
    const box = { u0: u - cw / 2 - fw, u1: u + cw / 2 + fw, v0: cy - ch / 2 - fw, v1: cy + ch / 2 + fw, h: 6.2, rho: 0.12 };
    wallSurf[w.id].boxes.push(box);
    wallSurf[w.id].near.push(box);
    wallSurf[w.id].hung.push([box.u0, box.u1, box.v0, box.v1]);
    // its spotlight: hung from the vault (or a flat ceiling's track) about
    // 30° off the vertical from the picture, the museum rule of thumb
    // (in a hall two storeys high that is further out, up to the skylight)
    const most = Math.max(260, room.sky && c.type === "skylight" ? (n[0] ? c.mx : c.mz) - 45 : 0);
    let dT = 120, hS = 0;
    for (let k = 0; k < 3; k++) {
      const m = comb(w.O, a, u, n, dT);
      hS = ceilingY(c, m[0], m[2]);
      dT = Math.max(80, Math.min(most, 0.55 * (hS - cy)));
    }
    const mount = comb(w.O, a, u, UP, hS, n, dT);
    const yoke = add(mount, [0, -(c.type === "skylight" ? 13 : 10), 0]);
    const target = comb(C, n, depth, [0, 0, 0], 0);
    const dir = norm(sub(target, yoke));
    const lens = add(yoke, mul(dir, 9));
    const dist = Math.hypot(...sub(target, lens));
    const wide = 0.45 * Math.max(0.2, Math.min(0.69, (Math.max(cw, ch) / 2 + 30) / dist));   // its beam's spread, as a tangent
    const cosInc = Math.max(0.2, -dot(dir, n));
    // A big canvas outgrows a spot's pool, which only catches its top: from
    // about two metres it gets a flood instead, an even light over the whole
    // picture that fades out softly well past the frame. In between, a blend.
    const t = Math.max(0, Math.min(1, (Math.max(cw, ch) - 110) / 90));
    const s = t * t * (3 - 2 * t);
    if (s < 1) out.lights.push({ type: "spot", p: lens, d: dir, fall: 1 / (2 * wide * wide),
                                 I: mul(WARM, (1 - s) * E_ART * dist * dist / cosInc) });
    if (s > 0) {
      const hw = cw / 2 + fw, hh = ch / 2 + fw, hm = Math.min(hw, hh);
      out.lights.push({ type: "flood", p: lens, d: dir, c: C, wa: a, wn: n, h: dot(sub(lens, C), n),
                        hw, hh, fi: 0.35 * hm, fo: 40 + 0.6 * hm, I: mul(WARM, s * E_ART) });
    }
    const tr = tracks[w.id] = tracks[w.id] || { w, dT, hS, u0: Infinity, u1: -Infinity, spots: [] };
    tr.u0 = Math.min(tr.u0, u - cw / 2 - 40);
    tr.u1 = Math.max(tr.u1, u + cw / 2 + 40);
    tr.spots.push({ u, mount, yoke, dir });
  });
  Object.values(tracks).forEach((tr) => buildTrack(tr, c, plain));

  /* ---- the cove ----
     A strip of light on the cornice's ledge, leaning into the room: it lights
     the vault in one smooth sweep that starts, as it should, at the ledge.
     Under a barrel it runs along the two long sides only. bake.js balances it
     against the room's other light. */
  Object.values(fr.walls).forEach((w) => {
    if (c.type === "barrel" && archesOn(w, c).length) return;
    const e = 10, lean = 0.5, y = yC + 1.5;
    const at = (u, k) => comb(w.O, w.a, u, UP, y - k * lean, w.n, 5 + k);
    out.emitters.push({
      pts: [at(e, -2.6), at(w.len - e, -2.6), at(w.len - e, 2.6), at(e, 2.6)],
      n: norm(comb([0, 0, 0], UP, 1, w.n, lean)), L: mul(WASH, 11), lip: { O: w.O, n: w.n, y: yC },
    });
  });

  /* ---- downlights in the vault ---- */
  const downs = [];
  if (c.type === "groin") {
    for (let k = 0; k < c.bays; k++) downs.push(comb(c.ctr, c.A, -c.Lh + (k + 0.5) * c.Lb, [0, 0, 0], 0));
  } else if (c.type === "barrel") {
    const n = Math.max(1, Math.round(c.along / 260));
    for (let k = 0; k < n; k++) downs.push(comb(c.ctr, c.A, -c.Lh + (k + 0.5) * (c.along / n), [0, 0, 0], 0));
  }
  downs.forEach((p) => {
    const y = ceilingY(c, p[0], p[2]) - 0.6;
    const g = new Geo();
    disc(g, [p[0], y - 0.2, p[2]], DOWN, 9, 20);
    plain.push({ mat: "metalWhite", geo: g });
    const gl = new Geo();
    disc(gl, [p[0], y - 0.4, p[2]], DOWN, 5, 20);
    plain.push({ mat: "lampFace", geo: gl });
    out.lights.push({ type: "down", p: [p[0], y - 1, p[2]], d: DOWN, m: 2,
                      I: mul(WARM, Math.PI * 0.6 * y * y) });
  });

  return { room, fr, c, S, plain, out, wallSurf };
}

/* A shut door: a tall pair of oak leaves standing back in the opening, framed
   up as a joiner makes them — stiles and rails, and in every frame a raised
   panel behind a bold moulding that stands proud of both. */
const LEAF_BACK = 18.5;                     // from the wall's face to the leaves'
const LEAF_TONE = [0.50, 0.42, 0.36];       // the same oak, stained dark
const STILE = 13;
const PANEL = profile([
  [[0, 0], [0, 0.8]],
  ovolo(0, 0.8, 1.2, 1.7, 4),
  join(ovolo(2.6, 0.2, 1.2, 1.7, 4).reverse(), cavetto(4.1, -1.3, 2.6, 0.2, 4).reverse()),
  [[4.1, -1.3], [4.1, -1.7]],
  [[4.1, -1.7], [6.1, -1.7]],
  [[6.1, -1.7], [6.1, -1.3]],
  [[6.1, -1.3], [11.6, -0.4]],
  [[11.6, -0.4], [11.6, 0]],
], 1.4);
const PANEL_IN = 11.6;
// the bead down the meeting edge, covering the gap between the leaves
const ASTRAGAL = profile([Array.from({ length: 9 }, (_, k) => {
  const t = Math.PI * (1 - k / 8);
  return [1.3 * Math.cos(t), 0.15 + 1.1 * Math.sin(t)];
})], 1);
function buildLeaves(w, d, S, plain) {
  const l = d.uc - d.ow / 2, wide = d.ow / 2 - 0.6, y0 = 0.7, tall = d.oh - 1.0, f = tall / 320;
  const face = comb(w.O, w.n, -LEAF_BACK, [0, 0, 0], 0);           // the plane of the leaves' faces
  const special = { reveal: "leaf", w, d, T: REVEAL / 2 + 2, door: d, open: false };
  const r = rand(seedOf(comb(w.O, w.a, d.uc, UP, 1)));
  const rho = OAK_RGB.map((v, c) => v * LEAF_TONE[c] + 0.03);
  const tone = () => { const t = 0.93 + 0.14 * r(); return LEAF_TONE.map((v) => v * t); };
  // a board's own stave of the texture, stretched to the board's width
  const board = (across) => {
    const x = Math.floor(r() * STAVES) / STAVES, y = r(), k = (OAK_TILE[0] / STAVES - 0.5) / across;
    return (c, s) => [x + (0.25 + c * k) / OAK_TILE[0], y + s / OAK_TILE[1]];
  };
  // rails' feet and heads, from the bottom of the leaf up
  const rails = [[0, 24], [94, 110], [233, 246], [307, 320]].map((q) => q.map((v) => v * f));
  [l + 0.3, d.uc + 0.3].forEach((u0) => {
    const O = comb(face, w.a, u0, UP, y0), g = new Geo();
    g.tinted = true;
    const plank = (a0, a1, b0, b1, upright) => {
      const at = board(upright ? a1 - a0 : b1 - b0), t = tone();
      const q = [[a0, b0], [a1, b0], [a1, b1], [a0, b1]].map(([a, b]) =>
        g.v(comb(O, w.a, a, UP, b), w.n, upright ? at(a - a0, b) : at(b - b0, a), [a, b], t));
      g.quad(q[0], q[1], q[2], q[3]);
    };
    plank(0, STILE, 0, tall, true);
    plank(wide - STILE, wide, 0, tall, true);
    rails.forEach(([b0, b1]) => plank(STILE, wide - STILE, b0, b1, false));
    S.push(surface(Object.assign({ mat: "oak", U: wide, V: tall, tu: 4, tv: 6, geo: g, kind: "leaf", patch: false, rho, special },
      planeFns(O, w.a, UP, w.n))));
    rails.slice(1).forEach(([top], k) => {
      const b0 = rails[k][1], W = wide - 2 * STILE, H = top - b0, c = comb(O, w.a, STILE, UP, b0);
      // round the panel: foot, head and the two sides, mitred
      [[c, w.a, UP, W], [comb(c, UP, H, [0, 0, 0], 0), w.a, DOWN, W],
       [c, UP, w.a, H], [comb(c, w.a, W, [0, 0, 0], 0), UP, mul(w.a, -1), H]].forEach(([o, R, C, len]) => {
        const at = board(PANEL.girth + 0.5), t = tone();
        runMoulding(S, { mat: "oak", prof: PANEL, O: o, R, C, N: w.n, s0: (x) => x, s1: (x) => len - x,
          uv: (s, v) => at(v, s), tint: () => t, probe: [5, 2.5], rho, bounce: 0.15, recess: { w, d } });
      });
      // and its raised field, of boards glued up side by side
      const pg = new Geo(), P = comb(c, w.a, PANEL_IN, UP, PANEL_IN), pw = W - 2 * PANEL_IN, ph = H - 2 * PANEL_IN;
      const x = r(), y = r(), t = tone();
      pg.tinted = true;
      const q = [[0, 0], [pw, 0], [pw, ph], [0, ph]].map(([a, b]) =>
        pg.v(comb(P, w.a, a, UP, b), w.n, [x + a / OAK_TILE[0], y + b / OAK_TILE[1]], [a, b], t));
      pg.quad(q[0], q[1], q[2], q[3]);
      S.push(surface(Object.assign({ mat: "oak", U: pw, V: ph, tu: 6, tv: 6, geo: pg, kind: "leaf", patch: false, rho, special },
        planeFns(P, w.a, UP, w.n))));
    });
  });
  const bead = board(ASTRAGAL.girth + 0.5), bt = tone();
  runMoulding(S, { mat: "oak", prof: ASTRAGAL, O: comb(face, w.a, d.uc, UP, y0), R: UP, C: w.a, N: w.n, s0: () => 0, s1: () => tall,
    uv: (s, v) => bead(v, s), tint: () => bt, probe: [0, 3], rho, bounce: 0.15, recess: { w, d } });
  // the dark behind the gaps round them
  const dark = new Geo();
  const dq = [[0, 0], [d.ow, 0], [d.ow, d.oh], [0, d.oh]].map(([a, b]) => dark.v(comb(face, w.a, l + a, UP, b, w.n, -3), w.n, [0, 0]));
  dark.quad(dq[0], dq[1], dq[2], dq[3]);
  plain.push({ mat: "shadowVoid", geo: dark });
  // a lever on each, on its round rose, and the lock's escutcheon below
  const steel = new Geo(), lock = (rails[1][0] + rails[1][1]) / 2 + y0;
  [-1, 1].forEach((sd) => {
    const u = d.uc + sd * (0.3 + STILE * 0.62), p = comb(face, w.a, u, UP, lock);
    cylinder(steel, p, w.n, 0.8, 2.6, 24);
    cylinder(steel, p, w.n, 5.2, 1.0, 12);
    cylinder(steel, comb(p, w.n, 5.2, w.a, -sd * 1.0), mul(w.a, sd), 13, 0.95, 12);
    cylinder(steel, comb(p, UP, -8.5, [0, 0, 0], 0), w.n, 0.6, 2.2, 20);
    castShade(plain, w, u, lock, 2.6, 2.6, 1.6, 0.4, 0.1 - LEAF_BACK);
    castShade(plain, w, u + sd * 5.5, lock, 7, 0.95, 5, 0.35, 0.1 - LEAF_BACK);
    castShade(plain, w, u, lock - 8.5, 2.2, 2.2, 1.2, 0.35, 0.1 - LEAF_BACK);
  });
  plain.push({ mat: "steel", geo: steel });
}

/* What fills an opening that leads to no next room: the front door's
   photographed leaves, a shut door's panelled ones, or the start of a
   stairway or a passage, built apart. A clickable plane rides in the opening
   of every portal. */
function buildDoorFill(w, d, room, S, plain, out) {
  if (d.kind === "entry" || d.kind === "exit") return;
  const T = REVEAL / 2 + 2;
  const back = mul(w.n, -1);
  const C = comb(w.O, w.a, d.uc, UP, d.oh / 2, back, T);
  if (d.kind === "front") {
    const g = new Geo();
    const q = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, t]) =>
      g.v(comb(C, w.a, s * d.ow / 2, UP, t * d.oh / 2), w.n, [(s + 1) / 2, (t + 1) / 2]));
    g.quad(q[0], q[1], q[2], q[3]);
    plain.push({ mat: "frontDoor", geo: g });
    return;
  }
  if (d.closed) {
    buildLeaves(w, d, S, plain);
    return;
  }
  // behind an open one, a stairway (stairs.js) or a passage (passage.js)
  out.halls.push({ w, d, room });
  if (d.pi != null) {
    const g = new Geo();
    const q = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, t]) =>
      g.v(comb(C, w.a, s * d.ow / 2, UP, t * d.oh / 2, w.n, T - 1), w.n, [0, 0]));
    g.quad(q[0], q[1], q[2], q[3]);
    plain.push({ mat: "pick", geo: g, pick: { kind: "portal", pi: d.pi, end: d.end } });
  }
}

/* A frosted half-round window in the lunette of an end wall, with a slim
   steel frame and sill. It lights the room as an area of daylight. */
function buildLunette(w, c, plain, out) {
  const inset = Math.max(40, w.len * 0.12), n = 36;
  const a2 = w.len / 2 - inset;
  const uc = w.len / 2;
  const R2 = Math.max(40, c.R * (a2 / (w.len / 2)) - 14);
  const y0 = c.Hs + 6;
  const glass = new Geo();
  const ctr = glass.v(comb(w.O, w.a, uc, UP, y0, w.n, 1.2), w.n, [0.5, 0]);
  const rim = [];
  const pts = [];
  for (let k = 0; k <= n; k++) {
    const th = (k / n) * Math.PI;
    const u = uc - a2 * Math.cos(th), v = y0 + R2 * Math.sin(th);
    rim.push(glass.v(comb(w.O, w.a, u, UP, v, w.n, 1.2), w.n, [0.5 - 0.5 * Math.cos(th), Math.sin(th)]));
    pts.push(comb(w.O, w.a, u, UP, v, w.n, 1.0));
  }
  for (let k = 0; k < n; k++) glass.tri(ctr, rim[k], rim[k + 1]);
  plain.push({ mat: "daylight", geo: glass });
  // frame: a band along the arc and the sill
  const fg = new Geo();
  for (let k = 0; k < n; k++) {
    const t0 = (k / n) * Math.PI, t1 = ((k + 1) / n) * Math.PI;
    const ring = (th, r) => comb(w.O, w.a, uc - (a2 + r) * Math.cos(th), UP, y0 + (R2 + r) * Math.sin(th), w.n, 2.6);
    const q = [fg.v(ring(t0, 0), w.n), fg.v(ring(t1, 0), w.n), fg.v(ring(t1, 3), w.n), fg.v(ring(t0, 3), w.n)];
    fg.quad(q[0], q[1], q[2], q[3]);
  }
  obox(fg, comb(w.O, w.a, uc, UP, y0 - 1.5, w.n, 2.6), w.a, UP, w.n, a2 + 3, 2, 2.4);
  plain.push({ mat: "metalWhite", geo: fg });
  // light: the glass as a polygon (a fan of the half ellipse)
  out.emitters.push({ pts: pts, n: w.n, L: mul(DAY, 3.0) });
}

/* The spotlights' fittings. Under a vault each can hangs on a short stem
   from a small canopy on the plaster; under a flat ceiling the cans ride a
   slim surface track. Each can is turned to its picture, lens glowing. */
function buildTrack(tr, c, plain) {
  const w = tr.w;
  const g = new Geo();
  const lamp = new Geo();
  if (c.type === "skylight") {
    const u0 = Math.max(30, tr.u0), u1 = Math.min(w.len - 30, tr.u1);
    if (u1 > u0) {
      const mid = comb(w.O, w.a, (u0 + u1) / 2, UP, tr.hS - 1.8, w.n, tr.dT);
      obox(g, mid, w.a, UP, w.n, (u1 - u0) / 2, 1.8, 1.7);
    }
  }
  tr.spots.forEach((s) => {
    if (c.type !== "skylight") disc(g, add(s.mount, [0, -0.5, 0]), DOWN, 5.5, 18);
    cylinder(g, add(s.mount, [0, -0.5, 0]), DOWN, s.mount[1] - s.yoke[1], 0.8, 8);
    const back = add(s.yoke, mul(s.dir, -5));
    cylinder(g, back, s.dir, 14, 4.4, 18, false);
    disc(lamp, add(back, mul(s.dir, 14.05)), s.dir, 3.6, 18);
  });
  plain.push({ mat: "metalWhite", geo: g });
  plain.push({ mat: "lampFace", geo: lamp });
}
