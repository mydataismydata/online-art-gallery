/* The museum's surfaces. The limestone of the door surrounds and the
   plaster's roller stipple are each drawn once by a fragment shader into a
   texture on the visitor's own GPU; so is the oak of the floors, the stairs
   and the woodwork, over the one small picture of real grain that is fetched
   for it. The signs — exit, placard, floor marker — are lettered on 2-D
   canvases. */

import * as THREE from "../vendor/three/three.module.min.js";

/* Shared GLSL: hashing and value noise, enough for wood and stone. */
const NOISE = /* glsl */ `
float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash21(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1, 0)), u.x),
             mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), u.x), u.y);
}
// Noise that tiles with period per (in lattice cells), so the texture repeats seamlessly.
float tnoise(vec2 p, vec2 per) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 a = mod(i, per), b = mod(i + 1.0, per);
  return mix(mix(hash21(a), hash21(vec2(b.x, a.y)), u.x),
             mix(hash21(vec2(a.x, b.y)), hash21(b), u.x), u.y);
}
float tfbm(vec2 p, vec2 per) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * tnoise(p, per); p *= 2.0; per *= 2.0; a *= 0.5; }
  return s;
}
`;

const VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

/* Render one fragment shader into a square texture. Colour goes into an sRGB
   target (the shader writes linear colour; the hardware encodes it), relief
   into a linear one. Mipmaps and anisotropy are on, since these surfaces are
   seen raking away from the eye. `again` is a texture made before, to be
   drawn afresh. */
function bake(renderer, frag, size, opts, again) {
  const rt = again || new THREE.WebGLRenderTarget(size, size, {
    type: THREE.UnsignedByteType,
    colorSpace: opts.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping,
    // a board's grain runs on into its own mirror image, so it has no seam
    wrapT: opts.mirror ? THREE.MirroredRepeatWrapping : THREE.RepeatWrapping,
    // set here or not at all: a render target's sampling is fixed when it's made
    anisotropy: renderer.capabilities.getMaxAnisotropy(),
    depthBuffer: false,
  });
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: "varying vec2 vUv;\nconst float PX = 1.0 / " + rt.width.toFixed(1) + ";\n" + NOISE + frag,
    uniforms: { uOak: { value: opts.oak || null } },
    depthTest: false,
    depthWrite: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  const scene = new THREE.Scene();
  scene.add(quad);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const prevTarget = renderer.getRenderTarget();
  renderer.setRenderTarget(rt);
  renderer.render(scene, cam);
  renderer.setRenderTarget(prevTarget);
  quad.geometry.dispose();
  mat.dispose();
  return rt;
}

/* Relief is kept as slopes, magnified so eight bits hold them finely: a
   material reads them back with this as its normal map's scale. */
export const RELIEF = 0.125;
const PUT_SLOPE = /* glsl */ `
vec4 putSlope(vec2 s) { return vec4(normalize(vec3(-s / ${RELIEF}, 1.0)) * 0.5 + 0.5, 1.0); }
`;

/* ----------------------------------------------------------------------- oak

   The grain is real. static/img/oak.webp is sixteen lengths of oak side by
   side, each BOARD cm wide and PLANK cm long, pieced together from a
   photograph of an oak floor with its light taken out, so every board has the
   run of a real one: mostly quiet straight grain, here and there an arch or a
   dark streak. What a picture that size can't hold is drawn over it: the open
   pores, hair-thin dashes along the grain that crowd into the dark bands, and
   the finest fibre between them. Until the picture arrives the boards are
   plain oak, pores and all. */
export const BOARD = 14, PLANK = 200, PLANKS = 16;
const OAK_MID = [0.335, 0.200, 0.098];
const WOOD = /* glsl */ `
uniform sampler2D uOak;
vec4 cubic(float f) { return vec4(f * (-0.5 + f * (1.0 - 0.5 * f)), 1.0 + f * f * (1.5 * f - 2.5), f * (0.5 + f * (2.0 - 1.5 * f)), f * f * (0.5 * f - 0.5)); }
// board n of the picture, at 0 … 1 across it and along it: a curve through
// its own points, never past its own edge
vec3 oak(float n, vec2 at) {
  vec2 size = vec2(textureSize(uOak, 0));
  float w = size.x / ${PLANKS}.0;
  vec2 p = vec2(at.x * w, at.y * size.y) - 0.5, i = floor(p);
  vec4 wx = cubic(p.x - i.x), wy = cubic(p.y - i.y);
  vec3 sum = vec3(0.0);
  for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) {
    vec2 q = vec2(n * w + clamp(i.x + float(x) - 1.0, 0.0, w - 1.0), clamp(i.y + float(y) - 1.0, 0.0, size.y - 1.0));
    sum += texelFetch(uOak, ivec2(q + 0.5), 0).rgb * wx[x] * wy[y];
  }
  return max(sum, vec3(0.0));
}
// the fine work at a spot q (cm across and along) where the picture shows this
// much grain: what it takes off the colour (x), how rough it is (y), its height (z)
vec3 fine(vec3 grain, vec2 q, float id) {
  float y = q.y + id * 371.0;
  float spring = smoothstep(1.02, 0.60, dot(grain, vec3(0.30, 0.59, 0.11)) / ${(0.30 * OAK_MID[0] + 0.59 * OAK_MID[1] + 0.11 * OAK_MID[2]).toFixed(4)});
  float pore = vnoise(vec2(q.x * 15.0 + id * 17.0, y * 0.8)) * 0.6 + vnoise(vec2(q.x * 27.0 + 5.0, y * 1.5)) * 0.4;
  pore = smoothstep(0.50, 0.74, pore) * (0.20 + 0.80 * spring);
  float fibre = vnoise(vec2(q.x * 9.0 + id * 31.0, y * 0.10)) * 0.55 + vnoise(vec2(q.x * 21.0, y * 0.21)) * 0.45 - 0.5;
  // the finish sinks into the pores and stands on the hard wood
  return vec3((1.0 - 0.26 * pore) * (1.0 + 0.11 * fibre), 0.36 + 0.16 * spring + 0.20 * pore + 0.05 * fibre,
              -0.0016 * spring - 0.0030 * pore + 0.0010 * fibre);
}
`;
const AT_PLANK = /* glsl */ `
vec2 onPlank(vec2 uv, float n) { return vec2(clamp(uv.x * ${PLANKS}.0 - n, 0.0, 1.0), uv.y); }
vec3 plankFine(vec3 grain, vec2 uv, float n) {
  vec2 at = onPlank(uv, n);
  return fine(grain, vec2((at.x - 0.5) * ${BOARD}.0, at.y * ${PLANK}.0), n + 1.0);
}
`;
/* The floor's boards. The floor's own shader (materials.js) lays them: every
   board in a room shows its own stretch of one of them, turned either way. */
const PLANK_COLOR = WOOD + AT_PLANK + /* glsl */ `
void main() {
  float n = floor(vUv.x * ${PLANKS}.0);
  vec3 grain = oak(n, onPlank(vUv, n));
  vec2 sum = vec2(0.0);
  for (int i = 0; i < 3; i++) for (int j = 0; j < 2; j++)
    sum += plankFine(grain, vUv + (vec2((float(i) + 0.5) / 3.0, (float(j) + 0.5) / 2.0) - 0.5) * PX, n).xy;
  gl_FragColor = vec4(grain * sum.x / 6.0, sum.y / 6.0);
}
`;
const PLANK_SLOPE = WOOD + AT_PLANK + PUT_SLOPE + /* glsl */ `
float h(vec2 uv, float n) { return plankFine(oak(n, onPlank(uv, n)), uv, n).z; }
void main() {
  float n = floor(vUv.x * ${PLANKS}.0);
  vec2 d = vec2(PX * 0.7, 0.0);
  gl_FragColor = putSlope(vec2(h(vUv + d.xy, n) - h(vUv - d.xy, n), h(vUv + d.yx, n) - h(vUv - d.yx, n)) / (1.4 * PX * vec2(${PLANKS * BOARD}.0, ${PLANK}.0)));
}
`;

/* Oak for the woodwork — treads and risers, handrails, skirting, the frames
   of the lunettes: five staves of 12 cm, each cut from one of the same boards. */
export const OAK_TILE = [60, PLANK], STAVES = 5;
const OAK_COLOR = WOOD + /* glsl */ `
void main() {
  float k = floor(vUv.x * ${STAVES}.0), n = mod(k * 3.0 + 2.0, ${PLANKS}.0);
  vec2 at = vec2((0.5 * ${(BOARD - OAK_TILE[0] / STAVES).toFixed(1)} + fract(vUv.x * ${STAVES}.0) * ${(OAK_TILE[0] / STAVES).toFixed(1)}) / ${BOARD}.0, vUv.y);
  vec3 grain = oak(n, at);
  float sum = 0.0;
  for (int i = 0; i < 3; i++) for (int j = 0; j < 2; j++)
    sum += fine(grain, vec2((at.x - 0.5) * ${BOARD}.0, at.y * ${PLANK}.0) + (vec2((float(i) + 0.5) / 3.0, (float(j) + 0.5) / 2.0) - 0.5) * PX * vec2(${OAK_TILE[0]}.0, ${PLANK}.0), k + 40.0).x;
  gl_FragColor = vec4(grain * sum / 6.0 * (0.94 + 0.12 * hash11(k + 2.2)), 1.0);
}
`;

/* ----------------------------------------------------------------- limestone

   A shelly limestone, honed: pale and warm, faintly clouded, peppered with
   grains and broken bits of shell a few millimetres long, and pitted where
   some of them have dropped out. The tile is STONE_TILE cm. */
export const STONE_TILE = 96;
const STONE = PUT_SLOPE + /* glsl */ `
// bits of shell: one in most cells of a jittered grid, a leaning sliver.
// Returns how much of one is here, and its own shade in k.
float shell(vec2 p, float per, float keep, out float k) {
  vec2 i = floor(p), f = fract(p);
  float best = 0.0; k = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 o = vec2(float(x), float(y)), id = mod(i + o, per);
    float h = hash21(id + 3.7);
    if (h > keep) continue;
    vec2 c = o + vec2(hash21(id + 11.0), hash21(id + 23.0)) - f;
    float a = 6.2832 * hash21(id + 37.0), ca = cos(a), sa = sin(a);
    c = vec2(ca * c.x + sa * c.y, -sa * c.x + ca * c.y);
    c.y += 0.6 * c.x * c.x;                         // a curl to it
    float s = 0.18 + 0.34 * hash21(id + 51.0);
    float d = length(c / vec2(s, s * (0.16 + 0.34 * hash21(id + 67.0))));
    float m = 1.0 - smoothstep(0.55, 1.0, d);
    if (m > best) { best = m; k = hash21(id + 83.0) * 2.0 - 1.0; }
  }
  return best;
}
// pits: small ragged holes, thicker in some beds than others
float pits(vec2 uv) {
  vec2 q = uv * 120.0 + 0.7 * vec2(tnoise(uv * 300.0, vec2(300.0)), tnoise(uv * 300.0 + 17.0, vec2(300.0)));
  vec2 i = floor(q), f = fract(q);
  float best = 0.0, much = 0.02 + 0.09 * tnoise(uv * vec2(4.0, 11.0) + 5.0, vec2(4.0, 11.0));
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 o = vec2(float(x), float(y)), id = mod(i + o, 120.0);
    float h = hash21(id + 91.0);
    if (h > much) continue;
    float s = 0.08 + 0.26 * pow(hash21(id + 5.0), 2.0);
    vec2 c = (o + vec2(hash21(id + 61.0), hash21(id + 73.0)) - f) * vec2(1.0, 1.5);
    best = max(best, 1.0 - smoothstep(s * 0.6, s, length(c)));
  }
  return best;
}
float grain(vec2 uv) { return 0.5 * tnoise(uv * 512.0, vec2(512.0)) + 0.5 * tnoise(uv * 330.0, vec2(330.0)) - 0.5; }
`;
const STONE_COLOR = STONE + /* glsl */ `
void main() {
  float cloud = tfbm(vUv * 5.0, vec2(5.0)) - 0.5, warm = tfbm(vUv * 7.0 + 3.0, vec2(7.0)) - 0.5;
  vec3 c = vec3(0.595, 0.548, 0.470) * (1.0 + 0.16 * cloud);
  c *= vec3(1.0 + 0.05 * warm, 1.0, 1.0 - 0.09 * warm);
  float k1, k2, k3;
  float s1 = shell(vUv * 34.0, 34.0, 0.55, k1), s2 = shell(vUv * 90.0, 90.0, 0.7, k2), s3 = shell(vUv * 210.0, 210.0, 0.8, k3);
  c *= 1.0 + 0.13 * s1 * k1 + 0.15 * s2 * k2 + 0.13 * s3 * k3;
  c *= 1.0 + 0.16 * grain(vUv);
  c *= 1.0 - 0.24 * pits(vUv);
  gl_FragColor = vec4(c, 1.0);
}
`;
const STONE_SLOPE = STONE + /* glsl */ `
float h(vec2 uv) { float k; return -0.010 * pits(uv) + 0.004 * grain(uv) + 0.002 * shell(uv * 90.0, 90.0, 0.7, k); }
void main() {
  vec2 d = vec2(PX, 0.0);
  gl_FragColor = putSlope(vec2(h(vUv + d.xy) - h(vUv - d.xy), h(vUv + d.yx) - h(vUv - d.yx)) / (2.0 * PX * ${STONE_TILE}.0));
}
`;

/* ------------------------------------------------------------------- plaster

   Painted with a roller: a close stipple of low bumps, thicker here than
   there, over the slow unevenness of hand-floated plaster. Relief only — the
   light does the rest. The tile is PLASTER_TILE cm. */
export const PLASTER_TILE = 64;
const PLASTER_SLOPE = PUT_SLOPE + /* glsl */ `
float h(vec2 uv) {
  vec2 w = uv + 0.004 * (vec2(tnoise(uv * 40.0, vec2(40.0)), tnoise(uv * 40.0 + 7.0, vec2(40.0))) - 0.5);
  float stipple = 0.55 * tnoise(w * 150.0, vec2(150.0)) + 0.30 * tnoise(w * 256.0 + 3.0, vec2(256.0)) + 0.15 * tnoise(uv * 420.0, vec2(420.0));
  float thick = 0.45 + 0.9 * tnoise(uv * 9.0 + 2.0, vec2(9.0));
  return 0.024 * smoothstep(0.30, 0.78, stipple) * thick + 0.05 * tnoise(uv * 8.0, vec2(8.0)) + 0.020 * tnoise(uv * 21.0 + 5.0, vec2(21.0));
}
void main() {
  vec2 d = vec2(PX, 0.0);
  gl_FragColor = putSlope(vec2(h(vUv + d.xy) - h(vUv - d.xy), h(vUv + d.yx) - h(vUv - d.yx)) / (2.0 * PX * ${PLASTER_TILE}.0));
}
`;

/* Every texture the museum draws for itself, once per walk. `small` halves
   the sizes for phones, whose GPU memory is the scarce thing. */
export function makeTextures(renderer, small) {
  const S = small ? 1024 : 2048;
  // plain oak, till its picture comes
  const plain = new THREE.DataTexture(new Uint8Array(4 * PLANKS).map((_, k) => [156, 124, 88, 255][k & 3]), PLANKS, 1);
  plain.colorSpace = THREE.SRGBColorSpace;
  plain.needsUpdate = true;
  const tex = {
    plankMap: bake(renderer, PLANK_COLOR, S, { srgb: true, oak: plain }),
    plankSlope: bake(renderer, PLANK_SLOPE, S, { oak: plain }),
    oakMap: bake(renderer, OAK_COLOR, S / 2, { srgb: true, mirror: true, oak: plain }),
    stoneMap: bake(renderer, STONE_COLOR, S / 2, { srgb: true }),
    stoneSlope: bake(renderer, STONE_SLOPE, S / 2, {}),
    plasterSlope: bake(renderer, PLASTER_SLOPE, S / 2, {}),
  };
  plain.dispose();
  return tex;
}
/* The picture of the grain is here: the same oak again, with it. */
export function layGrain(renderer, tex, oak) {
  bake(renderer, PLANK_COLOR, 0, { oak }, tex.plankMap);
  bake(renderer, PLANK_SLOPE, 0, { oak }, tex.plankSlope);
  bake(renderer, OAK_COLOR, 0, { oak }, tex.oakMap);
}

/* -------------------------------------------------------------- canvases */

function canvasTexture(cv, srgb) {
  const tex = new THREE.CanvasTexture(cv);
  if (srgb !== false) tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

/* A gilt frame's photograph, made ready to wrap round a moulding. It was cut
   out of a bright background: its outer few pixels are pale with it, its
   inner edge too, and the opening is empty. Both edges are replaced by the
   clean gilding next to them, turned back on itself, and so is the opening,
   so nothing pale or black can creep in where the moulding ends. `f` says how
   wide each side's strip is, in pixels (arch.js).
   A frame that belongs to one painting comes ready: its four `rails` whole,
   one under the other, each running the way the moulding does with its sight
   edge uppermost, then plain gilding for its `outer` side and its name
   `plate`. Each is x, y, width, height; the plate's last is pixels to the cm. */
export const FRAME_PNG = [
  { W: 1332, H: 459, t: 62, r: 64, b: 62, l: 66 },
  { W: 647, H: 807, t: 114, r: 111, b: 110, l: 113 },
  { W: 4096, H: 596, rails: { b: [0, 4, 4096, 141], t: [0, 153, 4096, 141], r: [0, 302, 2770, 141], l: [0, 451, 2770, 141] },
    outer: [2782, 306, 1306, 64], plate: [2790, 459, 332, 89, 16.7] },
];
export function frameTexture(image, f) {
  const W = image.width, H = image.height;
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const g = cv.getContext("2d", { willReadFrequently: true });
  g.drawImage(image, 0, 0);
  const img = g.getImageData(0, 0, W, H), src = new Uint32Array(img.data.buffer.slice(0)), dst = new Uint32Array(img.data.buffer);
  const OUT = Math.round(f.t * 0.1), IN = Math.max(3, Math.round(f.t * 0.05));
  const back = (d, most) => Math.min(d, most);
  const x0 = f.l - IN, x1 = W - 1 - f.r + IN, y0 = f.t - IN, y1 = H - 1 - f.b + IN;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let sx = x, sy = y;
    if (x > x0 && x < x1 && y > y0 && y < y1) {
      // the sight edge and the opening: from whichever side is nearest
      const l = x - x0, r = x1 - x, t = y - y0, b = y1 - y, m = Math.min(l, r, t, b);
      if (m === l) sx = x0 - back(l, x0 - OUT);
      else if (m === r) sx = x1 + back(r, W - 1 - OUT - x1);
      else if (m === t) sy = y0 - back(t, y0 - OUT);
      else sy = y1 + back(b, H - 1 - OUT - y1);
    }
    if (sx < OUT) sx = 2 * OUT - sx; else if (sx > W - 1 - OUT) sx = 2 * (W - 1 - OUT) - sx;
    if (sy < OUT) sy = 2 * OUT - sy; else if (sy > H - 1 - OUT) sy = 2 * (H - 1 - OUT) - sy;
    dst[y * W + x] = src[sy * W + sx] | 0xff000000;
  }
  g.putImageData(img, 0, 0);
  const t = canvasTexture(cv);
  t.anisotropy = 8;
  return t;
}

/* The green emergency-exit sign (ISO 7010 E002 style): a running figure, the
   doorway it runs for, and an arrow. `dir` is -1 for an arrow pointing left,
   1 for right, 0 for straight on (up). Drawn white on safety green. */
export function exitSignTexture(dir) {
  const W = 512, H = 256;
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const g = cv.getContext("2d");
  g.fillStyle = "#0a8a3e";
  g.fillRect(0, 0, W, H);
  g.strokeStyle = "rgba(255,255,255,0.9)";
  g.lineWidth = 8;
  g.strokeRect(10, 10, W - 20, H - 20);
  g.fillStyle = "#ffffff";
  g.strokeStyle = "#ffffff";
  g.lineCap = "round";
  g.lineJoin = "round";
  // the arrow, in its own square
  const ax = dir > 0 ? W - 128 : 128, ay = H / 2;
  g.save();
  g.translate(ax, ay);
  if (dir > 0) g.rotate(Math.PI);
  else if (dir === 0) g.rotate(Math.PI / 2);
  g.beginPath();
  g.moveTo(-70, 0); g.lineTo(-10, -55); g.lineTo(-10, -22); g.lineTo(70, -22);
  g.lineTo(70, 22); g.lineTo(-10, 22); g.lineTo(-10, 55); g.closePath();
  g.fill();
  g.restore();
  // the doorway: an open white frame on the arrow's far side
  const dx = dir > 0 ? 70 : W - 190;
  g.lineWidth = 12;
  g.strokeRect(dx + 60, 46, 76, 164);
  // the running figure, heading for the door
  g.save();
  g.translate(dx + 40, 0);
  if (dir > 0) { g.translate(120, 0); g.scale(-1, 1); }
  g.lineWidth = 20;
  g.beginPath(); g.arc(78, 62, 17, 0, Math.PI * 2); g.fill();
  g.beginPath();
  g.moveTo(66, 92); g.lineTo(52, 150);             // torso
  g.moveTo(66, 98); g.lineTo(92, 116); g.lineTo(110, 102);   // fore arm
  g.moveTo(64, 100); g.lineTo(40, 112); g.lineTo(26, 132);   // back arm
  g.moveTo(52, 150); g.lineTo(80, 176); g.lineTo(76, 214);   // front leg
  g.moveTo(52, 150); g.lineTo(30, 182); g.lineTo(8, 188);    // back leg
  g.stroke();
  g.restore();
  return canvasTexture(cv);
}

/* The wall placard: artist, title and date, medium and size, set the way the
   old CSS label set them — drawn at K px per centimetre, enough to stay crisp
   to a visitor's nose. */
export function placardTexture(lb, wcm, hcm, K) {
  const W = Math.round(wcm * K), H = Math.round(hcm * K);
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const g = cv.getContext("2d");
  g.fillStyle = "#f7f4ee";
  g.fillRect(0, 0, W, H);
  const pad = 1.6 * K;
  const maxW = W - 2 * pad;
  const fit = (txt, font) => {
    g.font = font;
    if (g.measureText(txt).width <= maxW) return txt;
    let s = txt;
    while (s.length > 1 && g.measureText(s + "…").width > maxW) s = s.slice(0, -1);
    return s + "…";
  };
  g.textBaseline = "alphabetic";
  let y = pad + 1.6 * K;
  g.fillStyle = "#2c261e";
  const fa = "700 " + (1.55 * K) + "px Helvetica, Arial, sans-serif";
  g.fillText(fit(lb.artist || "Unknown artist", fa), pad, y);
  y += 2.0 * K;
  g.fillStyle = "#3a332a";
  const fd = "400 " + (1.5 * K) + "px Georgia, 'Times New Roman', serif";
  const ft = "italic " + fd;
  // words over as many lines as they need, two at most: the second is cut short
  const wrap = (txt, font) => {
    g.font = font;
    const lines = [];
    let cur = "";
    for (const w of String(txt).split(/\s+/)) {
      const tryS = cur ? cur + " " + w : w;
      if (g.measureText(tryS).width > maxW && cur) { lines.push(cur); cur = w; }
      else cur = tryS;
    }
    if (cur) lines.push(cur);
    const shown = lines.slice(0, 2);
    if (lines.length > 2) shown[1] = lines.slice(1).join(" ");
    return shown.map((ln) => fit(ln, font));
  };
  // the date follows on the title's last line, or starts one of its own where
  // it doesn't fit there
  let wv = 0;
  wrap(lb.title || "Untitled", ft).forEach((ln, k) => {
    if (k) y += 1.85 * K;
    g.fillText(ln, pad, y);
    wv = g.measureText(ln).width;
  });
  if (lb.date) {
    const dt = ", " + lb.date;
    g.font = fd;
    if (wv + g.measureText(dt).width <= maxW) g.fillText(dt, pad + wv, y);
    else wrap(lb.date, fd).forEach((ln) => { y += 1.85 * K; g.fillText(ln, pad, y); });
  }
  y += 1.85 * K;
  if (lb.line3) {
    g.fillStyle = "#6d6353";
    const fm = "400 " + (1.2 * K) + "px Helvetica, Arial, sans-serif";
    g.fillText(fit(lb.line3, fm), pad, Math.min(H - pad * 0.8, y + 0.4 * K));
  }
  return canvasTexture(cv);
}

/* The marker on the floor before each doorway: a pale ring with a chevron
   pointing through, on transparent ground. */
export function markerTexture() {
  const S = 256;
  const cv = document.createElement("canvas");
  cv.width = S; cv.height = S;
  const g = cv.getContext("2d");
  const c = S / 2;
  const grad = g.createRadialGradient(c, c, 0, c, c, c);
  grad.addColorStop(0, "rgba(255,252,246,0.22)");
  grad.addColorStop(0.62, "rgba(255,252,246,0.22)");
  grad.addColorStop(0.66, "rgba(255,252,246,0.75)");
  grad.addColorStop(0.78, "rgba(255,252,246,0.75)");
  grad.addColorStop(0.82, "rgba(255,252,246,0.18)");
  grad.addColorStop(1, "rgba(255,252,246,0)");
  g.fillStyle = grad;
  g.beginPath(); g.arc(c, c, c, 0, Math.PI * 2); g.fill();
  g.strokeStyle = "rgba(255,253,248,0.95)";
  g.lineWidth = 16;
  g.lineCap = "round";
  g.lineJoin = "round";
  g.beginPath();
  g.moveTo(c - 44, c + 22); g.lineTo(c, c - 26); g.lineTo(c + 44, c + 22);
  g.stroke();
  return canvasTexture(cv);
}

/* A tiny neutral studio environment, so metal and gloss have something to
   reflect before a room's own probe has been captured. */
export function neutralEnvironment(renderer) {
  const scene = new THREE.Scene();
  const box = new THREE.Mesh(new THREE.BoxGeometry(10, 6, 10),
    new THREE.MeshBasicMaterial({ color: 0x8a8378, side: THREE.BackSide }));
  box.position.y = 2;
  scene.add(box);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(10, 10),
    new THREE.MeshBasicMaterial({ color: 0x6b4a2c }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.99;
  scene.add(floor);
  const panel = (x, y, z, w, h, ry, rx, k) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(k, k, k * 0.96) }));
    m.position.set(x, y, z);
    m.rotation.set(rx || 0, ry || 0, 0);
    scene.add(m);
  };
  panel(0, 4.9, 0, 6, 6, 0, Math.PI / 2, 3.0);
  panel(-4.9, 2.5, 0, 6, 2, Math.PI / 2, 0, 1.4);
  panel(4.9, 2.5, 0, 6, 2, -Math.PI / 2, 0, 1.4);
  const pm = new THREE.PMREMGenerator(renderer);
  const rt = pm.fromScene(scene, 0.04);
  pm.dispose();
  scene.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  return rt.texture;
}
