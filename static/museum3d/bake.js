/* The light baker. Each room is lit once, on the visitor's machine, and the
   result is written into a light map — the way an architectural visualiser
   bakes a scene, only in a blink and in plain JavaScript.

   What reaches a point on a wall, the floor, the vault, a moulding or a
   canvas:

   - LAMPS, exactly: every spotlight (inverse square, its beam's soft fall,
     the angle it strikes at), every big canvas's flood, every downlight.
     Frames and door trim stand in their way and throw real shadows.
   - AREAS OF LIGHT, exactly: a frosted lunette, a skylight's glass, the lit
     cove on the cornice, the bright doorway into the next room — the
     analytic irradiance of a glowing polygon, clipped to the point's
     horizon.
   - BOUNCED light: the room is cut into half-metre patches, each patch into
     sixteen leaves. Every leaf's own light is reflected (warm off the oak,
     off-white off the plaster, dim where a painting hangs) and passed round
     the room for a few rounds of radiosity. A point then gathers what the
     room sends it — far patches whole, near ones leaf by leaf, each leaf as
     the exact polygon it is, so a corner darkens and a wall warms by the
     floor the way they really do, without a stripe.

   Alongside the light itself goes its LEAN: how much more a surface tilted a
   little along u or v would catch. The materials use it to light the grain
   of plaster and stone, which would otherwise be painted flat.

   The room's inside is (nearly) convex, so nothing is tested for visibility
   between patches. What isn't inside that box is worked out on its own terms:
   a doorway's reveals see each room through the opening, and a moulding's
   facets see the room past their own neighbours. */

const PI = Math.PI;
const PAD = 2;               // atlas padding around each surface, texels
const LEAN = 3;              // the lean is stored as -LEAN … LEAN in a byte

/* How finely a room is lit: patch size (cm) and about how many of them, the
   gathering grid's spacing across a surface, and its lines crowding up to
   every edge, where light changes fastest. */
const FINE = { patch: 46, patches: 700, step: 27, near: [0, 2.5, 6, 11, 18, 28, 42, 60], run: 28 };
const ROUGH = { patch: 60, patches: 420, step: 42, near: [0, 5, 14, 30, 54], run: 48 };

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
function smoothstep(e0, e1, x) { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); }
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const lum = (c) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];

/* Does the segment p→q pass through the box? (slab test) */
function segHitsBox(px, py, pz, q, b) {
  let t0 = 0, t1 = 1;
  for (let k = 0; k < 3; k++) {
    const o = k === 0 ? px : k === 1 ? py : pz;
    const d = q[k] - o;
    if (Math.abs(d) < 1e-9) {
      if (o < b.min[k] || o > b.max[k]) return false;
    } else {
      let ta = (b.min[k] - o) / d, tb = (b.max[k] - o) / d;
      if (ta > tb) { const t = ta; ta = tb; tb = t; }
      if (ta > t0) t0 = ta;
      if (tb < t1) t1 = tb;
      if (t0 > t1) return false;
    }
  }
  return t1 > 1e-4 && t0 < 1 - 1e-4;
}
function blocked(px, py, pz, q, boxes) {
  for (let o = 0; o < boxes.length; o++) if (segHitsBox(px, py, pz, q, boxes[o])) return true;
  return false;
}

/* ------------------------------------------------------- a glowing polygon

   The light a Lambertian polygon of unit radiance lays on a point p facing
   n: the polygon is clipped to the hemisphere above p and summed edge by
   edge (Lambert's formula). The corners sit in v from offset o, m of them.
   Returns the irradiance and leaves the light's direction, weighted the same
   way, in FL. */
const QX = new Float64Array(96), QY = new Float64Array(96), QZ = new Float64Array(96);
const FL = new Float64Array(3);
function polyFlux(v, o, m, px, py, pz, nx, ny, nz) {
  let c = 0;
  let k = o + 3 * (m - 1);
  let ax = v[k] - px, ay = v[k + 1] - py, az = v[k + 2] - pz;
  let da = ax * nx + ay * ny + az * nz - 1e-3;
  k = o;
  for (let i = 0; i < m; i++, k += 3) {
    const bx = v[k] - px, by = v[k + 1] - py, bz = v[k + 2] - pz;
    const db = bx * nx + by * ny + bz * nz - 1e-3;
    if ((da >= 0) !== (db >= 0)) {
      const t = da / (da - db);
      QX[c] = ax + (bx - ax) * t; QY[c] = ay + (by - ay) * t; QZ[c] = az + (bz - az) * t; c++;
    }
    if (db >= 0) { QX[c] = bx; QY[c] = by; QZ[c] = bz; c++; }
    ax = bx; ay = by; az = bz; da = db;
  }
  if (c < 3) return 0;
  for (let i = 0; i < c; i++) {
    const l = 1 / Math.sqrt(QX[i] * QX[i] + QY[i] * QY[i] + QZ[i] * QZ[i] + 1e-12);
    QX[i] *= l; QY[i] *= l; QZ[i] *= l;
  }
  let gx = 0, gy = 0, gz = 0;
  let ux = QX[c - 1], uy = QY[c - 1], uz = QZ[c - 1];
  for (let i = 0; i < c; i++) {
    const vx = QX[i], vy = QY[i], vz = QZ[i];
    // the edge's angle over its sine, over 2π: a rational fit, no acos
    const x = ux * vx + uy * vy + uz * vz, y = x < 0 ? -x : x;
    let w = (0.8543985 + (0.4965155 + 0.0145206 * y) * y) / (3.4175940 + (4.1616724 + y) * y);
    if (x <= 0) w = 0.5 / Math.sqrt(Math.max(1 - x * x, 1e-7)) - w;
    gx += (uy * vz - uz * vy) * w; gy += (uz * vx - ux * vz) * w; gz += (ux * vy - uy * vx) * w;
    ux = vx; uy = vy; uz = vz;
  }
  const e = (gx * nx + gy * ny + gz * nz) * PI;
  const s = e < 0 ? -PI : PI;
  FL[0] = gx * s; FL[1] = gy * s; FL[2] = gz * s;
  return e < 0 ? -e : e;
}

/* ----------------------------------------------------------------- lamps */

/* How strongly a lamp shines along the ray that reaches a point, l being the
   unit vector from the point back to the lamp. */
function beam(L, lx, ly, lz) {
  if (L.type === "flood") {
    // A flood lays L.I on its picture's wall wherever its soft-edged plateau
    // reaches, however slanting the light: its strength along this ray is
    // read where the ray meets that wall, and carries on to whatever the ray
    // lights first (the frame, the floor).
    const den = L.wn[0] * lx + L.wn[1] * ly + L.wn[2] * lz;
    if (den <= 0.02) return 0;
    const tw = L.h / den;
    const qx = L.p[0] - lx * tw - L.c[0], qy = L.p[1] - ly * tw - L.c[1], qz = L.p[2] - lz * tw - L.c[2];
    const u = Math.abs(qx * L.wa[0] + qz * L.wa[2]), v = Math.abs(qy);
    const f = (1 - smoothstep(L.hw - L.fi, L.hw + L.fo, u)) * (1 - smoothstep(L.hh - L.fi, L.hh + L.fo, v));
    return f <= 0 ? 0 : f * tw * tw / den;
  }
  const c = -(L.d[0] * lx + L.d[1] * ly + L.d[2] * lz);
  if (c <= 0.02) return 0;
  if (L.type === "spot") {
    // a reflector lamp's beam: bright in the middle and easing off for ever,
    // so its pool on a wall has no rim
    const x = (1 / (c * c) - 1) * L.fall;
    return x > 6 ? 0 : (Math.exp(-x) - 0.00248) * 1.00249;
  }
  return Math.pow(c, L.m);
}

/* All of `lamps` on one point: irradiance in o[0..2], and in o[3..5] the
   light as a vector (its strength by luminance). `boxes` stand in the way. */
function lampLight(lamps, px, py, pz, nx, ny, nz, boxes, o) {
  o[0] = o[1] = o[2] = o[3] = o[4] = o[5] = 0;
  for (let k = 0; k < lamps.length; k++) {
    const L = lamps[k];
    let lx = L.p[0] - px, ly = L.p[1] - py, lz = L.p[2] - pz;
    const d2 = lx * lx + ly * ly + lz * lz;
    const i = 1 / Math.sqrt(d2 || 1e-9);
    lx *= i; ly *= i; lz *= i;
    const cs = nx * lx + ny * ly + nz * lz;
    if (cs <= 0) continue;
    const f = beam(L, lx, ly, lz) / Math.max(d2, 100);
    if (f <= 0) continue;
    // tested from a hair off the surface, so a face never shadows itself
    if (boxes && blocked(px + nx * 0.6, py + ny * 0.6, pz + nz * 0.6, L.p, boxes)) continue;
    const e = f * cs, y = f * L.y;
    o[0] += L.I[0] * e; o[1] += L.I[1] * e; o[2] += L.I[2] * e;
    o[3] += lx * y; o[4] += ly * y; o[5] += lz * y;
  }
  return o;
}

/* -------------------------------------------------------- areas of light */
function areaLight(E) {
  const v = new Float64Array(E.pts.length * 3);
  E.pts.forEach((p, k) => { v[3 * k] = p[0]; v[3 * k + 1] = p[1]; v[3 * k + 2] = p[2]; });
  return { v, m: E.pts.length, n: E.n, L: E.L, y: lum(E.L), lip: E.lip || null, samples: E.samples || null, src: E };
}

/* How much of a cove's light clears the lip it hides behind, toward a point:
   none below the ledge, all of it a little way up. */
function overLip(lip, px, py, pz) {
  const rise = py - lip.y;
  if (rise <= 0) return 0;
  const out = Math.max(1, (px - lip.O[0]) * lip.n[0] + (pz - lip.O[2]) * lip.n[2] - 4);
  return smoothstep(0.02, 0.3, rise / out);
}

function areaLightOn(areas, px, py, pz, nx, ny, nz, boxes, o) {
  for (let k = 0; k < areas.length; k++) {
    const E = areas[k], v = E.v;
    // only the side the light faces
    if ((px - v[0]) * E.n[0] + (py - v[1]) * E.n[1] + (pz - v[2]) * E.n[2] <= 0.3) continue;
    let f = E.lip ? overLip(E.lip, px, py, pz) : 1;
    if (f <= 0) continue;
    const e = polyFlux(v, 0, E.m, px, py, pz, nx, ny, nz);
    if (e <= 0) continue;
    // inside the stair hall the flights stand in the way: the share of the
    // window or doorway a point can see, from a few points across it
    if (boxes && E.samples) {
      let seen = 0;
      for (const q of E.samples) if (!blocked(px + nx * 1.2, py + ny * 1.2, pz + nz * 1.2, q, boxes)) seen++;
      f *= seen / E.samples.length;
      if (f <= 0) continue;
    }
    o[0] += E.L[0] * e * f; o[1] += E.L[1] * e * f; o[2] += E.L[2] * e * f;
    const y = E.y * f;
    o[3] += FL[0] * y; o[4] += FL[1] * y; o[5] += FL[2] * y;
  }
}

/* --------------------------------------------------------------- patches

   Three sizes of the same thing: patches, their quarters, and the quarters'
   quarters — the leaves, each an actual polygon on the surface. */
function level(n) {
  const f = () => new Float64Array(n);
  return { x: f(), y: f(), z: f(), nx: f(), ny: f(), nz: f(), A: f(), r: f(), g: f(), b: f(), Y: f() };
}

function breaks(len, cuts, size) {
  const xs = [0];
  (cuts || []).filter((c) => c > 1 && c < len - 1).sort((a, b) => a - b).concat([len]).forEach((m) => {
    const from = xs[xs.length - 1];
    if (m - from < 0.5) return;
    const n = Math.max(1, Math.round((m - from) / size));
    for (let k = 1; k <= n; k++) xs.push(from + (m - from) * k / n);
  });
  return xs;
}

/* What a leaf reflects: its surface's paint, but a painting where one hangs,
   and the skirting along a wall's foot. */
const HUNG_RGB = [0.2, 0.18, 0.15];
function leafRho(s, u, v, v0, v1) {
  let rho = s.rho;
  if (s.hung) for (const h of s.hung) if (u > h[0] && u < h[1] && v > h[2] && v < h[3]) return HUNG_RGB;
  if (s.foot && v0 < s.foot.v) {
    const f = Math.min(1, (s.foot.v - v0) / (v1 - v0));
    rho = rho.map((c, k) => c * (1 - f) + s.foot.rho[k] * f);
  }
  return rho;
}

function plant(surfs, q) {
  const use = surfs.filter((s) => s.patch !== false && !s.special);
  // a big hall gets bigger patches, so no room costs much more than another:
  // the bounced light is smooth, and about this many patches carry it well
  const area = use.reduce((t, s) => t + s.U * s.V, 0);
  const size = Math.max(q.patch, Math.sqrt(area / q.patches));
  let cap = 0;
  use.forEach((s) => {
    s.bu = breaks(s.U, s.cutU, size);
    s.bv = breaks(s.V, s.cutV, size);
    cap += (s.bu.length - 1) * (s.bv.length - 1);
  });
  const T = {
    n: 0, top: level(cap), mid: level(cap * 4), leaf: level(cap * 16),
    poly: new Float64Array(cap * 16 * 15), np: new Uint8Array(cap * 16), front: new Float32Array(cap * 16),
    rho: new Float64Array(cap * 16 * 3), wall: new Uint8Array(cap), of: [], grids: [],
  };
  const cu = new Float64Array(25), cv = new Float64Array(25), cs = new Float64Array(25), cp = [];
  const fan = [0, 0, 0, 0];
  use.forEach((s) => {
    const nu = s.bu.length - 1, nv = s.bv.length - 1;
    const id = new Int32Array(nu * nv).fill(-1);
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const u0 = s.bu[i], u1 = s.bu[i + 1], v0 = s.bv[j], v1 = s.bv[j + 1];
      const du = (u1 - u0) / 4, dv = (v1 - v0) / 4;
      for (let a = 0; a < 5; a++) for (let b = 0; b < 5; b++) {
        const k = a * 5 + b;
        // a hair inside, so a leaf at the edge of a stair's tread stays on it
        cu[k] = u0 + a * du; cv[k] = clamp(v0 + b * dv, v0 + 1e-3, v1 - 1e-3);
        cp[k] = s.P(cu[k], cv[k]);
        cs[k] = s.side ? s.side(cu[k], cv[k]) : 1;
      }
      let any = false;
      for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
        const lf = T.n * 16 + (((a >> 1) << 1) | (b >> 1)) * 4 + (((a & 1) << 1) | (b & 1));
        T.leaf.A[lf] = 0; T.np[lf] = 0;
        const uc = u0 + (a + 0.5) * du, vc = v0 + (b + 0.5) * dv;
        const ring = [a * 5 + b, a * 5 + 5 + b, a * 5 + 6 + b, a * 5 + 1 + b];
        // the leaf's corners, cut along the surface's own edge where that
        // edge runs through it
        let m = 0, cut = false;
        const at = lf * 15;
        if (s.side) {
          for (let k = 0; k < 4; k++) {
            const p = ring[k], q2 = ring[(k + 1) & 3];
            const inP = cs[p] >= 0, inQ = cs[q2] >= 0;
            if (inP) { T.poly.set(cp[p], at + 3 * m); m++; }
            if (inP !== inQ) {
              const t = cs[p] / (cs[p] - cs[q2]);
              T.poly.set(s.P(cu[p] + (cu[q2] - cu[p]) * t, cv[p] + (cv[q2] - cv[p]) * t), at + 3 * m);
              m++; cut = true;
            }
          }
        } else if (!s.inside || s.inside(uc, vc)) {
          for (let k = 0; k < 4; k++) T.poly.set(cp[ring[k]], at + 3 * k);
          m = 4;
        }
        if (m < 3) continue;
        // its area and middle, as a fan of triangles
        const V = T.poly;
        let fx = 0, fy = 0, fz = 0;
        fan[0] = fan[1] = fan[2] = fan[3] = 0;
        for (let k = 1; k < m - 1; k++) {
          const p = at + 3 * k, r = p + 3;
          const ax = V[p] - V[at], ay = V[p + 1] - V[at + 1], az = V[p + 2] - V[at + 2];
          const bx = V[r] - V[at], by = V[r + 1] - V[at + 1], bz = V[r + 2] - V[at + 2];
          const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
          const t = 0.5 * Math.hypot(cx, cy, cz);
          fan[0] += t; fx += cx; fy += cy; fz += cz;
          for (let c = 0; c < 3; c++) fan[1 + c] += t * (V[at + c] + V[p + c] + V[r + c]) / 3;
        }
        if (fan[0] < 0.5) continue;
        let n = s.N(uc, Math.min(vc, s.V));
        // How far off a leaf's plane counts as in front of it. A leaf that was
        // cut faces the way its own polygon does, and on a vault that polygon
        // isn't quite flat: go by the middle of the whole one, or by the plane
        // alone, and the plaster beside a groin finds itself in front of its
        // own leaf, and glows.
        let front = 0.02;
        if (cut) {
          const l = (fx * n[0] + fy * n[1] + fz * n[2] < 0 ? -1 : 1) / (Math.hypot(fx, fy, fz) || 1);
          n = [fx * l, fy * l, fz * l];
          let off = 0;
          for (let k = 0; k < m; k++) {
            const p = at + 3 * k;
            off = Math.max(off, (V[p] - fan[1] / fan[0]) * n[0] + (V[p + 1] - fan[2] / fan[0]) * n[1] + (V[p + 2] - fan[3] / fan[0]) * n[2]);
          }
          front += 1.2 * off;
        }
        T.front[lf] = front;
        const F = T.leaf;
        F.A[lf] = fan[0]; F.x[lf] = fan[1] / fan[0]; F.y[lf] = fan[2] / fan[0]; F.z[lf] = fan[3] / fan[0];
        F.nx[lf] = n[0]; F.ny[lf] = n[1]; F.nz[lf] = n[2];
        T.np[lf] = m;
        const rho = leafRho(s, uc, vc, v0 + b * dv, v0 + (b + 1) * dv);
        T.rho[3 * lf] = rho[0]; T.rho[3 * lf + 1] = rho[1]; T.rho[3 * lf + 2] = rho[2];
        any = true;
      }
      if (!any) continue;
      gatherUp(T.leaf, T.mid, T.n * 4, 4);
      gatherUp(T.mid, T.top, T.n, 1);
      T.wall[T.n] = s.kind === "wall" ? 1 : 0;
      T.of[T.n] = s;
      id[i * nv + j] = T.n++;
    }
    T.grids.push({ s, nu, nv, id });
  });
  return T;
}

/* A bigger patch from its four quarters: area, middle, facing. */
function gatherUp(from, to, at, count) {
  for (let m = at; m < at + count; m++) {
    let A = 0, x = 0, y = 0, z = 0, nx = 0, ny = 0, nz = 0;
    for (let k = m * 4; k < m * 4 + 4; k++) {
      const a = from.A[k];
      if (!a) continue;
      A += a; x += a * from.x[k]; y += a * from.y[k]; z += a * from.z[k];
      nx += a * from.nx[k]; ny += a * from.ny[k]; nz += a * from.nz[k];
    }
    to.A[m] = A;
    if (!A) continue;
    const l = 1 / (Math.hypot(nx, ny, nz) || 1);
    to.x[m] = x / A; to.y[m] = y / A; to.z[m] = z / A;
    to.nx[m] = nx * l; to.ny[m] = ny * l; to.nz[m] = nz * l;
  }
}

/* How much each patch lights each other one, per unit of its radiance. */
const NEAR = 9;      // nearer than three times its size, a patch is taken apart
function couplings(T) {
  const n = T.n, K = new Float32Array(n * n);
  const { x, y, z, nx, ny, nz, A } = T.top;
  for (let i = 0; i < n; i++) {
    const px = x[i], py = y[i], pz = z[i], ax = nx[i], ay = ny[i], az = nz[i];
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const dx = x[j] - px, dy = y[j] - py, dz = z[j] - pz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > NEAR * A[j]) {
        const ci = ax * dx + ay * dy + az * dz;
        if (ci <= 0) continue;
        const cj = -(nx[j] * dx + ny[j] * dy + nz[j] * dz);
        if (cj > 0) K[i * n + j] = ci * cj * A[j] / (d2 * (d2 + A[j] / PI));
      } else {
        let e = 0;
        for (let k = j * 16; k < j * 16 + 16; k++) {
          const m = T.np[k];
          if (!m) continue;
          const F = T.leaf;
          if ((px - F.x[k]) * F.nx[k] + (py - F.y[k]) * F.ny[k] + (pz - F.z[k]) * F.nz[k] <= Math.max(0.05, T.front[k])) continue;
          e += polyFlux(T.poly, k * 15, m, px, py, pz, ax, ay, az);
        }
        K[i * n + j] = e;
      }
    }
  }
  return K;
}

/* Pass the light round the room. `own` is each patch's reflected direct
   light (radiance); returns what the rest of the room lays on each patch. */
const SWEEPS = 5;
function bounce(T, K, own) {
  const n = T.n;
  const L = Float32Array.from(own), E = new Float32Array(n * 3);
  for (let it = 0; it <= SWEEPS; it++) {
    for (let i = 0; i < n; i++) {
      let r = 0, g = 0, b = 0;
      const row = i * n;
      for (let j = 0; j < n; j++) {
        const k = K[row + j];
        if (k === 0) continue;
        r += k * L[3 * j]; g += k * L[3 * j + 1]; b += k * L[3 * j + 2];
      }
      E[3 * i] = r; E[3 * i + 1] = g; E[3 * i + 2] = b;
      if (it === SWEEPS) continue;
      L[3 * i] = own[3 * i] + T.mr[3 * i] * r / PI;
      L[3 * i + 1] = own[3 * i + 1] + T.mr[3 * i + 1] * g / PI;
      L[3 * i + 2] = own[3 * i + 2] + T.mr[3 * i + 2] * b / PI;
    }
  }
  return E;
}

/* Everything the room's own surfaces send to a point: E into o[0..2], its
   vector into o[3..5]. */
function gather(T, px, py, pz, nx, ny, nz, o) {
  let r = 0, g = 0, b = 0, vx = 0, vy = 0, vz = 0;
  const t = T.top, n = T.n;
  const X = t.x, Y = t.y, Z = t.z, MX = t.nx, MY = t.ny, MZ = t.nz, A = t.A, R = t.r, G = t.g, B = t.b, W = t.Y;
  for (let j = 0; j < n; j++) {
    const dx = X[j] - px, dy = Y[j] - py, dz = Z[j] - pz;
    const d2 = dx * dx + dy * dy + dz * dz;
    const a = A[j];
    if (d2 > NEAR * a) {
      const ci = nx * dx + ny * dy + nz * dz;
      if (ci <= 0) continue;
      const cj = -(MX[j] * dx + MY[j] * dy + MZ[j] * dz);
      if (cj <= 0) continue;
      const w = cj * a / (d2 * (d2 + a * 0.3183));
      const e = ci * w, y = w * W[j];
      r += e * R[j]; g += e * G[j]; b += e * B[j];
      vx += dx * y; vy += dy * y; vz += dz * y;
      continue;
    }
    // close by: its quarters, and the close ones among them leaf by leaf
    const q = T.mid;
    for (let m = j * 4; m < j * 4 + 4; m++) {
      const am = q.A[m];
      if (!am) continue;
      const ex = q.x[m] - px, ey = q.y[m] - py, ez = q.z[m] - pz;
      const e2 = ex * ex + ey * ey + ez * ez;
      if (e2 > NEAR * am) {
        const ci = nx * ex + ny * ey + nz * ez;
        if (ci <= 0) continue;
        const cj = -(q.nx[m] * ex + q.ny[m] * ey + q.nz[m] * ez);
        if (cj <= 0) continue;
        const w = cj * am / (e2 * (e2 + am * 0.3183));
        const e = ci * w, y = w * q.Y[m];
        r += e * q.r[m]; g += e * q.g[m]; b += e * q.b[m];
        vx += ex * y; vy += ey * y; vz += ez * y;
        continue;
      }
      const f = T.leaf;
      for (let k = m * 4; k < m * 4 + 4; k++) {
        const np = T.np[k];
        if (!np) continue;
        const cj = (px - f.x[k]) * f.nx[k] + (py - f.y[k]) * f.ny[k] + (pz - f.z[k]) * f.nz[k];
        if (cj <= T.front[k]) continue;
        const e = polyFlux(T.poly, k * 15, np, px, py, pz, nx, ny, nz);
        if (e <= 0) continue;
        const y = f.Y[k];
        r += e * f.r[k]; g += e * f.g[k]; b += e * f.b[k];
        vx += FL[0] * y; vy += FL[1] * y; vz += FL[2] * y;
      }
    }
  }
  o[0] = r; o[1] = g; o[2] = b; o[3] = vx; o[4] = vy; o[5] = vz;
  return o;
}

/* ----------------------------------------------------------------- atlas

   Texel centres sit exactly on a surface's edges (texel 0 at u = 0, the last
   at u = U), so two faces that meet at an arris each carry the light right
   up to it. */
function pack(surfs) {
  const items = surfs.map((s) => {
    const nu = s.nu || Math.max(2, Math.ceil(s.U / (s.tu || s.t)) + 1);
    const nv = s.nv || Math.max(2, Math.ceil(s.V / (s.tv || s.t)) + 1);
    return { s, nu, nv, w: nu + 2 * PAD, h: nv + 2 * PAD };
  });
  const area = items.reduce((t, it) => t + it.w * it.h, 0);
  let W = 256;
  while (W * W < area * 1.1 && W < 4096) W *= 2;
  items.forEach((it) => { while (it.w > W) W *= 2; });
  items.sort((p, q) => q.h - p.h || q.w - p.w);
  // shelves, each new piece onto the first with room for it
  const shelves = [];
  let H = 0;
  items.forEach((it) => {
    let sh = shelves.find((c) => c.h >= it.h && c.x + it.w <= W && c.h <= it.h * 1.6 + 4);
    if (!sh) { sh = { y: H, h: it.h, x: 0 }; H += it.h; shelves.push(sh); }
    it.x = sh.x; it.y = sh.y;
    sh.x += it.w;
  });
  return { items, W, H: Math.max(4, Math.ceil(H / 4) * 4) };
}

/* Linear light → a 32-bit texel of three 9-bit mantissas and one exponent
   (RGB9_E5): half the memory of half floats, and filtered all the same. */
const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
const SCALE = Array.from({ length: 32 }, (_, e) => Math.pow(2, 24 - e));
function rgb9e5(r, g, b) {
  r = r > 0 ? Math.min(r, 65000) : 0; g = g > 0 ? Math.min(g, 65000) : 0; b = b > 0 ? Math.min(b, 65000) : 0;
  f32[0] = Math.max(r, g, b);
  let e = Math.max(-16, (u32[0] >>> 23) - 127) + 16;
  if (Math.round(f32[0] * SCALE[e]) > 511) e++;
  const k = SCALE[e];
  return ((e << 27) | (Math.round(b * k) << 18) | (Math.round(g * k) << 9) | Math.round(r * k)) >>> 0;
}

/* ------------------------------------------------- the gathering grid */

/* Lines across a stretch from x0 to x1, crowding up to the `edges`. */
function gridLines(x0, x1, edges, q) {
  const xs = [x0, x1];
  edges.forEach((e) => q.near.forEach((d) => { xs.push(e - d, e + d); }));
  const len = x1 - x0, gap = Math.min(1.5, len / 4);
  const s = xs.filter((x) => x >= x0 && x <= x1).sort((a, b) => a - b);
  const kept = [s[0]];
  for (let k = 1; k < s.length; k++) if (s[k] - kept[kept.length - 1] > gap) kept.push(s[k]);
  if (x1 - kept[kept.length - 1] > 1e-6) {
    if (kept.length > 1 && x1 - kept[kept.length - 1] <= gap) kept[kept.length - 1] = x1;
    else kept.push(x1);
  }
  const out = [kept[0]];
  for (let k = 1; k < kept.length; k++) {
    const h = kept[k] - kept[k - 1], n = Math.ceil(h / q.step - 0.15);
    for (let j = 1; j <= n; j++) out.push(kept[k - 1] + h * j / n);
    if (n < 1) out.push(kept[k]);
  }
  return out;
}

/* For each target, the four grid values around it and their weights: a
   cubic through unevenly spaced lines, so the light between them bends
   smoothly instead of folding at every line. `segs` are the stretches the
   lines were laid over; nothing is carried across from one to the next. */
function splineWeights(segs, targets) {
  const n = targets.length, at = new Int32Array(n), W = new Float64Array(n * 4);
  let si = 0, k = 0;
  for (let q = 0; q < n; q++) {
    const t = targets[q];
    while (si < segs.length - 1 && t > segs[si + 1].xs[0] - 1e-9) { si++; k = 0; }
    const { xs, base } = segs[si], m = xs.length;
    while (k < m - 2 && t > xs[k + 1]) k++;
    const h = xs[k + 1] - xs[k], s = clamp((t - xs[k]) / h, 0, 1), i = 1 - s;
    const h10 = s * i * i, h11 = -s * s * i;
    let w0 = 0, w1 = (1 + 2 * s) * i * i, w2 = s * s * (3 - 2 * s), w3 = 0;
    if (k > 0) {
      const p = xs[k] - xs[k - 1], a = h10 * h * h / ((p + h) * p), b = h10 * p / (p + h);
      w0 -= a; w1 += a - b; w2 += b;
    } else { w1 -= h10; w2 += h10; }
    if (k < m - 2) {
      const p = xs[k + 2] - xs[k + 1], a = h11 * p / (h + p), b = h11 * h * h / ((h + p) * p);
      w1 -= a; w2 += a - b; w3 += b;
    } else { w1 -= h11; w2 += h11; }
    at[q] = base + k - 1;
    W[4 * q] = w0; W[4 * q + 1] = w1; W[4 * q + 2] = w2; W[4 * q + 3] = w3;
  }
  return { at, W };
}
function segments(lens, edges, q) {
  // lens: the stretch boundaries [0, …, U]
  const segs = [], all = [];
  for (let k = 0; k < lens.length - 1; k++) {
    const inner = edges ? edges.filter((e) => e >= lens[k] - 1e-6 && e <= lens[k + 1] + 1e-6) : [lens[k], lens[k + 1]];
    const xs = gridLines(lens[k], lens[k + 1], inner, q);
    segs.push({ xs, base: all.length });
    xs.forEach((x) => all.push(x));
  }
  return { segs, all };
}

/* ------------------------------------------------------------------ bake

   The room's general light — downlights, the coves, windows and skylights —
   is balanced the way a lighting designer would: scaled so the walls, on
   average, receive the same general light in every room, whatever mix of
   sources it has. The art spotlights and the glow of the next room through a
   doorway are left as they are, on top: a spot lifts its picture without
   dimming the room around it. Light adds, so each set is solved once and the
   balance is a single factor.

   Then its colour, the way a photographer would: light that has crossed a
   room off oak boards a few times comes out amber, and an eye or a camera
   that has settled in the room sees most of that as white. All the light is
   shifted most of the way to where white walls look white, with the warmth
   of lamplight left in (WHITE). Strongly painted walls are let colour the
   room more. */
export const WALL_TARGET = PI * 0.62;
const WHITE = [1.045, 1.0, 0.945];

/* The floor's light in an open doorway, where one room's boards run on into
   the next's: what a floor there gets from two rooms at once, a little less
   beside the jambs. The rooms are baked apart, so each eases to this same
   light at the line, and the boards cross it without a step. */
const SILL = [3.72, 3.69, 3.6];
const besideJamb = (d) => 1 - 0.15 * Math.exp(-d / 15);

export function bakeRoom(arch, fine) {
  const Q = fine === false ? ROUGH : FINE;
  const out = arch.out, surfs = arch.S;
  const general = (L) => L.type === "down" || (!L.type && !L.w);
  const T = plant(surfs, Q);
  const n = T.n;

  /* ---- each leaf's own light, general and the rest apart ---- */
  out.lights.forEach((L) => { L.y = lum(L.I); });
  const lampsG = out.lights.filter(general), lampsR = out.lights.filter((L) => !general(L));
  const all = out.emitters.concat(out.openings);
  const areasG = all.filter(general).map(areaLight), areasR = all.filter((L) => !general(L)).map(areaLight);
  const EG = new Float32Array(n * 48), ER = new Float32Array(n * 48);
  const o = new Float64Array(6), o2 = new Float64Array(6);
  T.mr = new Float32Array(n * 3);
  const ownG = new Float32Array(n * 3), ownR = new Float32Array(n * 3), inG = new Float32Array(n * 3), inR = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const s = T.of[i], boxes = s.occAll ? s.occ : null;
    const M = T.mid, F = T.leaf;
    for (let m = i * 4; m < i * 4 + 4; m++) {
      if (!M.A[m]) continue;
      o.fill(0); o2.fill(0);
      areaLightOn(areasG, M.x[m], M.y[m], M.z[m], M.nx[m], M.ny[m], M.nz[m], boxes, o);
      areaLightOn(areasR, M.x[m], M.y[m], M.z[m], M.nx[m], M.ny[m], M.nz[m], boxes, o2);
      const g0 = o[0], g1 = o[1], g2 = o[2], r0 = o2[0], r1 = o2[1], r2 = o2[2];
      for (let k = m * 4; k < m * 4 + 4; k++) {
        if (!T.np[k]) continue;
        lampLight(lampsG, F.x[k], F.y[k], F.z[k], F.nx[k], F.ny[k], F.nz[k], boxes, o);
        EG[3 * k] = o[0] + g0; EG[3 * k + 1] = o[1] + g1; EG[3 * k + 2] = o[2] + g2;
        lampLight(lampsR, F.x[k], F.y[k], F.z[k], F.nx[k], F.ny[k], F.nz[k], boxes, o);
        ER[3 * k] = o[0] + r0; ER[3 * k + 1] = o[1] + r1; ER[3 * k + 2] = o[2] + r2;
        const a = F.A[k] / T.top.A[i];
        for (let c = 0; c < 3; c++) {
          const rho = T.rho[3 * k + c];
          T.mr[3 * i + c] += a * rho;
          ownG[3 * i + c] += a * rho * EG[3 * k + c] / PI;
          ownR[3 * i + c] += a * rho * ER[3 * k + c] / PI;
          inG[3 * i + c] += a * EG[3 * k + c];
          inR[3 * i + c] += a * ER[3 * k + c];
        }
      }
    }
  }
  const K = couplings(T);
  const farG = bounce(T, K, ownG), farR = bounce(T, K, ownR);

  /* ---- the balance ---- */
  const onG = [0, 0, 0], onR = [0, 0, 0];
  let area = 0;
  for (let i = 0; i < n; i++) {
    if (!T.wall[i]) continue;
    const a = T.top.A[i];
    for (let c = 0; c < 3; c++) {
      onG[c] += a * (inG[3 * i + c] + farG[3 * i + c]);
      onR[c] += a * (inR[3 * i + c] + farR[3 * i + c]);
    }
    area += a;
  }
  const k = area && lum(onG) > 0 ? clamp((arch.level || 1) * WALL_TARGET / (lum(onG) / area), 0.05, 4) : 1;
  const on = onG.map((v, c) => k * v + onR[c]), paint = (surfs.find((s) => s.kind === "wall") || surfs[0]).rho;
  const pull = 0.85 * (1 - 0.8 * (1 - Math.min(...paint) / Math.max(...paint)));
  let tint = on.map((v, c) => (v > 0 ? clamp(Math.pow(WHITE[c] * lum(on) / (lum(WHITE) * v), pull), 0.7, 1.5) : 1));
  const keep = lum(on) / (lum(on.map((v, c) => v * tint[c])) || 1);
  tint = tint.map((v) => (area ? v * keep : 1));
  const by = (v, f) => v.map((x, c) => x * f * tint[c]);
  lampsG.forEach((L) => { L.I = by(L.I, k); L.y = lum(L.I); });
  lampsR.forEach((L) => { L.I = by(L.I, 1); L.y = lum(L.I); });
  areasG.forEach((E) => { E.L = by(E.L, k); E.y = lum(E.L); });
  areasR.forEach((E) => { E.L = by(E.L, 1); E.y = lum(E.L); });
  const far = new Float32Array(n * 3);
  for (let q = 0; q < far.length; q++) far[q] = (k * farG[q] + farR[q]) * tint[q % 3];
  for (let q = 0; q < EG.length; q++) EG[q] = (k * EG[q] + ER[q]) * tint[q % 3];
  glow(T, far, EG);

  const areas = areasG.concat(areasR), lamps = out.lights;
  /* Everything but the lamps at a point: bounced light and areas of light. */
  const soft = (px, py, pz, nx, ny, nz, boxes, r) => {
    gather(T, px, py, pz, nx, ny, nz, r);
    areaLightOn(areas, px, py, pz, nx, ny, nz, boxes, r);
    return r;
  };

  /* ---- the light map ---- */
  const { items, W, H } = pack(surfs);
  const light = new Uint32Array(W * H), lean = new Uint8Array(W * H * 2).fill(128);
  const ctx = { Q, T, soft, lamps, areas, runs: new Map(), lines: new Map() };
  const doorways = [];
  items.forEach((it) => {
    const s = it.s;
    s.atlas = { x: it.x + PAD, y: it.y + PAD, nu: it.nu, nv: it.nv, W, H };
    if (s.special) { doorways.push(it); return; }
    write(it, s.mould ? bakeMoulding(s, it, ctx) : bakeSurface(s, it, ctx), light, lean, W);
  });
  // a doorway's faces are lit together, once the floor beside it is known
  const byDoor = new Map();
  doorways.forEach((it) => {
    const d = it.s.special.door;
    if (!byDoor.has(d)) byDoor.set(d, []);
    byDoor.get(d).push(it);
  });
  byDoor.forEach((its) => bakeDoorway(its, ctx).forEach((r, q) => write(its[q], r, light, lean, W)));
  (out.arts || []).forEach((pa) => { if (pa.facets) shadeFrame(pa, ctx); });
  return { light, lean, W, H, balance: k, T, K, soft };
}

/* Each patch's glow, from its own light and what the room adds: leaf by leaf
   with the room's share eased between neighbouring patches, then summed back
   up to quarters and whole patches. */
function glow(T, far, own) {
  const F = T.leaf, rgb = [0, 0, 0];
  T.grids.forEach(({ nu, nv, id }) => {
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const p = id[i * nv + j];
      if (p < 0) continue;
      for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
        const lf = p * 16 + (((a >> 1) << 1) | (b >> 1)) * 4 + (((a & 1) << 1) | (b & 1));
        if (!T.np[lf]) continue;
        const fa = (a - 1.5) / 4, fb = (b - 1.5) / 4;
        const i2 = i + (fa < 0 ? -1 : 1), j2 = j + (fb < 0 ? -1 : 1);
        const pick = (x, y) => (x < 0 || y < 0 || x >= nu || y >= nv || id[x * nv + y] < 0 ? p : id[x * nv + y]);
        const pa = pick(i2, j), pb = pick(i, j2), pc = pick(i2, j2);
        const wa = Math.abs(fa), wb = Math.abs(fb);
        for (let c = 0; c < 3; c++) {
          const e = (far[3 * p + c] * (1 - wa) + far[3 * pa + c] * wa) * (1 - wb) +
                    (far[3 * pb + c] * (1 - wa) + far[3 * pc + c] * wa) * wb;
          rgb[c] = T.rho[3 * lf + c] / PI * (e + own[3 * lf + c]);
        }
        F.r[lf] = rgb[0]; F.g[lf] = rgb[1]; F.b[lf] = rgb[2]; F.Y[lf] = lum(rgb);
      }
    }
  });
  const up = (from, to, count) => {
    for (let m = 0; m < count; m++) {
      if (!to.A[m]) continue;
      let r = 0, g = 0, b = 0;
      for (let q = m * 4; q < m * 4 + 4; q++) {
        const a = from.A[q];
        r += a * from.r[q]; g += a * from.g[q]; b += a * from.b[q];
      }
      to.r[m] = r / to.A[m]; to.g[m] = g / to.A[m]; to.b[m] = b / to.A[m];
      to.Y[m] = 0.3 * to.r[m] + 0.59 * to.g[m] + 0.11 * to.b[m];
    }
  };
  up(T.leaf, T.mid, T.n * 4);
  up(T.mid, T.top, T.n);
}

/* A surface's texels into the atlas, its edge texels copied outward. E is
   rgb per texel; V the light as a vector along (u, v, normal). */
function write(it, { E, V }, light, lean, W) {
  const { nu, nv } = it;
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = (i * nv + j) * 3, k = (it.y + PAD + j) * W + it.x + PAD + i;
    light[k] = rgb9e5(E[a], E[a + 1], E[a + 2]);
    if (V) {
      const z = Math.max(V[a + 2], 1e-3);
      lean[2 * k] = Math.round(128 + 127 * clamp(V[a] / z / LEAN, -1, 1));
      lean[2 * k + 1] = Math.round(128 + 127 * clamp(V[a + 1] / z / LEAN, -1, 1));
    }
  }
  for (let j = -PAD; j < nv + PAD; j++) for (let i = -PAD; i < nu + PAD; i++) {
    if (i >= 0 && i < nu && j >= 0 && j < nv) continue;
    const s = (it.y + PAD + clamp(j, 0, nv - 1)) * W + it.x + PAD + clamp(i, 0, nu - 1);
    const d = (it.y + PAD + j) * W + it.x + PAD + i;
    light[d] = light[s]; lean[2 * d] = lean[2 * s]; lean[2 * d + 1] = lean[2 * s + 1];
  }
}

/* Map a surface's (u, v) to its atlas uv. */
export function atlasUV(s) {
  const a = s.atlas;
  return (u, v) => [(a.x + 0.5 + (u / s.U) * (a.nu - 1)) / a.W, (a.y + 0.5 + (v / s.V) * (a.nv - 1)) / a.H];
}

/* ---- one ordinary surface: wall, floor, vault, canvas ---- */
const six = new Float64Array(6);
function bakeSurface(s, it, ctx) {
  const { nu, nv } = it, { Q } = ctx;
  const E = new Float32Array(nu * nv * 3), V = new Float32Array(nu * nv * 3);
  const us = Array.from({ length: nu }, (_, i) => i * s.U / (nu - 1));
  const vs = Array.from({ length: nv }, (_, j) => j * s.V / (nv - 1));
  const boxes = s.occAll ? s.occ : null;
  const inU = Math.min(0.5, s.U / 4), inV = Math.min(0.5, s.V / 4);

  /* the soft light, gathered on the grid */
  const gu = segments([0].concat(s.segU || [], [s.U]), s.gridU, Q), gv = segments([0].concat(s.segV || [], [s.V]), s.gridV, Q);
  const nU = gu.all.length, nV = gv.all.length;
  const G = new Float64Array(nU * nV * 6);
  const done = new Map();
  for (let a = 0; a < nU; a++) for (let b = 0; b < nV; b++) {
    let u = clamp(gu.all[a], inU, s.U - inU), v = clamp(gv.all[b], inV, s.V - inV);
    const at = (a * nV + b) * 6;
    if (s.clampIn) {
      const q = s.clampIn(u, v);
      if (q[0] !== u || q[1] !== v) {
        // beyond the surface's edge the light at the edge carries on; many
        // grid points share one place on it
        u = q[0]; v = q[1];
        const key = Math.round(u * 8) * 65536 + Math.round(v * 8), old = done.get(key);
        if (old != null) { G.copyWithin(at, old, old + 6); continue; }
        done.set(key, at);
      }
    }
    const p = s.P(u, v), m = s.N(u, v);
    ctx.soft(p[0], p[1], p[2], m[0], m[1], m[2], boxes, six);
    const tu = s.TU ? s.TU(u, v) : s.a, tv = s.TV ? s.TV(u, v) : s.b;
    G[at] = six[0]; G[at + 1] = six[1]; G[at + 2] = six[2];
    G[at + 3] = six[3] * tu[0] + six[4] * tu[1] + six[5] * tu[2];
    G[at + 4] = six[3] * tv[0] + six[4] * tv[1] + six[5] * tv[2];
    G[at + 5] = six[3] * m[0] + six[4] * m[1] + six[5] * m[2];
  }
  spread(G, nU, nV, splineWeights(gu.segs, us), splineWeights(gv.segs, vs), nu, nv, E, V);

  /* what stands on it dims it close by: a frame, a trim, a ledge */
  (s.near || []).forEach((r) => {
    const reach = Math.min(70, r.h * 7);
    const i0 = clamp(Math.floor((r.u0 - reach) / s.U * (nu - 1)), 0, nu - 1), i1 = clamp(Math.ceil((r.u1 + reach) / s.U * (nu - 1)), 0, nu - 1);
    const j0 = clamp(Math.floor((r.v0 - reach) / s.V * (nv - 1)), 0, nv - 1), j1 = clamp(Math.ceil((r.v1 + reach) / s.V * (nv - 1)), 0, nv - 1);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const dx = Math.max(r.u0 - us[i], 0, us[i] - r.u1), dy = Math.max(r.v0 - vs[j], 0, vs[j] - r.v1);
      const d = Math.hypot(dx, dy);
      if (d >= reach) continue;
      const vis = 0.5 + 0.5 * d / Math.sqrt(d * d + r.h * r.h);
      const f = 1 - (1 - vis) * (1 - (r.rho || 0)) * (1 - smoothstep(reach * 0.5, reach, d));
      const q = (i * nv + j) * 3;
      E[q] *= f; E[q + 1] *= f; E[q + 2] *= f; V[q] *= f; V[q + 1] *= f; V[q + 2] *= f;
    }
  });

  /* the lamps, texel by texel */
  if (s.a && !boxes) flatLamps(s, us, vs, E, V, ctx.lamps);
  else {
    const list = s.kind === "vault" ? ctx.lamps.filter((L) => L.type === "down") : ctx.lamps;
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const u = clamp(us[i], inU, s.U - inU), v = clamp(vs[j], inV, s.V - inV);
      const p = s.P(u, v), m = s.N(u, v);
      lampLight(list, p[0], p[1], p[2], m[0], m[1], m[2], boxes, six);
      const q = (i * nv + j) * 3;
      E[q] += six[0]; E[q + 1] += six[1]; E[q + 2] += six[2];
      const tu = s.TU ? s.TU(u, v) : s.a, tv = s.TV ? s.TV(u, v) : s.b;
      V[q] += six[3] * tu[0] + six[4] * tu[1] + six[5] * tu[2];
      V[q + 1] += six[3] * tv[0] + six[4] * tv[1] + six[5] * tv[2];
      V[q + 2] += six[3] * m[0] + six[4] * m[1] + six[5] * m[2];
    }
  }
  if (s.aoFn) {
    // a stair's step lines darken all the light there is
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const f = s.aoFn(us[i], vs[j]), q = (i * nv + j) * 3;
      E[q] *= f; E[q + 1] *= f; E[q + 2] *= f;
    }
  }
  if (s.sills) s.sills.forEach((l) => easeToSill(s, l, us, vs, E, ctx));
  return { E, V };
}

/* Six numbers per grid point spread smoothly over the texels between. */
function spread(G, nU, nV, wu, wv, nu, nv, E, V) {
  const mid = new Float64Array(nU * nv * 6);
  for (let a = 0; a < nU; a++) for (let j = 0; j < nv; j++) {
    const to = (a * nv + j) * 6;
    for (let k = 0; k < 4; k++) {
      const w = wv.W[4 * j + k];
      if (w === 0) continue;
      const from = (a * nV + wv.at[j] + k) * 6;
      for (let c = 0; c < 6; c++) mid[to + c] += w * G[from + c];
    }
  }
  for (let i = 0; i < nu; i++) for (let k = 0; k < 4; k++) {
    const w = wu.W[4 * i + k];
    if (w === 0) continue;
    let from = (wu.at[i] + k) * nv * 6, to = i * nv * 3;
    for (let j = 0; j < nv; j++, from += 6, to += 3) {
      E[to] += w * mid[from]; E[to + 1] += w * mid[from + 1]; E[to + 2] += w * mid[from + 2];
      V[to] += w * mid[from + 3]; V[to + 1] += w * mid[from + 4]; V[to + 2] += w * mid[from + 5];
    }
  }
}

/* The lamps on a flat surface, one lamp at a time: its beam over the texels
   it can reach, less the shadows of whatever stands proud of the surface.
   A box's shadow on a plane is worked out as the outline it is, and its edge
   taken soft over about a texel, so no shadow comes out in steps. */
function flatLamps(s, us, vs, E, V, lamps) {
  const nu = us.length, nv = vs.length;
  const texel = Math.max(us[1] - us[0], vs[1] - vs[0]);
  const vis = s.boxes && s.boxes.length ? new Float32Array(nu * nv) : null;
  lamps.forEach((L) => {
    const rx = L.p[0] - s.O[0], ry = L.p[1] - s.O[1], rz = L.p[2] - s.O[2];
    const lh = rx * s.n[0] + ry * s.n[1] + rz * s.n[2];
    if (lh <= 0.5) return;
    const lu = rx * s.a[0] + ry * s.a[1] + rz * s.a[2], lv = rx * s.b[0] + ry * s.b[1] + rz * s.b[2];
    const [i0, i1, j0, j1] = reachOf(L, s, lu, lv, lh, us, vs);
    if (i0 > i1 || j0 > j1) return;
    if (vis) {
      vis.fill(1);
      s.boxes.forEach((b) => { if (b.h < lh - 1) shadow(b, lu, lv, lh, us, vs, i0, i1, j0, j1, 0.55 * texel + 0.4, vis); });
    }
    for (let i = i0; i <= i1; i++) {
      const du = lu - us[i];
      for (let j = j0; j <= j1; j++) {
        const see = vis ? vis[i * nv + j] : 1;
        if (see <= 0) continue;
        const dv = lv - vs[j], d2 = du * du + dv * dv + lh * lh, inv = 1 / Math.sqrt(d2);
        const a = du * inv, b = dv * inv, c = lh * inv;
        const lx = s.a[0] * a + s.b[0] * b + s.n[0] * c, ly = s.a[1] * a + s.b[1] * b + s.n[1] * c, lz = s.a[2] * a + s.b[2] * b + s.n[2] * c;
        const f = beam(L, lx, ly, lz) * see / d2;
        if (f <= 0) continue;
        const q = (i * nv + j) * 3, e = f * c, y = f * L.y;
        E[q] += L.I[0] * e; E[q + 1] += L.I[1] * e; E[q + 2] += L.I[2] * e;
        V[q] += a * y; V[q + 1] += b * y; V[q + 2] += c * y;
      }
    }
  });
}

/* The texels a spotlight's beam can touch on a plane: the box round where
   the rim of its cone lands. Anything else may light the whole plane. */
function reachOf(L, s, lu, lv, lh, us, vs) {
  const whole = [0, us.length - 1, 0, vs.length - 1];
  if (L.type !== "spot") return whole;
  const du = dot(L.d, s.a), dv = dot(L.d, s.b), dn = dot(L.d, s.n);
  const t = Math.sqrt(6 / L.fall);         // the beam's tangent where it has died away
  // two axes across the beam
  const l = Math.hypot(du, dv, dn);
  let ex = -dv, ey = du, ez = 0, el = Math.hypot(ex, ey);
  if (el < 1e-3) { ex = 1; ey = 0; el = 1; }
  ex /= el; ey /= el;
  const fx = (dv * ez - dn * ey) / l, fy = (dn * ex - du * ez) / l, fz = (du * ey - dv * ex) / l;
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (let k = 0; k < 24; k++) {
    const c = Math.cos(k * PI / 12) * t, z = Math.sin(k * PI / 12) * t;
    const rn = dn + ez * c + fz * z;
    if (rn > -0.02) return whole;
    const q = -lh / rn, u = lu + (du + ex * c + fx * z) * q, v = lv + (dv + ey * c + fy * z) * q;
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
  }
  const su = (us.length - 1) / s.U, sv = (vs.length - 1) / s.V;
  return [Math.max(0, Math.floor(u0 * su)), Math.min(us.length - 1, Math.ceil(u1 * su)),
          Math.max(0, Math.floor(v0 * sv)), Math.min(vs.length - 1, Math.ceil(v1 * sv))];
}

/* The shadow a box (u0…u1, v0…v1, standing h proud) throws on its plane from
   a lamp over (lu, lv) at height lh: its foot, its top seen from the lamp,
   and everything between them. */
function shadow(b, lu, lv, lh, us, vs, i0, i1, j0, j1, soft, vis) {
  const k = lh / (lh - b.h);
  const U0 = lu + (b.u0 - lu) * k, U1 = lu + (b.u1 - lu) * k, V0 = lv + (b.v0 - lv) * k, V1 = lv + (b.v1 - lv) * k;
  const a0 = Math.min(b.u0, U0), a1 = Math.max(b.u1, U1), c0 = Math.min(b.v0, V0), c1 = Math.max(b.v1, V1);
  // the two straight edges that join foot to top run away from the lamp
  // through the box's outermost corners, as seen from under the lamp
  const cuts = [];
  if (lu < b.u0 || lu > b.u1 || lv < b.v0 || lv > b.v1) {
    const mu = (b.u0 + b.u1) / 2 - lu, mv = (b.v0 + b.v1) / 2 - lv;
    let lo = null, hi = null;
    [[b.u0, b.v0], [b.u1, b.v0], [b.u1, b.v1], [b.u0, b.v1]].forEach(([u, v]) => {
      const x = u - lu, y = v - lv, l = Math.hypot(x, y) || 1;
      const side = (mu * y - mv * x) / l;
      if (!lo || side < lo.side) lo = { side, x: x / l, y: y / l };
      if (!hi || side > hi.side) hi = { side, x: x / l, y: y / l };
    });
    cuts.push([lo.y, -lo.x], [-hi.y, hi.x]);
  }
  for (let i = i0; i <= i1; i++) {
    const u = us[i], du = Math.max(a0 - u, u - a1);
    if (du >= soft) continue;
    for (let j = j0; j <= j1; j++) {
      const v = vs[j];
      let d = Math.max(du, c0 - v, v - c1);
      if (d >= soft) continue;
      for (let q = 0; q < cuts.length; q++) {
        const e = (u - lu) * cuts[q][0] + (v - lv) * cuts[q][1];
        if (e > d) d = e;
      }
      if (d < soft) vis[i * vs.length + j] *= smoothstep(-soft, soft, d);
    }
  }
}

/* The floor by an open doorway eases to the light both rooms agree on. l: the
   door line — which edge it lies on (axis, at), and its span along that edge.
   Where the door is shut this room lights both sides of the line, and the
   floor under the door carries on from what is here. */
function easeToSill(s, l, us, vs, E, ctx) {
  const nv = vs.length, reach = 130;
  const along = l.axis === "u" ? us : vs, across = l.axis === "u" ? vs : us;
  const edge = l.at > 1 ? across.length - 1 : 0;
  const at = (p, q) => (l.axis === "u" ? (p * nv + q) : (q * nv + p)) * 3;
  if (!l.shared) {
    const k = l.axis === "u" ? 0 : 2, n = along.length - 1;
    ctx.lines.set(l.door, (P) => {
      const x = clamp((P[k] - s.O[k]) / along[n] * n, 0, n), i = Math.min(n - 1, Math.floor(x)), f = x - i;
      return [0, 1, 2].map((c) => E[at(i, edge) + c] * (1 - f) + E[at(i + 1, edge) + c] * f);
    });
    return;
  }
  for (let p = 0; p < along.length; p++) {
    // light from the next room spreads into this one, not along the wall
    const x = clamp(along[p], l.from, l.to), off = 2.2 * Math.abs(along[p] - x);
    if (off >= reach) continue;
    const dim = besideJamb(Math.min(x - l.from, l.to - x));
    for (let q = 0; q < across.length; q++) {
      const d = Math.hypot(across[q] - across[edge], off);
      if (d >= reach) continue;
      const w = 1 - smoothstep(0, reach, d), c = at(p, q);
      for (let k = 0; k < 3; k++) E[c + k] += (SILL[k] * dim - E[c + k]) * w;
    }
  }
}

/* ---- a moulding: long facets, each seeing the room past its neighbours ----

   A run of moulding shares one set of gatherings: every little way along it,
   the soft light for five facings from "back along the wall" to "forward
   along it", which is enough to know it for any facing between. */
const FACINGS = [-PI / 2, -PI / 4, 0, PI / 4, PI / 2];
const FACE_INV = (() => {
  // the five terms 1, cos, sin, cos 2, sin 2 through those five facings
  const M = FACINGS.map((t) => [1, Math.cos(t), Math.sin(t), Math.cos(2 * t), Math.sin(2 * t)]);
  const n = 5, I = M.map((r, i) => r.map((_, j) => (i === j ? 1 : 0)));
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]]; [I[c], I[p]] = [I[p], I[c]];
    const d = M[c][c];
    for (let j = 0; j < n; j++) { M[c][j] /= d; I[c][j] /= d; }
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c];
      for (let j = 0; j < n; j++) { M[r][j] -= f * M[c][j]; I[r][j] -= f * I[c][j]; }
    }
  }
  return I;
})();

function runLight(run, ctx) {
  if (ctx.runs.has(run)) return ctx.runs.get(run);
  const { O, R, C, N } = run, soft = run.recess ? recessed(run.recess, ctx) : ctx.soft;
  const seg = segments([0, run.len], null, { near: [0, 5, 16], step: ctx.Q.run });
  const xs = seg.all, coef = new Float64Array(xs.length * 15);
  xs.forEach((x, a) => {
    const t = run.s0 + clamp(x, 1, run.len - 1);
    const p = [0, 1, 2].map((k) => O[k] + R[k] * t + C[k] * run.probe[0] + N[k] * run.probe[1]);
    FACINGS.forEach((f, q) => {
      const c = Math.cos(f), sn = Math.sin(f);
      const n = [0, 1, 2].map((k) => N[k] * c + C[k] * sn);
      soft(p[0], p[1], p[2], n[0], n[1], n[2], null, six);
      for (let m = 0; m < 5; m++) for (let k = 0; k < 3; k++) coef[a * 15 + m * 3 + k] += FACE_INV[m][q] * six[k];
    });
  });
  const res = { segs: seg.segs, coef, n: xs.length };
  ctx.runs.set(run, res);
  return res;
}

const HORIZON = 0.06;        // a facet's own neighbours cut a lamp off softly, radians
function bakeMoulding(s, it, ctx) {
  const { nu, nv } = it, m = s.mould, run = m.run, { O, R, C, N } = run;
  const E = new Float32Array(nu * nv * 3), V = new Float32Array(nu * nv * 3);
  const us = Array.from({ length: nu }, (_, i) => i * s.U / (nu - 1));
  const rl = runLight(run, ctx), wt = splineWeights(rl.segs, us);
  const rows = m.rows;                   // one per texel row: where it is on the profile, its facing, its horizons
  const ap = run.recess ? opening(run.recess) : null;
  const cf = new Float64Array(15);
  for (let i = 0; i < nu; i++) {
    cf.fill(0);
    for (let k = 0; k < 4; k++) {
      const w = wt.W[4 * i + k];
      if (w !== 0) for (let c = 0; c < 15; c++) cf[c] += w * rl.coef[(wt.at[i] + k) * 15 + c];
    }
    const face = [0, 1, 2].map((k) => Math.max(0, cf[k] + cf[3 + k] + cf[9 + k]));     // square on
    const t = run.s0 + us[i];
    for (let j = 0; j < nv; j++) {
      const w = rows[j], f = Math.atan2(w.nc, w.np);
      const c1 = Math.cos(f), s1 = Math.sin(f), c2 = Math.cos(2 * f), s2 = Math.sin(2 * f);
      const q = (i * nv + j) * 3;
      let y = 0, dy = 0;
      for (let k = 0; k < 3; k++) {
        const e = Math.max(0, cf[k] + cf[3 + k] * c1 + cf[6 + k] * s1 + cf[9 + k] * c2 + cf[12 + k] * s2);
        // what the facet's neighbours hide they also light, a little
        E[q + k] = e * w.vis + (1 - w.vis) * run.rho * face[k];
        const l = k === 0 ? 0.3 : k === 1 ? 0.59 : 0.11;
        y += l * e;
        dy += l * (-cf[3 + k] * s1 + cf[6 + k] * c1 - 2 * cf[9 + k] * s2 + 2 * cf[12 + k] * c2);
      }
      V[q] = 0; V[q + 1] = dy * w.vis; V[q + 2] = Math.max(y * w.vis, 1e-3);
      const px = O[0] + R[0] * t + C[0] * w.c + N[0] * w.p, py = O[1] + R[1] * t + C[1] * w.c + N[1] * w.p, pz = O[2] + R[2] * t + C[2] * w.c + N[2] * w.p;
      const nx = C[0] * w.nc + N[0] * w.np, ny = C[1] * w.nc + N[1] * w.np, nz = C[2] * w.nc + N[2] * w.np;
      const tx = C[0] * w.np - N[0] * w.nc, ty = C[1] * w.np - N[1] * w.nc, tz = C[2] * w.np - N[2] * w.nc;
      for (const L of ctx.lamps) {
        let lx = L.p[0] - px, ly = L.p[1] - py, lz = L.p[2] - pz;
        const d2 = lx * lx + ly * ly + lz * lz, inv = 1 / Math.sqrt(d2);
        lx *= inv; ly *= inv; lz *= inv;
        const cs = lx * nx + ly * ny + lz * nz;
        if (cs <= 0) continue;
        const across = lx * tx + ly * ty + lz * tz;
        const h = Math.atan2(cs, Math.abs(across)), edge = across > 0 ? w.hi : w.lo;
        const see = (edge > 0 ? smoothstep(edge - HORIZON, edge + HORIZON, h) : 1) * (ap ? inOpening(ap, L, px, py, pz) : 1);
        if (see <= 0) continue;
        const b = beam(L, lx, ly, lz) * see / Math.max(d2, 100);
        if (b <= 0) continue;
        const e = b * cs;
        E[q] += L.I[0] * e; E[q + 1] += L.I[1] * e; E[q + 2] += L.I[2] * e;
        V[q] += (lx * R[0] + ly * R[1] + lz * R[2]) * b * L.y; V[q + 1] += across * b * L.y; V[q + 2] += cs * b * L.y;
      }
    }
  }
  return { E, V };
}

/* ---- a picture frame's facets ----

   A frame's photograph carries its carving; its light comes from a small
   baked plane, and each facet of the moulding takes more or less of it by
   the way it faces and what its neighbours hide. Where there is carving in
   relief, every point of it faces its own way. */
function shadeFrame(pa, ctx) {
  const { geo, sides, n, facets } = pa.facets;
  sides.forEach((sd, si) => {
    const p = sd.at;
    // the soft light on a face leaning off the wall toward `axis`, by how far
    const leaning = (axis) => {
      const light = FACINGS.map((f) => {
        const c = Math.cos(f), s = Math.sin(f);
        const m = [0, 1, 2].map((k) => n[k] * c + axis[k] * s);
        ctx.soft(p[0], p[1], p[2], m[0], m[1], m[2], null, six);
        return [six[0], six[1], six[2]];
      });
      const at = (f) => {
        const b = [1, Math.cos(f), Math.sin(f), Math.cos(2 * f), Math.sin(2 * f)], e = [0, 0, 0];
        for (let c = 0; c < 3; c++) for (let m = 0; m < 5; m++) for (let q = 0; q < 5; q++) e[c] += b[m] * FACE_INV[m][q] * light[q][c];
        return e;
      };
      return { flat: light[2], at };
    };
    const lampOn = (x, y, z) => {
      lampLight(ctx.lamps, p[0], p[1], p[2], x, y, z, null, six);
      return [six[0], six[1], six[2]];
    };
    const { flat, at: outward } = leaning(sd.out), flatLamp = lampOn(n[0], n[1], n[2]);
    let lengthways = null;
    const share = (c, lit) => clamp(lit / Math.max(1e-3, flat[c] + flatLamp[c]), 0.18, 1.7);
    facets.forEach(({ side, face, from, to }) => {
      if (side !== si) return;
      if (face) {
        const f = Math.atan2(face.nc, face.np), c = Math.cos(f), s = Math.sin(f);
        const e = outward(f), lp = lampOn(n[0] * c + sd.out[0] * s, n[1] * c + sd.out[1] * s, n[2] * c + sd.out[2] * s);
        const tint = e.map((v, k) => share(k, Math.max(0, v) * face.vis + (1 - face.vis) * 0.35 * flat[k] + lp[k]));
        for (let v = from; v < to; v++) for (let k = 0; k < 3; k++) geo.c[3 * v + k] = tint[k];
        return;
      }
      lengthways = lengthways || leaning(sd.dir).at;
      for (let v = from; v < to; v++) {
        const x = geo.n[3 * v], y = geo.n[3 * v + 1], z = geo.n[3 * v + 2];
        const dot3 = (a) => x * a[0] + y * a[1] + z * a[2], up = dot3(n);
        const e = outward(Math.atan2(dot3(sd.out), up)), l = lengthways(Math.atan2(dot3(sd.dir), up)), lp = lampOn(x, y, z);
        for (let k = 0; k < 3; k++) geo.c[3 * v + k] = share(k, Math.max(0, e[k] + l[k] - flat[k]) + lp[k]);
      }
    });
  });
}

/* ---- a doorway through the wall ----

   Jambs, lintel and floor see each room through the opening: whatever light
   passes the rectangle of the wall's face. The room beyond hasn't been baked
   yet (or was, by another worker's leave), so it is taken to be lit like
   this one, mirrored in the middle of the wall; and what the passage's own
   faces throw at one another fills in the rest. The leaves of a shut door
   stand in the same opening, with only this room to see. */
const opening = ({ w, d }) => ({ O: w.O, a: w.a, n: w.n, l: d.uc - d.ow / 2, r: d.uc + d.ow / 2, h: d.oh });
function mouthOf(ap) {
  const m = new Float64Array(12);
  [[ap.l, 0], [ap.r, 0], [ap.r, ap.h], [ap.l, ap.h]].forEach(([u, v], k) => {
    m[3 * k] = ap.O[0] + ap.a[0] * u; m[3 * k + 1] = v; m[3 * k + 2] = ap.O[2] + ap.a[2] * u;
  });
  return m;
}
const chipsIn = (ctx) => ctx.chips || (ctx.chips = chipsOf(ctx.areas));
/* The soft light on a moulding that stands back in an opening: the room
   through it, and a share of the same sent back by the reveal around. */
function recessed(at, ctx) {
  const ap = opening(at), mouth = mouthOf(ap), chips = chipsIn(ctx), mean = [0, 0, 0];
  const c = (ap.l + ap.r) / 2;
  through(ctx.T, chips, ap, ap.O[0] + ap.a[0] * c - ap.n[0] * 9, ap.h / 2, ap.O[2] + ap.a[2] * c - ap.n[2] * 9, ap.n[0], 0, ap.n[2], mean);
  return (px, py, pz, nx, ny, nz, _, o) => {
    through(ctx.T, chips, ap, px, py, pz, nx, ny, nz, o);
    const rest = 0.3 * Math.max(0, 1 - polyFlux(mouth, 0, 4, px, py, pz, nx, ny, nz) / PI);
    for (let k = 0; k < 3; k++) o[k] += rest * mean[k];
    return o;
  };
}
function through(T, chips, ap, px, py, pz, nx, ny, nz, o) {
  o[0] = o[1] = o[2] = 0;
  const { O, a, n, l, r, h } = ap;
  const deep = -((px - O[0]) * n[0] + (pz - O[2]) * n[2]);
  if (deep < 0) return o;
  const take = (x, y, z, mx, my, mz, A, R, G, B) => {
    const dx = x - px, dy = y - py, dz = z - pz;
    const ci = nx * dx + ny * dy + nz * dz;
    if (ci <= 0) return;
    const cj = -(mx * dx + my * dy + mz * dz);
    if (cj <= 0) return;
    const far = (x - O[0]) * n[0] + (z - O[2]) * n[2];
    if (far <= 0) return;
    // where the ray crosses the wall's face, and how wide the patch is there
    const t = deep / (deep + far), half = Math.max(1e-3, 0.5 * Math.sqrt(A) * t);
    const cu = (px + dx * t - O[0]) * a[0] + (pz + dz * t - O[2]) * a[2], cv = py + dy * t;
    const su = (Math.min(cu + half, r) - Math.max(cu - half, l)) / (2 * half);
    if (su <= 0) return;
    const sv = (Math.min(cv + half, h) - Math.max(cv - half, 0)) / (2 * half);
    if (sv <= 0) return;
    const d2 = dx * dx + dy * dy + dz * dz;
    const e = ci * cj * A / (d2 * (d2 + A * 0.3183)) * Math.min(1, su) * Math.min(1, sv);
    o[0] += e * R; o[1] += e * G; o[2] += e * B;
  };
  const q = T.mid, count = T.n * 4;
  for (let m = 0; m < count; m++) if (q.A[m]) take(q.x[m], q.y[m], q.z[m], q.nx[m], q.ny[m], q.nz[m], q.A[m], q.r[m], q.g[m], q.b[m]);
  for (const c of chips) take(c.x, c.y, c.z, c.nx, c.ny, c.nz, c.A, c.L[0], c.L[1], c.L[2]);
  return o;
}
/* How much of a lamp shows through the opening from a point inside it. */
function inOpening({ O, a, n, l, r, h }, L, px, py, pz) {
  const deep = Math.max(0, -((px - O[0]) * n[0] + (pz - O[2]) * n[2]));
  const lx = L.p[0] - px, ly = L.p[1] - py, lz = L.p[2] - pz;
  const far = (L.p[0] - O[0]) * n[0] + (L.p[2] - O[2]) * n[2], t = deep / (deep + far);
  const cu = (px + lx * t - O[0]) * a[0] + (pz + lz * t - O[2]) * a[2], cv = py + ly * t;
  // the shadow's soft edge lies outside the opening: a jamb is in the plane
  // of its own edge, and that edge never shades it
  const w = 0.8 + 6 * t;
  return smoothstep(l - w, l, cu) * (1 - smoothstep(r, r + w, cu)) * (1 - smoothstep(h, h + w, cv));
}
function lampsThrough(lamps, ap, px, py, pz, nx, ny, nz, o) {
  o[0] = o[1] = o[2] = 0;
  for (const L of lamps) {
    const see = inOpening(ap, L, px, py, pz);
    if (see <= 0) continue;
    let lx = L.p[0] - px, ly = L.p[1] - py, lz = L.p[2] - pz;
    const d2 = lx * lx + ly * ly + lz * lz, inv = 1 / Math.sqrt(d2);
    lx *= inv; ly *= inv; lz *= inv;
    const cs = lx * nx + ly * ny + lz * nz;
    if (cs <= 0) continue;
    const e = beam(L, lx, ly, lz) * cs * see / d2;
    o[0] += L.I[0] * e; o[1] += L.I[1] * e; o[2] += L.I[2] * e;
  }
  return o;
}

/* An area of light as a handful of little ones, for looking at through a
   doorway. */
function chipsOf(areas) {
  const chips = [];
  areas.forEach((E) => {
    if (E.src.w || E.lip) return;           // a doorway's own glow; a cove its ledge hides
    const p = E.src.pts;
    const put = (q, A) => chips.push({ x: q[0], y: q[1], z: q[2], nx: E.n[0], ny: E.n[1], nz: E.n[2], A, L: E.L });
    const mix = (s, t) => [0, 1, 2].map((k) => (p[0][k] * (1 - s) + p[1][k] * s) * (1 - t) + (p[3][k] * (1 - s) + p[2][k] * s) * t);
    if (p.length === 4) {
      const w = Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]);
      const h = Math.hypot(p[3][0] - p[0][0], p[3][1] - p[0][1], p[3][2] - p[0][2]);
      const a = Math.max(1, Math.ceil(w / 90)), b = Math.max(1, Math.ceil(h / 90));
      for (let i = 0; i < a; i++) for (let j = 0; j < b; j++) put(mix((i + 0.5) / a, (j + 0.5) / b), w * h / (a * b));
      return;
    }
    const m = p[0].map((_, k) => p.reduce((t, c) => t + c[k], 0) / p.length);
    for (let i = 0; i < p.length; i += 3) {
      const a = p[i], b = p[Math.min(p.length - 1, i + 3)];
      const u = a.map((v, k) => v - m[k]), v = b.map((c, k) => c - m[k]);
      const A = 0.5 * Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
      if (A > 1) put(m.map((c, k) => (c + a[k] + b[k]) / 3), A);
    }
  });
  return chips;
}

function bakeDoorway(its, ctx) {
  const sp = its[0].s.special, { w, d, T: thick, open } = sp;
  const ap = opening(sp), mouth = mouthOf(ap), chips = chipsIn(ctx);
  const e = [0, 0, 0], e2 = [0, 0, 0];
  /* Both ways out: straight for this room, and for the one beyond from the
     mirrored spot — as deep from the far face as this is from the near. */
  const FULL = 40;
  const flip = (p) => {
    const deep = -((p[0] - w.O[0]) * w.n[0] + (p[2] - w.O[2]) * w.n[2]);
    const m = (FULL - 2 * deep);
    return [p[0] - w.n[0] * m, p[1], p[2] - w.n[2] * m];
  };
  const faces = its.map((it) => {
    const s = it.s, { nu, nv } = it;
    const depthIsU = s.special.reveal === "jamb";
    const us = Array.from({ length: nu }, (_, i) => i * s.U / (nu - 1)), vs = Array.from({ length: nv }, (_, j) => j * s.V / (nv - 1));
    const dq = { near: [0, 5, 12], step: 14 }, lq = { near: [0, 8, 24], step: 40 };
    const gu = segments([0, s.U], null, depthIsU ? dq : lq), gv = segments([0, s.V], null, depthIsU ? lq : dq);
    const nU = gu.all.length, nV = gv.all.length, G = new Float64Array(nU * nV * 6);
    let sum = [0, 0, 0], openSum = 0;
    for (let a = 0; a < nU; a++) for (let b = 0; b < nV; b++) {
      const u = clamp(gu.all[a], 0.4, s.U - 0.4), v = clamp(gv.all[b], 0.4, s.V - 0.4);
      const p = s.P(u, v), m = s.N(u, v), q = flip(p), at = (a * nV + b) * 6;
      through(ctx.T, chips, ap, p[0], p[1], p[2], m[0], m[1], m[2], e);
      let see = polyFlux(mouth, 0, 4, p[0], p[1], p[2], m[0], m[1], m[2]) / PI;
      G[at] = e[0]; G[at + 1] = e[1]; G[at + 2] = e[2];
      if (open) {
        through(ctx.T, chips, ap, q[0], q[1], q[2], m[0], m[1], m[2], e);
        see += polyFlux(mouth, 0, 4, q[0], q[1], q[2], m[0], m[1], m[2]) / PI;
        for (let c = 0; c < 3; c++) G[at + c] += e[c];
      }
      G[at + 3] = Math.max(0, 1 - see);     // the share of its view that is the passage itself
      for (let c = 0; c < 3; c++) sum[c] += G[at + c] / (nU * nV);
      openSum += see / (nU * nV);
    }
    return { it, s, us, vs, gu, gv, nU, nV, G, sum, openSum };
  });
  const broad = faces.filter((f) => !f.s.special.slight);       // all but the slope on a jamb's base, a finger wide
  const mean = [0, 1, 2].map((c) => broad.reduce((t, f) => t + f.sum[c], 0) / broad.length);
  const shut = 1 - broad.reduce((t, f) => t + f.openSum, 0) / broad.length;
  const rho = [0.52, 0.47, 0.4];
  const within = mean.map((v, c) => rho[c] * v / (1 - rho[c] * clamp(shut, 0, 0.8)));
  return faces.map(({ it, s, us, vs, gu, gv, nU, nV, G }) => {
    const { nu, nv } = it;
    for (let k = 0; k < nU * nV; k++) for (let c = 0; c < 3; c++) G[k * 6 + c] += G[k * 6 + 3] * within[c];
    for (let k = 0; k < nU * nV; k++) G[k * 6 + 3] = 0;
    const E = new Float32Array(nu * nv * 3), V = new Float32Array(nu * nv * 3);
    spread(G, nU, nV, splineWeights(gu.segs, us), splineWeights(gv.segs, vs), nu, nv, E, V);
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const p = s.P(clamp(us[i], 0.05, s.U - 0.05), clamp(vs[j], 0.05, s.V - 0.05)), m = s.N(us[i], vs[j]), q = (i * nv + j) * 3;
      lampsThrough(ctx.lamps, ap, p[0], p[1], p[2], m[0], m[1], m[2], e);
      if (open) { const f = flip(p); lampsThrough(ctx.lamps, ap, f[0], f[1], f[2], m[0], m[1], m[2], e2); }
      for (let c = 0; c < 3; c++) E[q + c] = Math.max(0, E[q + c]) + e[c] + (open ? e2[c] : 0);
    }
    // the floor meets each room's own at the light they agree on
    if (s.special.reveal === "floor") {
      const line = ctx.lines.get(d);
      for (let i = 0; i < nu; i++) {
        const dim = besideJamb(Math.min(us[i], s.U - us[i])), agreed = SILL.map((v) => v * dim);
        const here = line ? line(s.P(us[i], 0)) : agreed;
        for (let j = 0; j < nv; j++) {
          const q = (i * nv + j) * 3;
          const a = 1 - smoothstep(0, 22, vs[j]), b = open ? 1 - smoothstep(0, 22, s.V - vs[j]) : 0;
          for (let c = 0; c < 3; c++) {
            E[q + c] += (here[c] - E[q + c]) * a;
            E[q + c] += (agreed[c] - E[q + c]) * b;
          }
        }
      }
    }
    return { E, V: null };
  });
}
