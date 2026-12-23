/* Everything about a room that doesn't need the GPU: its architecture, its
   baked light, and its meshes as plain typed arrays — the work a Web
   Worker does (bakeworker.js) so walking never stutters while the rooms
   ahead are being lit. The renderer only turns the arrays into buffers. */

import { buildRoom } from "./arch.js";
import { bakeRoom, atlasUV } from "./bake.js";
import { buildStairHall } from "./stairs.js";
import { buildPassage } from "./passage.js";
import { mergeArrays } from "./geo.js";
import { hexToLinear } from "./materials.js";

/* One baked piece (a room, a stair hall, a passage): its light map, its baked
   surfaces merged per material, probe-lit fittings and the invisible faces a
   tap lands on. */
const TONED = { oak: true, stone: true };     // materials that take a tone per stone or board
function packPiece(arch, bk) {
  const baked = {}, plain = {};
  const add = (bag, k, a) => { (bag[k] = bag[k] || []).push(a); };
  arch.S.forEach((s) => {
    if (s.mat === "canvas" || !s.geo) return;
    const a = s.geo.arrays(atlasUV(s));
    if (TONED[s.mat] && !a.color) a.color = new Float32Array(a.position.length).fill(1);
    add(baked, s.mat, a);
  });
  const picks = [];
  arch.plain.forEach((pl) => {
    if (pl.pick) picks.push({ g: pl.geo.arrays(), pick: pl.pick });
    else add(plain, pl.mat, pl.geo.arrays());
  });
  const merge = (bag) => {
    const o = {};
    Object.keys(bag).forEach((k) => { o[k] = mergeArrays(bag[k]); });
    return o;
  };
  return { lm: { light: bk.light, lean: bk.lean, W: bk.W, H: bk.H }, baked: merge(baked), plain: merge(plain), picks };
}

export function computeRoom(room, opts, stair) {
  const arch = buildRoom(room, opts);
  const bk = bakeRoom(arch, opts.fine);
  const piece = packPiece(arch, bk);
  const fr = arch.fr, c = arch.c;
  piece.box = {
    x0: fr.x0, x1: fr.x1, z0: fr.z0, z1: fr.z1,
    top: c.type === "skylight" ? c.Hc + c.well : c.Hs + (c.R || 0),
  };
  piece.colour = room.color ? hexToLinear(room.color) : null;      // its walls' paint, if one was chosen
  piece.arts = arch.out.arts.map((pa) => {
    // its placard takes the light of the wall it's fixed to
    const w = pa.wall, at = atlasUV(w), a = pa.art;
    const lu = (a.lx - w.O[0]) * w.a[0] + (a.lz - w.O[2]) * w.a[2];
    return {
      art: a,
      canvas: pa.canvas.geo.arrays(atlasUV(pa.canvas)),
      frame: pa.frame.arrays(atlasUV(pa.frameLight)),
      label: a.label ? [at(lu - 11, a.ly - 7), at(lu + 11, a.ly + 7)] : null,
    };
  });
  piece.signs = arch.out.signs.map((s) => ({ p: s.p, n: s.n }));
  // where the room's lamps are, for the reflection probe
  piece.lamps = arch.out.lights.filter((L) => L.d[1] < 0.5).map((L) => L.p);
  // and how bright its downlights came out, for their glints on the floor
  piece.downs = arch.out.lights.filter((L) => L.type === "down").map((L) => ({ p: L.p, I: L.I, m: L.m }));
  // what stands behind its side doors, and the ground each takes up
  piece.halls = arch.out.halls.map((st) => {
    const hall = st.d.kind === "pass" ? buildPassage(st) : buildStairHall(st, stair);
    const hp = packPiece(hall, bakeRoom(hall, opts.fine));
    hp.colour = st.d.kind === "pass" ? piece.colour : null;        // the stairs are always white
    const { H0, X, Z } = hall.frame, [x0, x1, z0, z1] = hall.ground;
    const xs = [], zs = [];
    [x0, x1].forEach((x) => [z0, z1].forEach((z) => {
      xs.push(H0[0] + X[0] * x + Z[0] * z);
      zs.push(H0[2] + X[2] * x + Z[2] * z);
    }));
    hp.box = { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
    hp.at = H0;                             // the middle of its doorway, and the way in
    hp.into = Z;
    return hp;
  });
  return piece;
}

/* The buffers to hand over (not copy) when a worker posts a room back. */
export function transferList(piece) {
  const out = new Set();
  const arrs = (o) => Object.values(o).forEach((a) => {
    ["position", "normal", "uv", "uv1", "color", "index"].forEach((k) => { if (a[k]) out.add(a[k].buffer); });
  });
  const pieceBufs = (p) => {
    out.add(p.lm.light.buffer);
    out.add(p.lm.lean.buffer);
    arrs(p.baked);
    arrs(p.plain);
    p.picks.forEach((pk) => arrs({ g: pk.g }));
  };
  pieceBufs(piece);
  piece.arts.forEach((a) => arrs({ c: a.canvas, f: a.frame }));
  piece.halls.forEach(pieceBufs);
  return [...out];
}
