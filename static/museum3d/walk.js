/* The museum walk's renderer: WebGL through three.js.

   app.js still plans the building — which rooms, how big, which walls carry
   doors, where each painting hangs — and still owns the walking: keys, drag,
   glides, collisions, stairs, the map. This module turns that plan into a
   lit building and draws it from wherever app.js says the visitor stands.

   Rooms are made on demand — the one you're in first, its neighbours next,
   the rest of the storey after — by a Web Worker (bakeworker.js), which
   builds each room's architecture and bakes its light off the main thread;
   here the result only becomes buffers, materials and meshes, and the room
   is photographed from its middle into a reflection probe. Only the rooms
   that can be seen are drawn: the visitor's own, and through its doors the
   next and the next, as far as the doorways line up. Paintings' pictures are
   loaded only for rooms near the visitor or in sight, and let go again
   further off, so a long museum costs a phone no more than a short one.
   Every picture of the walk is drawn twice over: once from under the floor,
   small and plain, for the boards to shine with, and then for the page.

   The API app.js uses:
     createWalk(host, {touch})       → walk
     walk.build(plan)                 rooms, works, markers, the stair
     walk.ready(fn)                   fn(ok) once the room you stand in is lit (or failed)
     walk.setCamera(x, z, yaw, zoom, lift, pitch)   then walk.render()
     walk.setView(floor, roomIndex)   which storey, which room you're in
     walk.prepare(floor, roomIndex)   where a climb is going (null when it's over)
     walk.pick(clientX, clientY)      what a tap landed on
     walk.upgrade(workId, url)        swap a painting up to its full image
     walk.resize(), walk.dispose() */

import * as THREE from "../vendor/three/three.module.min.js";
import { makeTextures, layGrain, exitSignTexture, placardTexture, markerTexture, frameTexture, neutralEnvironment, FRAME_PNG } from "./textures.js";
import { SCREEN, PLASTER_RGB, hexToLinear, finish, floorKit, makeProbe, setProbeEnv, setDownlights, roomMaterials, canvasMaterial, placardMaterial } from "./materials.js";
import { geometryFrom } from "./geo.js";

const EYE = 158;
const FOV = 58;              // vertical field of view at zoom 1, degrees
const LBL_W = 22, LBL_H = 14, LBL_T = 0.5;     // a placard, cm
const FLOORS = 1;            // the layer the mirror under the floor doesn't draw

export function createWalk(host, opts) {
  const touch = !!(opts && opts.touch);
  const renderer = new THREE.WebGLRenderer({
    antialias: true, powerPreference: "high-performance", alpha: false,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, touch ? 1.5 : 2));
  // the materials finish the picture themselves (materials.js)
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.domElement.className = "mu-gl";
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  // behind everything, the tone of a wall: a doorway with nothing to show yet
  // is a pale one, never a black hole
  scene.background = new THREE.Color().setRGB(0.7, 0.67, 0.62);
  const camera = new THREE.PerspectiveCamera(FOV, 1, 4, 30000);
  camera.rotation.order = "YXZ";
  camera.layers.enable(FLOORS);

  const tex = makeTextures(renderer, touch);
  const kit = floorKit(tex, touch);
  const neutral = neutralEnvironment(renderer);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const loader = new THREE.TextureLoader();
  let disposed = false;
  let rafPending = 0;

  const placeholder = new THREE.DataTexture(new Uint8Array([42, 38, 34, 255]), 1, 1);
  placeholder.colorSpace = THREE.SRGBColorSpace;
  placeholder.needsUpdate = true;
  // the photographed gilt frames, gold until they arrive: the two that any
  // painting may wear at once, one painting's own when its room is hung
  const goldPx = new THREE.DataTexture(new Uint8Array([176, 138, 70, 255]), 1, 1);
  goldPx.colorSpace = THREE.SRGBColorSpace;
  goldPx.needsUpdate = true;
  const frameTex = FRAME_PNG.map(() => goldPx);
  const frameMats = [];
  const loadShared = (url, fn) => loader.load(url, (t) => {
    if (disposed) { t.dispose(); return; }
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    fn(t);
    requestRender();
  });
  const asked = [];
  const wantFrame = (k) => {
    if (asked[k]) return;
    asked[k] = true;
    loadShared("/static/img/frame" + (k + 1) + ".webp", (t) => {
      frameTex[k] = FRAME_PNG[k].rails ? t : frameTexture(t.image, FRAME_PNG[k]);
      if (frameTex[k] !== t) t.dispose();
      frameMats.forEach((m) => { if (m.userData.frame === k) m.map = frameTex[k]; });
    });
  };
  wantFrame(0);
  wantFrame(1);
  // the grain of the oak: the walk opens once it has come, or has had its
  // chance, so that a floor never changes under the visitor's feet
  let grain = false;
  const grained = () => { if (!grain && !disposed) { grain = true; applyView(); } };
  loader.load("/static/img/oak.webp", (t) => {
    if (!disposed) {
      t.colorSpace = THREE.SRGBColorSpace;
      t.generateMipmaps = false;
      t.minFilter = THREE.LinearFilter;
      layGrain(renderer, tex, t);
      grained();
      requestRender();
    }
    t.dispose();
  }, undefined, grained);
  setTimeout(grained, 4000);
  const frontDoorMat = finish(new THREE.MeshBasicMaterial({ color: 0xb4b0aa }));
  loadShared("/static/img/entry-door.jpg", (t) => { frontDoorMat.map = t; frontDoorMat.needsUpdate = true; });
  const pickMat = new THREE.MeshBasicMaterial({ visible: false });
  const stubMat = finish(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide }));
  const exitMat = finish(new THREE.MeshBasicMaterial({ map: exitSignTexture(0), color: new THREE.Color(1.6, 1.6, 1.6) }));
  const markerMat = finish(new THREE.MeshBasicMaterial({ map: markerTexture(), transparent: true, depthWrite: false,
                                                         opacity: 0.85 }), true);

  let plan = null;
  const rooms = [];
  const markers = [];
  let view = { floor: 0, ri: 0 };
  let pre = null;
  const RANGE = touch ? 2 : 4;           // rooms this many doors off are kept ready: pictures loaded, probes taken
  let unsettled = true;                  // the visitor has moved on: what's kept ready needs another look
  let readyFns = [];

  /* ---------------------------------------------------------- the mirror

     What the floor reflects: the room seen from under the boards, as far
     below them as the eye is above, by a camera that looks up as much as the
     visitor looks down. It sees a little wider than the page does, and
     nothing that lies under the floor. Kept as plain light, with its blurred
     copies, for the floor's shader to read (materials.js). */
  const mirrorCam = new THREE.PerspectiveCamera();
  mirrorCam.rotation.order = "YXZ";
  const mirrorRT = new THREE.WebGLRenderTarget(4, 4, {
    type: THREE.HalfFloatType, generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
  });
  kit.uniforms.uMirror.value = mirrorRT.texture;
  const MIRROR_WIDER = 1.14, MIRROR_SCALE = touch ? 0.36 : 0.5;
  const TO_UV = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);     // -1 … 1 → 0 … 1
  const ground = new THREE.Plane(), clip = new THREE.Vector4(), corner = new THREE.Vector4();
  // past the foot of a wall it sees nothing; that has the skirting's colour,
  // so where floor and wall meet no light seeps in between
  const UNDER = new THREE.Color().setRGB(0.18, 0.09, 0.04);
  function drawMirror() {
    const size = kit.uniforms.uMirrorSize.value, h = camera.position.y;
    // from the stairs down, the eye is at the floor or under it
    if (h < 30) { size.w = 0; return; }
    const cam = mirrorCam, half = Math.tan(camera.fov * Math.PI / 360) * MIRROR_WIDER;
    cam.fov = Math.atan(half) * 360 / Math.PI;
    cam.aspect = camera.aspect;
    cam.near = camera.near;
    cam.far = camera.far;
    cam.updateProjectionMatrix();
    cam.position.set(camera.position.x, -h, camera.position.z);
    cam.rotation.set(-camera.rotation.x, camera.rotation.y, 0);
    cam.updateMatrixWorld(true);
    kit.uniforms.uMirrorAt.value.multiplyMatrices(TO_UV, cam.projectionMatrix).multiply(cam.matrixWorldInverse);
    // its near plane laid along the floor, so a stair's hall below stays out
    ground.normal.set(0, 1, 0);
    ground.constant = 0.2;
    ground.applyMatrix4(cam.matrixWorldInverse);
    clip.set(ground.normal.x, ground.normal.y, ground.normal.z, ground.constant);
    const e = cam.projectionMatrix.elements;
    corner.set((Math.sign(clip.x) + e[8]) / e[0], (Math.sign(clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    clip.multiplyScalar(2 / clip.dot(corner));
    e[2] = clip.x; e[6] = clip.y; e[10] = clip.z + 1; e[14] = clip.w;
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    size.set(mirrorRT.width, mirrorRT.height, 2 * half / mirrorRT.height, 1);
    const behind = scene.background;
    scene.background = UNDER;
    SCREEN.value = 0;
    renderer.setRenderTarget(mirrorRT);
    renderer.render(scene, cam);
    renderer.setRenderTarget(null);
    SCREEN.value = 1;
    scene.background = behind;
  }

  /* -------------------------------------------------------------- render */
  function render() {
    if (disposed) return;
    rafPending = 0;
    look(camera.position);
    if (unsettled) settle();
    drawMirror();
    renderer.render(scene, camera);
  }
  function requestRender() {
    if (!rafPending && !disposed) rafPending = requestAnimationFrame(render);
  }

  function resize() {
    const w = host.clientWidth || 1, h = host.clientHeight || 1;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = w + "px";
    renderer.domElement.style.height = h + "px";
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const k = renderer.getPixelRatio() * MIRROR_SCALE;
    mirrorRT.setSize(Math.max(4, Math.round(w * k)), Math.max(4, Math.round(h * k)));
    requestRender();
  }

  function setCamera(x, z, yaw, zoom, lift, pitch) {
    camera.position.set(x, EYE + (lift || 0), z);
    camera.rotation.set(pitch || 0, -yaw, 0);
    const f = 2 * Math.atan(Math.tan((FOV * Math.PI) / 360) / (zoom || 1)) * 180 / Math.PI;
    if (Math.abs(camera.fov - f) > 1e-4) {
      camera.fov = f;
      camera.updateProjectionMatrix();
    }
  }

  /* ---------------------------------------------------------------- plan */
  function build(p) {
    plan = p;
    rooms.length = 0;
    p.rooms.forEach((r, i) => {
      const rm = { i, desc: r, built: false, pending: false, group: null, probe: null, arts: [],
                   halls: [], resident: false, needProbe: false, probedWith: 0, lamps: [],
                   seen: false, ways: doorways(r), stub: standIn(r) };
      rooms.push(rm);
      scene.add(rm.stub);
      r.arts = [];
    });
    // works go to their rooms
    p.arts.forEach((a) => { p.rooms[a.ri].arts.push(a); });
    // the rooms a stair joins are made early, so a climb never arrives at
    // nothing
    const ends = {};
    p.rooms.forEach((r, i) => r.doors.forEach((d) => {
      if (d.pi != null) (ends[d.pi] = ends[d.pi] || []).push(i);
    }));
    rooms.forEach((rm) => {
      rm.partners = [];
      rm.desc.doors.forEach((d) => {
        if (d.pi != null) (ends[d.pi] || []).forEach((j) => { if (j !== rm.i) rm.partners.push(j); });
      });
    });
    away = hops(view.ri);
    p.targets.forEach((t) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(90, 90), markerMat);
      m.rotation.order = "YXZ";
      m.rotation.set(-Math.PI / 2, Math.atan2(-t.u[0], -t.u[1]), 0);
      m.position.set(t.x, 0.6, t.z);
      m.userData.pick = { kind: "target", to: t.to };
      m.userData.ri = t.ri;
      m.renderOrder = 2;
      m.layers.set(FLOORS);
      m.visible = false;
      scene.add(m);
      markers.push(m);
    });
  }

  /* How many doors lie between a room and every other: the storey is a line of
     rooms, or a ring with the great hall across its middle, so a room's number
     says nothing about how near it is. `stairs` counts a flight as a door. */
  let away = [];
  function hops(from, stairs) {
    const n = rooms.map(() => Infinity), queue = [from];
    if (rooms[from]) n[from] = 0;
    for (let k = 0; k < queue.length && rooms[queue[k]]; k++) {
      const rm = rooms[queue[k]];
      rm.ways.map((d) => d.to).concat(stairs ? rm.partners : []).forEach((j) => {
        if (n[j] < Infinity) return;
        n[j] = n[rm.i] + 1;
        queue.push(j);
      });
    }
    return n;
  }
  const nextTo = (rm) => rooms.filter((r) => r === rm || rm.ways.some((d) => d.to === r.i));

  /* ------------------------------------------------------------ the baker

     A module worker where the browser offers one; otherwise the same code
     runs here, on the page. One room at a time, the most wanted first. */
  let worker = null;
  let busy = null;
  let jobId = 0;
  const jobs = new Map();
  let local = null;
  try {
    worker = new Worker(new URL("./bakeworker.js", import.meta.url), { type: "module" });
    worker.onmessage = (e) => {
      const rm = jobs.get(e.data.id);
      jobs.delete(e.data.id);
      busy = null;
      if (disposed) return;
      if (e.data.error) {
        console.error("museum: room", rm.i, "failed:", e.data.error);
        rm.failed = true;
        rm.pending = false;
        applyView();
      } else assemble(rm, e.data.piece);
      pump();
    };
    worker.onerror = (err) => {
      // no module workers here after all: bake on the page instead
      console.warn("museum: baking on the main thread", err && err.message);
      if (worker) worker.terminate();
      worker = null;
      if (busy) { busy.pending = false; busy = null; }
      jobs.clear();
      pump();
    };
  } catch (err) {
    worker = null;
  }

  function request(rm) {
    rm.pending = true;
    busy = rm;
    const msg = { room: rm.desc, opts: { texel: touch ? 5 : 3, fine: !touch }, stair: plan.stair };
    if (worker) {
      const id = ++jobId;
      jobs.set(id, rm);
      worker.postMessage(Object.assign({ id }, msg));
      return;
    }
    const run = (m) => {
      if (disposed) return;
      busy = null;
      try { assemble(rm, m.computeRoom(msg.room, msg.opts, msg.stair)); }
      catch (err) {
        console.error("museum: room", rm.i, "failed:", err);
        rm.failed = true;
        rm.pending = false;
        applyView();
      }
      pump();
    };
    if (local) setTimeout(() => run(local), 0);
    else import("./compute.js").then((m) => { local = m; run(m); }, (err) => {
      // no baker at all: every room fails in turn, and ready() says so
      console.error("museum: the baker didn't load:", err);
      busy = null;
      if (disposed) return;
      rm.failed = true;
      rm.pending = false;
      applyView();
      pump();
    });
  }

  /* Pick the next piece of work: the most wanted room still unbuilt, or a
     probe to retake now that a neighbour has arrived. */
  function pump() {
    if (disposed || !plan || busy) return;
    const far = hops(view.ri, true);
    const score = (r) => (rooms[view.ri] && rooms[view.ri].partners.includes(r.i) ? 1.5
      : (r.desc.floor === view.floor ? 0 : 1000) + Math.min(far[r.i], 999));
    const next = rooms.filter((r) => !r.built && !r.pending && !r.failed)
      .sort((a, b) => score(a) - score(b) || a.i - b.i)[0];
    if (next) { request(next); return; }
    // no probe retakes while a climb is under way: each would be a hitch
    if (pre) return;
    const stale = rooms.find((r) => r.built && (r.needProbe || r.probedWith < neighboursBuilt(r)) &&
      away[r.i] <= RANGE);
    if (stale) {
      capture(stale);
      requestRender();
      setTimeout(pump, 30);
    }
  }

  /* The baker's light map and its lean, read through uv1. */
  function lightMaps(lm) {
    const texture = (data, format, type) => {
      const t = new THREE.DataTexture(data, lm.W, lm.H, format, type);
      t.magFilter = THREE.LinearFilter;
      t.minFilter = THREE.LinearFilter;
      t.generateMipmaps = false;
      t.channel = 1;
      t.needsUpdate = true;
      return t;
    };
    return { light: texture(lm.light, THREE.RGBFormat, THREE.UnsignedInt5999Type),
             lean: texture(lm.lean, THREE.RGFormat, THREE.UnsignedByteType) };
  }

  /* Meshes for a baked piece: surfaces per material, probe-lit fittings, the
     invisible faces taps land on. */
  function addMeshes(group, piece, M) {
    Object.keys(piece.baked).forEach((k) => {
      if (!M[k]) return;
      const mesh = new THREE.Mesh(geometryFrom(piece.baked[k]), M[k]);
      if (k === "floor") mesh.layers.set(FLOORS);
      group.add(mesh);
    });
    Object.keys(piece.plain).forEach((k) => {
      if (!M[k]) return;
      const mesh = new THREE.Mesh(geometryFrom(piece.plain[k]), M[k]);
      if (k === "shade") mesh.layers.set(FLOORS);
      if (k === "farRoom") group.userData.far = mesh;
      group.add(mesh);
    });
    piece.picks.forEach((pk) => {
      const mesh = new THREE.Mesh(geometryFrom(pk.g), pickMat);
      mesh.userData.pick = pk.pick;
      group.add(mesh);
    });
  }

  function extras(M) {
    M.frontDoor = frontDoorMat;
    M.pick = pickMat;
    frameTex.forEach((_, k) => {
      M["frame" + k].userData.frame = k;
      frameMats.push(M["frame" + k]);
    });
    return M;
  }

  /* A room's baked arrays become a lit room in the scene. */
  function assemble(rm, piece) {
    const lm = lightMaps(piece.lm);
    const probe = makeProbe(neutral);
    setDownlights(probe, piece.downs);
    const b = piece.box;
    probe.uMin.value.set(b.x0, 0, b.z0);
    probe.uMax.value.set(b.x1, b.top, b.z1);
    probe.uPos.value.set((b.x0 + b.x1) / 2, EYE, (b.z0 + b.z1) / 2);
    const M = extras(roomMaterials(tex, lm, probe, piece.colour, frameTex, kit, !touch));
    const group = new THREE.Group();
    group.name = "room" + rm.i;
    addMeshes(group, piece, M);
    // the stair halls and passages behind its side doors, each with its own
    // light map
    rm.halls = piece.halls.map((hp) => {
      const hlm = lightMaps(hp.lm);
      const HM = extras(roomMaterials(tex, hlm, probe, hp.colour, frameTex, kit, !touch));
      const hg = new THREE.Group();
      hg.name = "hall";
      addMeshes(hg, hp, HM);
      group.add(hg);
      return { group: hg, lm: hlm, box: hp.box, at: hp.at, into: hp.into, far: hg.userData.far };
    });
    // exit signs
    piece.signs.forEach((s) => {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(new THREE.BoxGeometry(34, 17, 2.2), M.metalWhite));
      const face = new THREE.Mesh(new THREE.PlaneGeometry(31, 15.5), exitMat);
      face.position.z = 1.15;
      g.add(face);
      g.position.set(s.p[0], s.p[1], s.p[2]);
      g.rotation.y = Math.atan2(s.n[0], s.n[2]);
      group.add(g);
    });
    // the paintings: canvas under the room's light, the gilt frame, the placard
    piece.arts.forEach((pa) => {
      const art = pa.art;
      const cmat = canvasMaterial(placeholder, lm, probe, !touch);
      const canvas = new THREE.Mesh(geometryFrom(pa.canvas), cmat);
      canvas.userData.pick = { kind: "art", id: art.id };
      group.add(canvas);
      const kind = frameTex[art.frame] ? art.frame : 0;
      wantFrame(kind);
      const frame = new THREE.Mesh(geometryFrom(pa.frame), M["frame" + kind]);
      frame.userData.pick = { kind: "art", id: art.id };
      group.add(frame);
      const entry = { art, canvas, cmat, frame, label: null, loaded: false, hi: false, full: false };
      if (art.label) entry.label = { at: pa.label, mat: null, mesh: null };
      rm.arts.push(entry);
    });
    rm.group = group;
    rm.probe = probe;
    rm.lm = lm;
    rm.lamps = piece.lamps;
    rm.built = true;
    rm.pending = false;
    rm.needProbe = true;
    group.visible = false;
    scene.add(group);
    scene.remove(rm.stub);
    rm.stub.geometry.dispose();
    rm.stub = null;
    applyView();
  }

  /* ---------------------------------------------------- pictures in & out */
  function loadArt(rm, e, url, hi) {
    loader.load(url, (t) => {
      if (!rm.resident || disposed) { t.dispose(); if (!hi) e.loaded = false; return; }
      // a thumbnail that arrives after the full image stays out of its way, and
      // a full image nobody is near enough for any more is let go
      if (hi ? !e.hi : e.full) { t.dispose(); return; }
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = renderer.capabilities.getMaxAnisotropy();
      if (e.cmat.map && e.cmat.map !== placeholder) e.cmat.map.dispose();
      e.cmat.map = t;
      if (hi) e.full = true;
      requestRender();
    }, undefined, () => { if (hi) e.hi = false; else e.loaded = false; });
  }
  /* A placard: a card LBL_T thick, its face printed and its edges plain, lit
     by the piece of the wall's light map it covers (`at`: that piece's two
     corners). */
  function placardGeometry(at) {
    const g = new THREE.BoxGeometry(LBL_W, LBL_H, LBL_T);
    const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
    const uv1 = new THREE.BufferAttribute(new Float32Array(p.count * 2), 2);
    for (let k = 0; k < p.count; k++) {
      const s = p.getX(k) / LBL_W + 0.5, t = p.getY(k) / LBL_H + 0.5;
      uv1.setXY(k, at[0][0] + (at[1][0] - at[0][0]) * s, at[0][1] + (at[1][1] - at[0][1]) * t);
      if (n.getZ(k) < 0.5) uv.setXY(k, 0.01, 0.01);
    }
    g.setAttribute("uv1", uv1);
    return g;
  }
  function makeResident(rm, on) {
    if (rm.resident === on) return;
    rm.resident = on;
    rm.arts.forEach((e) => {
      if (on) {
        if (!e.loaded) { e.loaded = true; loadArt(rm, e, e.art.src, false); }
        if (e.label && !e.label.mesh) {
          const m = placardMaterial(placardTexture(e.art.label, LBL_W, LBL_H, touch ? 16 : 24), rm.lm, rm.probe, !touch);
          const mesh = new THREE.Mesh(placardGeometry(e.label.at), m);
          mesh.position.set(e.art.lx, e.art.ly, e.art.lz);
          mesh.rotation.y = Math.atan2(e.art.nx, e.art.nz);
          rm.group.add(mesh);
          e.label.mat = m;
          e.label.mesh = mesh;
        }
      } else {
        if (e.cmat.map && e.cmat.map !== placeholder) {
          e.cmat.map.dispose();
          e.cmat.map = placeholder;
        }
        e.loaded = false;
        e.hi = false;
        e.full = false;
        if (e.label && e.label.mesh) {
          rm.group.remove(e.label.mesh);
          rm.probe.mats.splice(rm.probe.mats.indexOf(e.label.mat), 1);
          e.label.mesh.geometry.dispose();
          e.label.mat.map.dispose();
          e.label.mat.dispose();
          e.label.mesh = null;
        }
      }
    });
    // the GPU lets go of its baked light too, until the room is next drawn
    if (!on) [rm].concat(rm.halls).forEach((p) => { p.lm.light.dispose(); p.lm.lean.dispose(); });
  }

  /* -------------------------------------------------------------- probes */
  const cubeRT = new THREE.WebGLCubeRenderTarget(touch ? 128 : 256, {
    type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  const cubeCam = new THREE.CubeCamera(4, 30000, cubeRT);
  cubeCam.layers.enable(FLOORS);
  /* Each lamp's lens is a few centimetres across — too small for a probe to
     see — so while a probe is captured every lamp in view stands in as a
     bright ball. Gilt and varnish then carry the lamps' highlights where
     a visitor expects them. */
  const lampGeo = new THREE.SphereGeometry(9, 12, 8);
  const lampMat = finish(new THREE.MeshBasicMaterial({ color: new THREE.Color(26, 24, 21.5) }));
  function neighboursBuilt(rm) {
    return nextTo(rm).filter((r) => r.built).length;
  }
  function capture(rm) {
    if (!rm.built) return;
    const balls = new THREE.Group();
    const vis = rooms.map((r) => (r.group || r.stub).visible), about = nextTo(rm);
    rooms.forEach((r) => {
      const near = about.includes(r);
      (r.group || r.stub).visible = near;
      if (near) r.lamps.forEach((p) => {
        const b = new THREE.Mesh(lampGeo, lampMat);
        b.position.set(p[0], p[1], p[2]);
        balls.add(b);
      });
    });
    scene.add(balls);
    markers.forEach((m) => { m.userData.was = m.visible; m.visible = false; });
    cubeCam.position.copy(rm.probe.uPos.value);
    farRooms(cubeCam.position);
    SCREEN.value = 0;
    kit.uniforms.uMirrorSize.value.w = 0;       // the mirror holds another view
    cubeCam.update(renderer, scene);
    SCREEN.value = 1;
    scene.remove(balls);
    const rt = pmrem.fromCubemap(cubeRT.texture);
    if (rm.probeRT) rm.probeRT.dispose();
    rm.probeRT = rt;
    setProbeEnv(rm.probe, rt.texture);
    rooms.forEach((r, k) => { (r.group || r.stub).visible = vis[k]; });
    markers.forEach((m) => { m.visible = m.userData.was; });
    rm.needProbe = false;
    rm.probedWith = neighboursBuilt(rm);
  }

  /* ---------------------------------------------------------------- view */
  function setView(floor, ri) {
    view = { floor, ri };
    away = hops(ri);
    applyView();
    pump();
  }
  /* The ground a room stands on. */
  function footprint(r) {
    const d = r.desc;
    return { x0: d.cx - d.W / 2, x1: d.cx + d.W / 2, z0: d.cz - d.D / 2, z1: d.cz + d.D / 2 };
  }
  const overlaps = (a, b) =>
    Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 10 && Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) > 10;

  /* A room's open doorways, each with the room it leads to, the middle of the
     opening, the way out through it, and its two jambs. */
  const WALLS = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] };
  function doorways(r) {
    return r.doors.filter((d) => d.to != null).map((d) => {
      const [ox, oz] = WALLS[d.wall], ax = -oz, az = ox, h = d.ow / 2 + 4;
      const x = r.cx + ox * r.W / 2 + ax * (d.at || 0), z = r.cz + oz * r.D / 2 + az * (d.at || 0);
      return { to: d.to, x, z, ox, oz, jambs: [[x - ax * h, z - az * h], [x + ax * h, z + az * h]] };
    });
  }
  /* The rooms in sight from a point in the visitor's room, nearest first, each
     with the room it's seen through. It's a matter of plan: a doorway leaves a
     wedge of the view open, one in the room after it a wedge of that, and
     where nothing is left there is nothing more to see that way. */
  const SILL = 60;               // nearer a doorway than this, everything beyond it is open
  const turn = (a, b) => a[0] * b[1] - a[1] * b[0];
  function inSight(p) {
    const seen = [];
    // l and r bound the wedge still open; at first it's all round
    const beyond = (path, l, r) => {
      const i = path[path.length - 1];
      rooms[i].ways.forEach((d) => {
        if (path.includes(d.to)) return;
        const off = (d.x - p.x) * d.ox + (d.z - p.z) * d.oz;
        let a = l, b = r;
        if (path.length > 1 || off > SILL) {
          if (off <= 0) return;                   // that door is seen from behind, if at all
          const [q0, q1] = d.jambs.map((q) => [q[0] - p.x, q[1] - p.z]);
          if (!a || turn(a, q0) > 0) a = q0;
          if (!b || turn(q1, b) > 0) b = q1;
          if (turn(a, b) <= 0) return;
        }
        seen.push({ i: d.to, via: i, n: path.length });
        beyond(path.concat(d.to), a, b);
      });
    };
    if (rooms[view.ri]) beyond([view.ri], null, null);
    return seen.sort((a, b) => a.n - b.n);
  }
  /* Shows what can be seen from p and hides the rest. A room is drawn only
     where nothing nearer already stands, the room you're in and what's behind
     its doors above all: a plan that couldn't keep two rooms apart then shows
     each where it belongs instead of one inside the other. */
  function look(p) {
    const cur = rooms[view.ri];
    if (!cur) return;
    const taken = cur.halls.map((h) => h.box);
    const list = [cur];
    taken.push(footprint(cur));
    inSight(p).forEach(({ i, via }) => {
      const r = rooms[i], fp = footprint(r);
      if (list.includes(r) || !list.includes(rooms[via]) || taken.some((t) => overlaps(fp, t))) return;
      taken.push(fp);
      list.push(r);
    });
    rooms.forEach((r) => {
      r.seen = list.includes(r);
      (r.group || r.stub).visible = r.seen;
    });
    // a neighbour's stair hall or passage, glimpsed through two doors, shows
    // where it reaches into nobody else's space
    list.forEach((r) => {
      r.halls.forEach((h) => {
        h.group.visible = r === cur || !taken.some((t) => overlaps(h.box, t));
        if (h.group.visible && r !== cur) taken.push(h.box);
      });
      if (r.built) makeResident(r, true);
    });
    farRooms(p);
  }
  /* What a stair hall shows beyond its other door stands in the room's own
     space, a storey up or down: it's there only for someone on the stairs. */
  function farRooms(p) {
    rooms.forEach((r) => r.halls.forEach((h) => {
      if (h.far) h.far.visible = (p.x - h.at[0]) * h.into[0] + (p.z - h.at[2]) * h.into[2] > 0;
    }));
  }
  /* What stands in for a room until it's built: its walls, floor and ceiling,
     plain and evenly lit. */
  function standIn(r) {
    const H = r.H + 90, geo = new THREE.BoxGeometry(r.W, H, r.D);
    const wall = r.color ? hexToLinear(r.color).map((v) => v * 0.8 + 0.025) : PLASTER_RGB.map((v, c) => v * [0.92, 0.87, 0.8][c]);
    const sides = [wall, wall, [0.6, 0.585, 0.55], [0.42, 0.275, 0.15], wall, wall];     // +x -x +y -y +z -z
    const colour = new Float32Array(72);
    for (let v = 0; v < 24; v++) colour.set(sides[v >> 2], v * 3);
    geo.setAttribute("color", new THREE.BufferAttribute(colour, 3));
    const m = new THREE.Mesh(geo, stubMat);
    m.position.set(r.cx, H / 2, r.cz);
    m.visible = false;
    return m;
  }

  /* Loads the pictures of the rooms round about, of those in sight and of
     those a climb is going to, and lets all the others' go. */
  function settle() {
    unsettled = false;
    const ahead = pre && hops(pre.ri);
    rooms.forEach((r) => {
      if (!r.built) return;
      const keep = r.seen || away[r.i] <= RANGE || (ahead && ahead[r.i] <= 1);
      makeResident(r, keep);
      // full images are big: past the next room, thumbnails do again
      if (keep && !r.seen && away[r.i] > 1) r.arts.forEach((e) => {
        if (!e.hi) return;
        e.hi = e.full = false;
        loadArt(r, e, e.art.src, false);
      });
      // a probe is a few megabytes of the GPU's memory: a room out of reach
      // lets its go, and takes a fresh one when it's back
      if (!keep && r.probeRT) {
        setProbeEnv(r.probe, neutral);
        r.probeRT.dispose();
        r.probeRT = null;
        r.needProbe = true;
      }
    });
  }

  function applyView() {
    const cur = rooms[view.ri];
    unsettled = true;
    markers.forEach((m) => { m.visible = m.userData.ri === view.ri; });
    if (cur && (cur.built || cur.failed)) {
      if (cur.built && cur.needProbe) capture(cur);
      if (grain && readyFns.length) {
        const fns = readyFns;
        readyFns = [];
        if (cur.built) render();
        fns.forEach((fn) => fn(!!cur.built));
      }
    }
    requestRender();
  }
  /* Where a climb is taking you (or null when it's over): that room and its
     neighbours load their pictures, and its probe is taken now, at the foot
     of the stairs, rather than in the middle of the hand-over. */
  function prepare(floor, ri) {
    pre = floor == null ? null : { floor, ri };
    applyView();
    const r = pre && rooms[ri];
    if (r && r.built && r.needProbe) capture(r);
    if (!pre) pump();
  }
  /* fn(ok) once the room you stand in is built and lit — or has failed. */
  function ready(fn) {
    const cur = rooms[view.ri];
    if (grain && cur && (cur.built || cur.failed)) fn(!!cur.built);
    else readyFns.push(fn);
  }

  /* ---------------------------------------------------------------- pick */
  const ray = new THREE.Raycaster();
  ray.layers.enable(FLOORS);
  const ndc = new THREE.Vector2();
  function pick(cx, cy) {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const cands = [];
    rooms.forEach((rm) => { if (rm.group && rm.group.visible) cands.push(rm.group); });
    markers.forEach((m) => { if (m.visible) cands.push(m); });
    const hits = ray.intersectObjects(cands, true);
    for (const h of hits) {
      let o = h.object;
      if (!o.visible || (o.parent && !o.parent.visible)) continue;
      if (o.userData.pick) return o.userData.pick;
      // the first solid thing along the ray decides — a wall in front of a
      // painting in the next room keeps it out of reach
      if (o.material && o.material.visible !== false && !o.material.transparent) return null;
    }
    return null;
  }

  /* True if it set a picture's full image loading. */
  function upgrade(id, url) {
    for (const rm of rooms) {
      for (const e of rm.arts) {
        if (e.art.id !== id || e.hi || !rm.resident) continue;
        e.hi = true;
        loadArt(rm, e, url, true);
        return true;
      }
    }
    return false;
  }

  function dispose() {
    disposed = true;
    if (worker) worker.terminate();
    if (rafPending) cancelAnimationFrame(rafPending);
    const seen = new Set();
    scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      const ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
      ms.forEach((m) => {
        if (seen.has(m)) return;
        seen.add(m);
        ["map", "lightMap"].forEach((k) => {
          if (m[k] && m[k].dispose && !m[k].isRenderTargetTexture) m[k].dispose();
        });
        m.dispose();
      });
    });
    rooms.forEach((r) => {
      if (r.probeRT) r.probeRT.dispose();
      [r.lm].concat(r.halls.map((h) => h.lm)).forEach((lm) => { if (lm) { lm.light.dispose(); lm.lean.dispose(); } });
    });
    mirrorRT.dispose();
    lampGeo.dispose();
    lampMat.dispose();
    stubMat.dispose();
    Object.values(tex).forEach((rt) => rt.dispose());
    frameTex.forEach((t) => t.dispose());
    exitMat.map.dispose();
    markerMat.map.dispose();
    cubeRT.dispose();
    pmrem.dispose();
    neutral.dispose();
    renderer.dispose();
    if (renderer.domElement.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement);
  }

  resize();
  const isBuilt = (i) => !!(rooms[i] && rooms[i].built);
  return { build, ready, isBuilt, setCamera, setView, prepare, render, requestRender, pick, upgrade, resize,
           dispose, renderer, scene, camera, rooms };
}
