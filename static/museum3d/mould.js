/* Mouldings: a cross-section drawn in centimetres and run along a wall. The
   door surrounds and the bases under them, the cornice, the skirting and the
   panels of a closed door are all made this way — real relief, every fascia,
   quirk and round of it — so the trim reads as carved from straight in front
   as well as from the side.

   A profile lives in two axes: `c`, across the moulding (away from the
   opening, or up the wall), and `p`, how far it stands proud of the wall. It
   is a chain of STRIPS: inside one the surface is smooth, between two there
   is an arris. Each strip carries rows of light-map texels of its own, and
   each row knows its horizon — how much of the room its neighbours on either
   side hide from it — so bake.js can shade the bottom of a step darker than
   its lip and let one member shadow the next. */

import { Geo } from "./geo.js";

/* ---- quarter curves between two points, for drawing profiles ---- */
const quarter = (c0, p0, c1, p1, n, f) => {
  const out = [];
  for (let k = 0; k <= n; k++) {
    const t = (k / n) * Math.PI / 2, [a, b] = f(t);
    out.push([c0 + (c1 - c0) * a, p0 + (p1 - p0) * b]);
  }
  return out;
};
/* Rises steeply, then rounds over: a convex quarter. */
export const ovolo = (c0, p0, c1, p1, n) => quarter(c0, p0, c1, p1, n || 5, (t) => [1 - Math.cos(t), Math.sin(t)]);
/* Runs out flat, then sweeps up: a concave one. */
export const cavetto = (c0, p0, c1, p1, n) => quarter(c0, p0, c1, p1, n || 5, (t) => [Math.sin(t), 1 - Math.cos(t)]);
/* Two chains end to end as one smooth strip. */
export const join = (a, b) => a.concat(b.slice(1));

/* The angle above its own tangent plane to which a point's neighbours rise,
   on the side the profile comes from (lo) and the side it runs to (hi). */
export function horizon(pts, c, p, nc, np) {
  let lo = 0, hi = 0;
  const tc = np, tp = -nc;                // the direction the profile runs in
  for (const [qc, qp] of pts) {
    const dc = qc - c, dp = qp - p, up = dc * nc + dp * np;
    if (up <= 2e-3) continue;
    const x = dc * tc + dp * tp, a = Math.atan2(up, Math.abs(x));
    if (x > 0) hi = Math.max(hi, a); else lo = Math.max(lo, a);
  }
  // the share of a room evenly bright that is left to it
  return { lo, hi, vis: (Math.cos(lo) + Math.cos(hi)) / 2 };
}

/* Work a profile out once: every strip's length, its vertices' normals, and
   its texel rows (about `tv` cm apart). `behind` are points of something else
   that stands in its light. */
export function profile(strips, tv, behind) {
  const pts = [], all = behind ? behind.slice() : [];
  strips.forEach((s) => s.forEach((q) => { pts.push(q); all.push(q); }));
  const done = strips.map((s) => {
    const seg = [];
    let len = 0;
    const at = [0];
    for (let k = 0; k < s.length - 1; k++) {
      const dc = s[k + 1][0] - s[k][0], dp = s[k + 1][1] - s[k][1], l = Math.hypot(dc, dp) || 1e-6;
      seg.push([-dp / l, dc / l]);
      len += l;
      at.push(len);
    }
    const nrm = s.map((_, k) => {
      const a = seg[Math.max(0, k - 1)], b = seg[Math.min(seg.length - 1, k)];
      const x = a[0] + b[0], y = a[1] + b[1], l = Math.hypot(x, y) || 1;
      return [x / l, y / l];
    });
    const nv = Math.max(2, Math.ceil(len / tv) + 1), rows = [];
    for (let j = 0; j < nv; j++) {
      // a hair inside the ends, where a step's foot would hide the texel whole
      const v = Math.max(Math.min(0.12, len / 6), Math.min(len - Math.min(0.12, len / 6), (j / (nv - 1)) * len));
      let k = 0;
      while (k < at.length - 2 && v > at[k + 1]) k++;
      const t = (v - at[k]) / ((at[k + 1] - at[k]) || 1);
      const mix = (a, b) => a + (b - a) * t;
      const c = mix(s[k][0], s[k + 1][0]), p = mix(s[k][1], s[k + 1][1]);
      let nc = mix(nrm[k][0], nrm[k + 1][0]), np = mix(nrm[k][1], nrm[k + 1][1]);
      const l = Math.hypot(nc, np) || 1;
      nc /= l; np /= l;
      rows.push(Object.assign({ c, p, nc, np }, horizon(all, c, p, nc, np)));
    }
    return { pts: s, at, len, nrm, rows };
  });
  let from = 0;
  done.forEach((s) => { s.from = from; from += s.len; });
  return { strips: done, pts, girth: from };
}

/* Run a profile along R from O, its `c` along C and its `p` along N (all unit
   vectors). s0 and s1 say where each point of the profile starts and stops,
   as functions of (c, p): a mitre is a run that lengthens with c, an inside
   corner one that shortens with p. `joints` cut the run into blocks — stones,
   or lengths of timber — each with its own piece of the texture: uv(s, v, k)
   for block k, and its tone tint(k). `probe` is where on the profile the
   room's soft light is gathered; `recess` names the wall and door it stands
   back in, when it does. Pieces that lie along one line and face one way can
   `share` its light: { span: [from, to] }, the same object for each. Adds one
   baked surface per strip to S. */
export function runMoulding(S, o) {
  const { prof, O, R, C, N, share } = o;
  let lo = Infinity, hi = -Infinity;
  prof.pts.forEach(([c, p]) => { lo = Math.min(lo, o.s0(c, p)); hi = Math.max(hi, o.s1(c, p)); });
  if (share) [lo, hi] = share.span;
  if (hi - lo < 1) return;
  const run = (share && share.run) ||
    { O, R, C, N, s0: lo, len: hi - lo, probe: o.probe, rho: o.bounce == null ? 0.5 : o.bounce, recess: o.recess };
  if (share) share.run = run;
  const joints = (o.joints || []).filter((j) => j > lo + 8 && j < hi - 8);
  const at = (s, c, p) => [0, 1, 2].map((k) => O[k] + R[k] * s + C[k] * c + N[k] * p);
  prof.strips.forEach((st) => {
    const g = new Geo();
    g.tinted = !!o.tint;
    for (let b = 0; b <= joints.length; b++) {
      const ids = st.pts.map(([c, p], k) => {
        const n = [0, 1, 2].map((q) => C[q] * st.nrm[k][0] + N[q] * st.nrm[k][1]);
        return [b === 0 ? o.s0(c, p) : joints[b - 1], b === joints.length ? o.s1(c, p) : joints[b]].map((s) =>
          g.v(at(s, c, p), n, o.uv ? o.uv(s, st.from + st.at[k], b) : [0, 0], [s - lo, st.at[k]], o.tint ? o.tint(b) : null));
      });
      for (let k = 0; k < ids.length - 1; k++) g.quad(ids[k][0], ids[k][1], ids[k + 1][1], ids[k + 1][0]);
    }
    S.push({
      mat: o.mat, U: run.len, V: st.len, nu: Math.max(3, Math.ceil(run.len / (o.tu || 9)) + 1), nv: st.rows.length,
      geo: g, kind: "mould", patch: false, special: null, rho: o.rho, mould: { run, rows: st.rows },
    });
  });
}
