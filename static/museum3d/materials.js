/* Materials. Everything is three.js's MeshStandardMaterial — physically
   based, so plaster, oak, limestone, gilt and varnish each answer the light
   the way the real stuff does — with a patch applied to all of them:

   - A surface that carries a baked light map takes ALL of its diffuse light
     from that map. three.js would otherwise add the environment's diffuse
     glow on top and light the room twice; the environment is kept for
     reflections only. The map is read through a smooth cubic, so its texels
     never show, and its LEAN — which way most of the light comes from — is
     laid across the surface's own grain, so a plaster wall is lit bump by
     bump rather than painted flat.
   - Reflections are box-projected: the room's probe is a cube captured from
     its middle, and a reflected ray is first run out to the room's walls and
     then looked up from the probe, so a reflection sits where it belongs
     rather than smeared toward the middle.
   - The last step to the screen — tone and display curve — happens here
     behind a switch, not in three.js's own settings. The floor's mirror and
     the probes need the room's plain light, the page wants a picture, and
     one set of programs then draws them all.

   Each room keeps its own probe (its box, its capture point and its cube),
   and every material in it points at the same uniforms, so swapping a probe
   in is one assignment per material and never a recompile.

   The floor is its own story, told further down. */

import * as THREE from "../vendor/three/three.module.min.js";
import { BOARD, PLANK, PLANKS, RELIEF } from "./textures.js";

const DOWNS = 12;            // the most downlights a floor glints with
// the floor's oak against the oak of the texture: older, browner
const FLOOR_TONE = [1.0, 0.895, 0.86];

/* Shared by every material: 1 while drawing to the page, 0 while drawing
   light for the mirror or a probe. */
export const SCREEN = { value: 1 };

const VERT_DECL = "#include <common>\nvarying vec3 vBoxWorld;";
const VERT_BODY = "#include <worldpos_vertex>\nvBoxWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;";
/* The baked light is read at the middle of what a pixel really sees of a
   surface, not at the pixel's own middle: for a moulding across the room that
   lies well past its edge, on some other piece's light. */
const within = (chunk, name) => {
  const s = THREE.ShaderChunk[chunk], out = s.replaceAll("varying " + name, "centroid varying " + name);
  return ["#include <" + chunk + ">", out];
};

/* Khronos's neutral tone curve: only the brightest light rolls off to white,
   and MU_TOE is taken off every channel, for the pale veil a surface's sheen
   lays over its colour. That gives wood, stone and gilding their depth. Where
   the colour itself is what matters — a painting, a wall in the owner's own
   paint — no more comes off than the sheen put on (TRUE, below), or dark
   colours would go vivid and then black. */
const OUT_DECL = /* glsl */ `#include <common>
#ifndef MU_TOE
#define MU_TOE 0.04
#endif
uniform float uScreen;
vec3 muTone(vec3 c) {
  float x = min(c.r, min(c.g, c.b));
  c -= x < 2.0 * MU_TOE ? x - x * x / (4.0 * MU_TOE) : MU_TOE;
  float peak = max(c.r, max(c.g, c.b));
  if (peak < 0.76) return c;
  const float d = 0.24;
  float np = 1.0 - d * d / (peak + d - 0.76);
  c *= np / peak;
  return mix(c, vec3(np), 1.0 - 1.0 / (0.15 * (peak - np) + 1.0));
}
vec3 muScreen(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  c = mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308))));
  // a grain far finer than the eye sees, so a wall's slow shading never bands
  vec2 q = gl_FragCoord.xy;
  float n = fract(52.9829189 * fract(dot(q, vec2(0.06711056, 0.00583715))));
  float m = fract(52.9829189 * fract(dot(q + 47.0, vec2(0.00583715, 0.06711056))));
  return c + (n + m - 1.0) / 255.0;
}
`;
// off the page, the light itself, and with it how near the thing is (100 / cm)
const OUT_LIGHT = " else gl_FragColor.a = 100.0 * gl_FragCoord.w;";
const OUT_BODY = "if (uScreen > 0.5) gl_FragColor.rgb = muScreen(muTone(gl_FragColor.rgb));" + OUT_LIGHT;
const OUT_PLAIN = "if (uScreen > 0.5) gl_FragColor.rgb = muScreen(gl_FragColor.rgb);" + OUT_LIGHT;

/* A material that is only a colour or a picture: it needs just the last
   step. `flat` leaves the tone curve off (marks drawn on the page). */
export function finish(material, flat) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uScreen = SCREEN;
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", OUT_DECL)
      .replace("#include <colorspace_fragment>", flat ? OUT_PLAIN : OUT_BODY);
  };
  material.customProgramCacheKey = () => "mu-out" + (flat ? "-flat" : "");
  return material;
}

const BOX = /* glsl */ `
varying vec3 vBoxWorld;
uniform vec3 uBoxMin;
uniform vec3 uBoxMax;
uniform vec3 uProbePos;
// how far a ray runs before it meets the room's walls
float boxRun(vec3 d) {
  vec3 safe = mix(vec3(1e-5), d, step(1e-5, abs(d)));
  vec3 tf = max((uBoxMax - vBoxWorld) / safe, (uBoxMin - vBoxWorld) / safe);
  return max(0.0, min(min(tf.x, tf.y), tf.z));
}
vec3 boxProject(vec3 dir) {
  vec3 d = normalize(dir);
  return (vBoxWorld + d * boxRun(d)) - uProbePos;
}
`;

/* The light map through a cubic B-spline: four taps between texels stand in
   for sixteen on them. */
const LIGHT = /* glsl */ `
#ifdef USE_LIGHTMAP
uniform sampler2D uLean;
void muLight(vec2 uv, out vec3 e, out vec2 lean) {
  #ifdef MU_SMOOTH
    vec2 size = vec2(textureSize(lightMap, 0)), st = uv * size - 0.5, i = floor(st), f = st - i;
    vec2 f2 = f * f, f3 = f2 * f;
    vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0, w3 = f3 / 6.0;
    vec2 g1 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0 + w3, g0 = 1.0 - g1;
    vec2 a = (i - 0.5 + w1 / g0) / size, b = (i + 1.5 + w3 / g1) / size;
    e = g0.y * (g0.x * texture2D(lightMap, a).rgb + g1.x * texture2D(lightMap, vec2(b.x, a.y)).rgb)
      + g1.y * (g0.x * texture2D(lightMap, vec2(a.x, b.y)).rgb + g1.x * texture2D(lightMap, b).rgb);
  #else
    e = texture2D(lightMap, uv).rgb;
  #endif
  lean = (texture2D(uLean, uv).rg * 255.0 - 128.0) * (3.0 / 127.0);
}
#endif
`;

const IBL_IRR = "iblIrradiance += getIBLIrradiance( geometryNormal );";
const REFLECT = "reflectVec = transformDirectionByInverseViewMatrix( reflectVec, viewMatrix );";
const REFLECT_PATCHED = REFLECT + "\nreflectVec = boxProject( reflectVec );";
const LM_READ = `vec4 lightMapTexel = texture2D( lightMap, vLightMapUv );
		vec3 lightMapIrradiance = lightMapTexel.rgb * lightMapIntensity;`;
const LM_PATCHED = `vec3 lightMapIrradiance; vec2 muLean;
		muLight( vLightMapUv, lightMapIrradiance, muLean );
		#ifdef MU_GRAIN
			// how squarely this bit of the surface's grain faces the light
			vec3 muN = normalize( mapN );
			lightMapIrradiance *= max( 0.0, muN.z + dot( muLean.MU_GRAIN, muN.xy ) );
		#endif`;

/* `o.lean`: the light map's lean, its companion texture. `o.grain`: how the
   grain's own two axes run to the light map's — "xy" the same way, "yx"
   crossed. `o.floor`: see below. */
function patch(material, probe, o) {
  const opt = o || {};
  if (opt.grain) material.defines = Object.assign({}, material.defines, { MU_GRAIN: opt.grain });
  if (opt.floor) material.defines = Object.assign({}, material.defines, { MU_DOWNS: DOWNS, MU_TAPS: opt.floor.taps });
  if (opt.smooth) material.defines = Object.assign({}, material.defines, { MU_SMOOTH: "" });
  if (opt.toe) material.defines = Object.assign({}, material.defines, { MU_TOE: opt.toe });
  material.onBeforeCompile = (shader) => {
    const u = shader.uniforms, C = THREE.ShaderChunk;
    u.uScreen = SCREEN;
    u.uBoxMin = probe.uMin;
    u.uBoxMax = probe.uMax;
    u.uProbePos = probe.uPos;
    if (opt.lean) u.uLean = { value: opt.lean };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", VERT_DECL)
      .replace(...within("uv_pars_vertex", "vec2 vLightMapUv"))
      .replace(...within("color_pars_vertex", "vec4 vColor"))
      .replace("#include <worldpos_vertex>", VERT_BODY);
    let maps = C.lights_fragment_maps
      .replace(IBL_IRR, "#ifndef USE_LIGHTMAP\n" + IBL_IRR + "\n#endif")
      .replace(LM_READ, LM_PATCHED);
    let f = shader.fragmentShader
      .replace("#include <common>", OUT_DECL + BOX)
      .replace(...within("uv_pars_fragment", "vec2 vLightMapUv"))
      .replace(...within("color_pars_fragment", "vec4 vColor"))
      .replace("#include <lightmap_pars_fragment>", C.lightmap_pars_fragment + LIGHT)
      .replace("#include <envmap_physical_pars_fragment>", C.envmap_physical_pars_fragment.replace(REFLECT, REFLECT_PATCHED))
      .replace("#include <colorspace_fragment>", OUT_BODY);
    if (opt.floor) {
      Object.assign(u, opt.floor.uniforms, { uDown: probe.uDown, uDownI: probe.uDownI });
      f = f.replace("void main() {", FLOOR_DECL + FLOOR_SHINE + "void main() {")
        .replace("#include <map_fragment>", FLOOR_BOARD)
        .replace("#include <roughnessmap_fragment>", "float roughnessFactor = clamp( muBoard.rough, 0.2, 1.0 );")
        .replace("#include <normal_fragment_maps>", FLOOR_NORMAL);
      maps = maps.replace("radiance += iblRadiance;", FLOOR_REFLECT);
    }
    shader.fragmentShader = f.replace("#include <lights_fragment_maps>", maps);
  };
  material.customProgramCacheKey = () => "mu2" + (opt.floor ? "-floor" : "");
  return material;
}

/* ------------------------------------------------------------------- floor

   Oak boards, laid by the shader. They are BOARD cm wide and run the length
   of the building, in lengths from a short arm's to a tall man's, no joint
   lined up with its neighbour's. Every board is its own stretch of one of the
   sixteen in the plank texture, turned either way, and its own shade: most
   are much alike, a few a good deal paler or darker, the dark ones redder,
   as oak goes. It is that, not a drawn line, that tells one board from the
   next: they are laid tight, and the seams, at their true width of half a
   millimetre or so averaged over the pixel, are only just there. Each lies a
   hair out of level with the next, so what shines in the floor breaks from
   board to board. */
const LENGTH = 96, UNEVEN = 66;           // the boards' usual length, and how much the joints wander
const FLOOR_DECL = /* glsl */ `
uniform sampler2D uPlank;
uniform sampler2D uPlankSlope;
uniform vec3 uDown[MU_DOWNS];
uniform vec4 uDownI[MU_DOWNS];
struct Board { vec3 c; float rough; vec2 slope; float seam; };
float muHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
// which board of a column lies at y, and where it starts and ends
vec3 muRow(float col, float y) {
  const float L = ${LENGTH}.0, U = ${UNEVEN}.0;
  float at = y + fract(col * 0.61803) * L, k = floor(at / L);
  float a = k * L + U * (muHash(vec2(col, k)) - 0.5), b = (k + 1.0) * L + U * (muHash(vec2(col, k + 1.0)) - 0.5);
  if (at < a) { b = a; k -= 1.0; a = k * L + U * (muHash(vec2(col, k)) - 0.5); }
  else if (at >= b) { a = b; k += 1.0; b = (k + 1.0) * L + U * (muHash(vec2(col, k + 1.0)) - 0.5); }
  return vec3(k, at - a, b - a);
}
// a board's own shade
const vec3 MU_OAK = vec3(${FLOOR_TONE.join(", ")});
vec3 muShade(vec2 id) {
  float a = muHash(id + 5.1), b = muHash(id + 47.7), c = muHash(id + 91.3), d = muHash(id + 17.9);
  float t = (a + b + d - 1.5) * 0.45;
  if (t > 0.0) t *= 0.80;                 // the dark ones stray further than the pale
  return MU_OAK * exp(vec3(0.74, 1.0, 1.30) * t + vec3(0.09, 0.0, -0.10) * (c - 0.5) + 0.010);
}
// how much of a pixel w wide a line of half-width h covers, d from its middle
float muLine(float d, float h, float w) { return clamp((min(d + 0.5 * w, h) - max(d - 0.5 * w, -h)) / w, 0.0, 1.0); }

Board muFloor(vec2 p) {
  vec2 px = dFdx(p), py = dFdy(p), w = sqrt(px * px + py * py) + 1e-4;
  float col = floor(p.x / ${BOARD}.0), x = p.x - col * ${BOARD}.0;
  vec3 row = muRow(col, p.y);
  vec2 id = vec2(col, row.x);
  float h = muHash(id + 0.5), h2 = muHash(id + 13.7), h3 = muHash(id + 29.1), h4 = muHash(id + 63.9);
  // its stretch of its plank
  float n = floor(h * ${PLANKS}.0), fx = x / ${BOARD}.0, from = h2 * max(0.0, ${PLANK}.0 - row.z), y = row.y;
  vec2 s = vec2(h3 < 0.5 ? 1.0 : -1.0, h4 < 0.5 ? 1.0 : -1.0);
  if (s.x < 0.0) fx = 1.0 - fx;
  if (s.y < 0.0) y = row.z - y;
  vec2 k = s / vec2(${BOARD * PLANKS}.0, ${PLANK}.0);
  vec2 uv = vec2((n + 0.004 + 0.992 * fx) / ${PLANKS}.0, (from + y) / ${PLANK}.0);
  vec4 t = textureGrad(uPlank, uv, px * k, py * k);
  vec2 g = textureGrad(uPlankSlope, uv, px * k, py * k).xy * 2.0 - 1.0;
  // its shade, shared with the board alongside, or the next one on, where a
  // pixel straddles both
  float e = min(x, ${BOARD}.0 - x), away = x < ${BOARD / 2}.0 ? -1.0 : 1.0;
  float ends = min(row.y, row.z - row.y);
  float part = clamp(0.5 - e / w.x, 0.0, 0.5), part2 = clamp(0.5 - ends / w.y, 0.0, 0.5);
  vec3 shade = muShade(id);
  if (part2 > 0.0) shade = mix(shade, muShade(vec2(col, row.x + (row.y < 0.5 * row.z ? -1.0 : 1.0))), part2);
  if (part > 0.0) shade = mix(shade, muShade(vec2(col + away, muRow(col + away, p.y).x)), part);
  shade = mix(MU_OAK, shade, min(1.0, ${BOARD}.0 / w.x) * min(1.0, ${LENGTH}.0 / w.y));
  Board b;
  // seams: open a little more here than there; the boards' ends sit tighter
  float edge = col + (away > 0.0 ? 1.0 : 0.0);
  float gap = 0.016 + 0.040 * muHash(vec2(edge, floor(p.y / 47.0))) * muHash(vec2(edge, 7.0));
  float seam = muLine(e, gap, w.x), butt = muLine(ends, 0.020, w.y);
  b.seam = 1.0 - (1.0 - seam) * (1.0 - butt);
  // the edges a little eased, a little dust along them
  float worn = 1.0 - (1.0 - 0.12 * muLine(e, 0.12, w.x)) * (1.0 - 0.10 * muLine(ends, 0.12, w.y));
  b.c = t.rgb * shade * (1.0 - worn) * (1.0 - 0.72 * b.seam);
  b.rough = t.a * (0.66 + 0.24 * h2) + 0.25 * worn;
  float near = 1.0 - smoothstep(2.0, 9.0, w.x);
  b.slope = g * s * ${RELIEF};
  b.slope += near * (vec2(h3 - 0.5, h4 - 0.5) * vec2(0.012, 0.004) + vec2((x / ${BOARD}.0 - 0.5) * 0.010, 0.0));
  return b;
}
`;
const FLOOR_BOARD = /* glsl */ `
	Board muBoard = muFloor( vBoxWorld.xz );
	diffuseColor.rgb *= muBoard.c;
`;
const FLOOR_NORMAL = /* glsl */ `
	vec3 mapN = vec3( muBoard.slope, 1.0 );
	normal = normalize( ( viewMatrix * vec4( normalize( vec3( muBoard.slope.x, 1.0, muBoard.slope.y ) ), 0.0 ) ).xyz );
`;

/* What shines in the floor. A satin finish is a mirror whose surface tips
   this way and that by a few degrees: it shows the room upside down, each
   thing drawn out toward you, sharp where it stands on the boards and
   softer the higher it goes. The room is drawn once more from under the
   floor (walk.js), each thing with how near it is, and read here along the
   finish's own spread of slopes, each reading as blurred as the light has
   had room to spread. Where that picture runs out, at the edges of the
   screen, the room's probe carries on.
   The downlights are too small and too bright to be read so, and their
   glints are worked out one by one. */
const FLOOR_SHINE = /* glsl */ `
uniform sampler2D uMirror;
uniform mat4 uMirrorAt;
uniform vec4 uMirrorSize;      // its width and height, a pixel's angle, on or off
vec3 muShine(vec3 V, vec2 slope, float alpha, vec3 rest) {
  if (uMirrorSize.w <= 0.0 || abs(vBoxWorld.y) > 0.5) return rest;
  vec2 dir = normalize(V.xz + vec2(1e-5, 0.0));
  float nv = max(V.y, 0.02);
  // what this spot would show if it were glass, and how much of the way
  // from there to the eye lies beyond the floor
  vec4 p0 = uMirrorAt * vec4(vBoxWorld, 1.0);
  float open = clamp(1.0 - 0.01 * p0.w * textureLod(uMirror, p0.xy / p0.w, 3.0).a, 0.002, 0.99);
  float t = length(cameraPosition - vBoxWorld) * open / (1.0 - open);
  vec3 sum = vec3(0.0); float all = 0.0;
  for (int k = 0; k < MU_TAPS; k++) {
    // equal shares of the finish's slopes along the line of sight
    float q = (2.0 * float(k) + 1.0) / float(MU_TAPS) - 1.0, x = alpha * q / sqrt(1.0 - q * q);
    vec3 n = normalize(vec3(slope.x - dir.x * x, 1.0, slope.y - dir.y * x));
    float vn = dot(V, n);
    vec3 r = 2.0 * vn * n - V;
    if (vn <= 0.0 || r.y <= 0.004) continue;
    vec4 c = uMirrorAt * vec4(vBoxWorld + r * t, 1.0);
    if (c.w <= 0.0) continue;
    vec2 uv = c.xy / c.w;
    // how far apart these readings fall, and how wide the finish spreads
    // sideways, as seen from the eye: whichever is wider sets the blur
    float gap = alpha * (2.0 / float(MU_TAPS)) / pow(1.0 - q * q, 1.5);
    float wide = 2.0 * open * max(gap * 1.1, alpha * nv * 1.3);
    float lod = log2(max(1.0, wide / uMirrorSize.z));
    vec2 in2 = min(uv, 1.0 - uv) * 12.0;
    float w = clamp(min(in2.x, in2.y) + 0.5, 0.0, 1.0);
    // light that must come up through the floor to get here doesn't
    float g = smoothstep(0.0, 0.08, r.y);
    sum += (w > 0.0 ? textureLod(uMirror, uv, lod).rgb * w : vec3(0.0)) * g + rest * (1.0 - w * g);
    all += 1.0;
  }
  return all > 0.0 ? sum / all : rest;
}
vec3 muGlints(vec3 V, vec3 n, float alpha) {
  vec3 sum = vec3(0.0);
  // a room knows only its own lamps: they fade toward its walls, so the
  // floor crosses a doorway without a line
  vec2 in2 = min(vBoxWorld.xz - uBoxMin.xz, uBoxMax.xz - vBoxWorld.xz);
  float fade = smoothstep(0.0, 170.0, min(in2.x, in2.y));
  if (fade <= 0.0) return sum;
  float a2 = alpha * alpha, nv = max(dot(n, V), 0.02);
  for (int k = 0; k < MU_DOWNS; k++) {
    vec4 I = uDownI[k];
    if (I.w <= 0.0) break;
    vec3 l = uDown[k] - vBoxWorld;
    float d2 = dot(l, l); l *= inversesqrt(d2);
    float nl = dot(n, l); if (nl <= 0.0) continue;
    vec3 h = normalize(l + V);
    float nh = dot(n, h), vh = dot(V, h), q = nh * nh * (a2 - 1.0) + 1.0;
    float D = a2 / (3.14159265 * q * q);
    float G = 0.5 / (nl * sqrt(nv * nv * (1.0 - a2) + a2) + nv * sqrt(nl * nl * (1.0 - a2) + a2));
    float F = 0.04 + 0.96 * pow(1.0 - vh, 5.0);
    sum += I.rgb * (pow(max(l.y, 0.0), I.w) / d2 * nl * D * G * F);
  }
  return sum * fade;
}
`;
const FLOOR_REFLECT = /* glsl */ `
	vec3 muV = normalize( cameraPosition - vBoxWorld );
	float muA = max( 0.02, material.roughness * material.roughness );
	float muOpen = 1.0 - 0.9 * muBoard.seam;
	radiance += muShine( muV, muBoard.slope, muA, iblRadiance ) * muOpen;
	reflectedLight.directSpecular += muGlints( muV, normalize( vec3( muBoard.slope.x, 1.0, muBoard.slope.y ) ), muA ) * muOpen;
`;

/* The floor's uniforms that every room shares: the planks, and the mirror
   walk.js keeps up to date. */
export function floorKit(tex, touch) {
  return {
    taps: touch ? 5 : 9,
    uniforms: {
      uPlank: { value: tex.plankMap.texture },
      uPlankSlope: { value: tex.plankSlope.texture },
      uMirror: { value: null },
      uMirrorAt: { value: new THREE.Matrix4() },
      uMirrorSize: { value: new THREE.Vector4(1, 1, 1, 0) },
    },
  };
}

/* The soft dark round a small thing fixed to a wall — a placard, a sign — or
   round the foot of what stands on the floor: a box blurred, worked out
   exactly. uv is the place on the wall from the box's middle and color its
   half width and height, all three in blurs, and how dark it gets. The thing
   itself hides the box, so only the fringe of it shows; from afar, where a
   pixel is wider than that, the pixel takes its share of it. */
function shadeMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, vertexColors: true,
    // no slope in the offset: on a floor seen from afar that would lift the
    // dark by a pixel's depth, half a metre, and out through what hides it
    polygonOffset: true, polygonOffsetFactor: 0, polygonOffsetUnits: -4,
    vertexShader: "varying vec2 vAt; varying vec3 vBox;\n" +
      "void main() { vAt = uv; vBox = color; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: /* glsl */ `
      varying vec2 vAt; varying vec3 vBox;
      vec2 erf(vec2 x) { vec2 a = abs(x), t = 1.0 + (0.278393 + (0.230389 + 0.078108 * a * a) * a) * a; t *= t; return sign(x) * (1.0 - 1.0 / (t * t)); }
      void main() {
        vec2 dx = dFdx(vAt), dy = dFdy(vAt), px = sqrt(dx * dx + dy * dy), s = sqrt(1.0 + 0.25 * px * px);    // a pixel, in blurs
        vec2 e = 0.5 * (erf((vBox.xy + vAt) / s) + erf((vBox.xy - vAt) / s));
        e *= mix(vec2(1.0), min(vec2(1.0), 1.1 / max(px, 1e-4)), step(vBox.xy - abs(vAt), px));
        gl_FragColor = vec4(0.0, 0.0, 0.0, vBox.z * e.x * e.y);
      }`,
  });
}

/* A room's reflection probe: the box reflections are projected onto, where
   the cube was captured, and the cube itself (the neutral studio until the
   room's own capture lands) — and its downlights, for the floor. */
export function makeProbe(env) {
  const list = (f) => Array.from({ length: DOWNS }, f);
  return {
    uMin: { value: new THREE.Vector3(-1e5, -1e5, -1e5) },
    uMax: { value: new THREE.Vector3(1e5, 1e5, 1e5) },
    uPos: { value: new THREE.Vector3() },
    uDown: { value: list(() => new THREE.Vector3()) },
    uDownI: { value: list(() => new THREE.Vector4()) },
    env: env,
    mats: [],
  };
}
export function setDownlights(probe, downs) {
  (downs || []).slice(0, DOWNS).forEach((d, k) => {
    probe.uDown.value[k].set(d.p[0], d.p[1], d.p[2]);
    probe.uDownI.value[k].set(d.I[0], d.I[1], d.I[2], d.m);
  });
}

export function setProbeEnv(probe, env) {
  probe.env = env;
  probe.mats.forEach((m) => { m.envMap = env; });
}

/* sRGB hex (as typed in the arrange screen) → linear albedo triple, held
   below the reflectance of real white paint so a pure #ffffff doesn't glow. */
export function hexToLinear(hex) {
  const c = new THREE.Color(hex);           // ColorManagement converts sRGB → linear
  return [c.r, c.g, c.b].map((v) => Math.min(0.86, v));
}

/* The house plaster: a warm white, reflectance about 0.75 — what the
   reference galleries' walls read as under their light. The wood and stone
   figures are the averages of their textures, for the light they bounce. */
export const PLASTER_RGB = [0.76, 0.75, 0.72];
export const CEILING_RGB = [0.84, 0.832, 0.805];
export const OAK_RGB = [0.345, 0.21, 0.10];
export const STONE_RGB = [0.58, 0.54, 0.46];
export const FLOOR_RGB = [0.335, 0.200, 0.098].map((v, k) => v * FLOOR_TONE[k]);
/* What polished wood sends back into the room is more than its own colour:
   about a tenth of the light turns back at the finish, still white. */
export const finished = (rgb) => rgb.map((v) => v + 0.09);
export const SOFFIT_RGB = [0.075, 0.058, 0.046];

/* What the sheen of a painting's varnish, and of a painted wall, puts over
   its colour: all the tone curve then takes off them. */
const TRUE = { canvas: 0.008, wall: 0.016 };

/* The material set for one room. `lm` is the room's baked light — { light,
   lean }, two textures read through uv1 — `probe` its reflection probe,
   `tex` the shared procedural textures, `kit` the floor's shared uniforms,
   `colour` the paint chosen for its walls, or null for the house plaster. */
export function roomMaterials(tex, lm, probe, colour, frames, kit, smooth) {
  const std = (o, how) => {
    const p = Object.assign({ smooth, lean: lm && lm.lean }, how);
    const m = patch(new THREE.MeshStandardMaterial(o), probe, p);
    m.envMap = probe.env;
    probe.mats.push(m);
    return m;
  };
  const col = (rgb) => new THREE.Color(rgb[0], rgb[1], rgb[2]);
  const flat = (o) => finish(new THREE.MeshBasicMaterial(o));
  const baked = lm ? { lightMap: lm.light, lightMapIntensity: 1 } : {};
  const relief = (t, k) => ({ normalMap: t.texture, normalScale: new THREE.Vector2(RELIEF * k, RELIEF * k) });
  const paint = (rgb, toe) => std(Object.assign({ color: col(rgb), roughness: 0.82, metalness: 0, envMapIntensity: 0.6 },
    relief(tex.plasterSlope, 0.8), baked), { grain: "xy", toe });
  const wall = colour || PLASTER_RGB, toe = colour ? TRUE.wall : 0;
  const M = {
    plaster: paint(wall, toe),
    // vaults, ceilings and cornices stay white whatever the walls are painted
    ceiling: paint(CEILING_RGB),
    trim: std(Object.assign({ color: col(CEILING_RGB), roughness: 0.7, metalness: 0, envMapIntensity: 0.6 }, baked)),
    floor: std(Object.assign({ color: 0xffffff, roughness: 0.42, metalness: 0, envMapIntensity: 1 }, baked), { floor: kit, grain: "xy" }),
    stone: std(Object.assign({ color: 0xffffff, map: tex.stoneMap.texture, roughness: 0.56, metalness: 0,
      envMapIntensity: 0.7, vertexColors: true }, relief(tex.stoneSlope, 1), baked), { grain: "xy" }),
    oak: std(Object.assign({ color: 0xffffff, map: tex.oakMap.texture, roughness: 0.44, metalness: 0,
      envMapIntensity: 0.8, vertexColors: true }, baked)),
    soffit: std(Object.assign({
      color: col(SOFFIT_RGB), roughness: 0.88, metalness: 0, envMapIntensity: 0.3,
    }, baked)),
    // Unbaked pieces lit by the probe alone: fixtures and rails.
    oakLit: std({ color: 0xffffff, map: tex.oakMap.texture, roughness: 0.44, metalness: 0 }),
    metalWhite: std({ color: 0xe9e7e2, roughness: 0.38, metalness: 0.15 }),
    steel: std({ color: 0xb9b8b4, roughness: 0.3, metalness: 1 }),
    // the photographed gilt frames on their mouldings: the photograph
    // carries the gilding and carving, the light map the lamp, the probe a
    // little burnish
    frame0: std(Object.assign({ map: frames[0], color: 0xffffff, roughness: 0.42, metalness: 0.3,
                                vertexColors: true, envMapIntensity: 0.9 }, baked)),
    frame1: std(Object.assign({ map: frames[1], color: 0xffffff, roughness: 0.46, metalness: 0.3,
                                vertexColors: true, envMapIntensity: 0.9 }, baked)),
    frame2: std(Object.assign({ map: frames[2], color: 0xffffff, roughness: 0.42, metalness: 0.3,
                                vertexColors: true, envMapIntensity: 0.9 }, baked)),
    red: std({ color: 0xa3120f, roughness: 0.45, metalness: 0 }),
    // Light itself: glowing faces that tone mapping rolls off to white.
    lampFace: flat({ color: new THREE.Color(6, 5.6, 5.0) }),
    daylight: flat({ color: new THREE.Color(2.4, 2.5, 2.6) }),
    led: flat({ color: new THREE.Color(5, 5, 5) }),
    shadowVoid: flat({ color: 0x050403 }),
    shade: shadeMaterial(),
    // a lit room glimpsed through a far doorway of the stair hall
    farRoom: flat({ color: 0xffffff, vertexColors: true }),
    plasterLit: std({ color: col(wall), roughness: 0.93, metalness: 0 }, { toe }),
  };
  return M;
}

/* A painting's canvas: its picture under the room's baked light, a little
   sheen of varnish from the probe. */
export function canvasMaterial(map, lm, probe, smooth) {
  const m = patch(new THREE.MeshStandardMaterial({
    map: map, color: 0xffffff, roughness: 0.55, metalness: 0,
    envMapIntensity: 0.22,
    lightMap: lm.light, lightMapIntensity: 1,
  }), probe, { lean: lm.lean, smooth, toe: TRUE.canvas });
  m.envMap = probe.env;
  probe.mats.push(m);
  return m;
}

/* A placard, printed card under the light of the wall it's fixed to. */
export function placardMaterial(map, lm, probe, smooth) {
  const m = patch(new THREE.MeshStandardMaterial({
    map: map, color: 0xffffff, roughness: 0.8, metalness: 0, envMapIntensity: 0.6,
    lightMap: lm.light, lightMapIntensity: 1,
  }), probe, { lean: lm.lean, smooth, toe: TRUE.canvas });
  m.envMap = probe.env;
  probe.mats.push(m);
  return m;
}
