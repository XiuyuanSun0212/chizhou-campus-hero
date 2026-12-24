import * as THREE from 'three';
import { GLTFLoader } from '../lib/loaders/GLTFLoader.js';
import { MeshBVH } from 'three-mesh-bvh';
import { createHero } from './hero.js';
import { loadHDR, enhanceScene, createPost, cineTime } from './cinematic.js';
import { RectAreaLightUniformsLib } from '../lib/lights/RectAreaLightUniformsLib.js';

const $ = (id) => document.getElementById(id);
const overlay = $('overlay'), loadPanel = $('loadPanel'), startPanel = $('startPanel');
const loadBar = document.querySelector('#loadBar i'), loadMsg = $('loadMsg'), errEl = $('err');
const promptEl = $('prompt'), sceneNameEl = $('sceneName'), fadeEl = $('fade');
const mapBox = $('mapBox'), mapCv = $('map'), mapCtx = mapCv.getContext('2d'), mapDistEl = $('mapDist');

// ------------------------------------------------------------------ tuning
const EYE = 1.55;
const RADIUS = 0.34;
const STEP_UP = 0.52;
const SNAP_DOWN = 0.3;
const GRAV = 26;
const JUMP_V = 8.4;
const WALK = 4.6;
const RUN = 8.4;
const CAM_DIST = 4.7;
const CAM_DIST_FLY = 6.6;
const FLY_SPEED = 13;
const FLY_BOOST = 30;
const MAX_ALT = 170;
const HERO_TINT = 0x86a8ff;

const IS_TOUCH = (() => {
  try { return window.matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window; } catch (_) { return false; }
})();
const IS_MOBILE = IS_TOUCH && Math.min(window.screen.width, window.screen.height) < 1024;

const CAMPUS = {
  spawn: { x: -1.4, z: 7.5, yaw: Math.PI, camYaw: 0 },
  portalIn: { x: -30.5, z: -75.0, r: 3.0 },
  returnFromRoom: { x: -30.5, z: -70.5, yaw: 0, camYaw: Math.PI },
  bounds: { minX: -125, maxX: 125, minZ: -170, maxZ: 45 },
};
const ROOM = {
  spawn: { x: 1.4, z: 2.4, yaw: Math.PI, camYaw: 0 },
  portalOut: { x: 4.05, z: 4.12, r: 1.35 },
};
const GLB_ROOM_NAME = '初中 4 班 · 教室';
const GLB_CAMPUS_NAME = '校园外景';
const PROMPT_ENTER = IS_TOUCH ? '点击 <kbd>互动</kbd> 进入「初中 4 班」教室' : '按 <kbd>E</kbd> 进入「初中 4 班」教室';
const PROMPT_ENTER_AIR = IS_TOUCH ? '落地后点击 <kbd>互动</kbd> 进入「初中 4 班」教室' : '落地后按 <kbd>E</kbd> 进入「初中 4 班」教室';
const PROMPT_EXIT = IS_TOUCH ? '点击 <kbd>互动</kbd> 回到校园' : '按 <kbd>E</kbd> 回到校园';

// ------------------------------------------------------------------ renderer
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
let pixelCap = IS_MOBILE ? 1.25 : 1.75;
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, pixelCap));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.02;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.12, 2600);
let post = null;
window.addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  if (post) {
    const pr = renderer.getPixelRatio();
    post.campus.resize(w, h, pr);
    post.room.resize(w, h, pr);
  }
});

// ------------------------------------------------------------------ sky & lights
function makeSky(top, mid, bot) {
  const geo = new THREE.SphereGeometry(1800, 32, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { cTop: { value: new THREE.Color(top) }, cMid: { value: new THREE.Color(mid) }, cBot: { value: new THREE.Color(bot) } },
    vertexShader: `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      uniform vec3 cTop; uniform vec3 cMid; uniform vec3 cBot; varying vec3 vDir;
      void main(){
        float h = normalize(vDir).y;
        vec3 col = mix(cBot, cMid, smoothstep(-0.04, 0.14, h));
        col = mix(col, cTop, smoothstep(0.14, 0.62, h));
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const m = new THREE.Mesh(geo, mat);
  m.frustumCulled = false;
  m.renderOrder = -10;
  return m;
}

function makeSun(scene, color, intensity, size, far, mapSize = 2048) {
  const sun = new THREE.DirectionalLight(color, intensity);
  sun.castShadow = true;
  sun.shadow.mapSize.set(mapSize, mapSize);
  const c = sun.shadow.camera;
  c.left = -size; c.right = size; c.top = size; c.bottom = -size; c.near = 1; c.far = far;
  c.updateProjectionMatrix();
  sun.shadow.bias = -0.0003;
  sun.shadow.normalBias = 0.035;
  scene.add(sun);
  scene.add(sun.target);
  return sun;
}

// campus scene —— 天空与环境光来自 4K HDRI；太阳方位与该 HDRI 中的太阳对齐
const campusScene = new THREE.Scene();
campusScene.fog = new THREE.Fog(0xbfd3e8, 150, 1050);
campusScene.add(new THREE.HemisphereLight(0xcfe2ff, 0x77705e, 0.22));
const cSun = makeSun(campusScene, 0xfff1dc, 3.1, 50, 320, IS_MOBILE ? 2048 : 4096);
const SKY_ROT_Y = -0.022; // HDRI 太阳：高度 48°、方位 34.3° → 对齐到世界方位 0.62 rad
const C_SUN_DIR = new THREE.Vector3(Math.cos(0.8378) * Math.cos(0.62), Math.sin(0.8378), Math.cos(0.8378) * Math.sin(0.62));

// classroom scene
const roomScene = new THREE.Scene();
roomScene.add(makeSky(0x6f9fdb, 0xc4daf2, 0xecf2f9));
roomScene.add(new THREE.HemisphereLight(0xf0f5ff, 0x8d8474, 0.2));
const rSun = makeSun(roomScene, 0xfff2dd, 2.6, 11, 60, IS_MOBILE ? 2048 : 4096);
rSun.position.set(-15, 12, 2);
rSun.target.position.set(0, 1.0, -0.3);
rSun.target.updateMatrixWorld();

// ------------------------------------------------------------------ player state
const player = {
  pos: new THREE.Vector3(0, 0, 7.5),
  vel: new THREE.Vector3(),
  yaw: Math.PI,
  onGround: true,
  flying: false,
  camYaw: 0,
  camPitch: 0.27,
  lastSafe: new THREE.Vector3(0, 0, 7.5),
  safeTimer: 0,
};
const touch = { move: { x: 0, y: 0 }, up: false, down: false, boost: false };
if (IS_TOUCH) document.body.classList.add('touch');
let activeKey = 'campus';
let activeScene = campusScene;
let campus = null, room = null;
let portalY = 0;
let ready = false, started = false, locked = false, switching = false;

const keys = Object.create(null);
let jumpQueued = false;

function placePlayer(x, y, z, yaw, camYaw) {
  player.pos.set(x, y, z);
  player.vel.set(0, 0, 0);
  player.yaw = yaw;
  player.camYaw = camYaw;
  player.camPitch = 0.27;
  player.onGround = true;
  player.flying = false;
  player.lastSafe.set(x, y, z);
}

function toggleFly() {
  if (!ready || switching) return;
  if (activeKey !== 'campus') return;
  if (player.flying && campus) {
    // perched on a rooftop: can't hand over to ground walking, lift off instead
    const hit = rayDown(campus.bvh, player.pos.x, player.pos.z, player.pos.y + 0.5, 1.6);
    const terrain = groundAt(campus, player.pos.x, player.pos.z, player.pos.y + 1.0);
    if (hit && terrain > -1e7 && hit.point.y - terrain > 0.6 && hit.point.y >= player.pos.y - 0.6) {
      player.vel.y = Math.max(player.vel.y, 5.5);
      syncFlyUI();
      return;
    }
  }
  player.flying = !player.flying;
  if (player.flying) {
    player.onGround = false;
    player.vel.y = Math.max(player.vel.y, 5.5);
  }
  syncFlyUI();
}
function syncFlyUI() {
  const on = player.flying && activeKey === 'campus';
  document.body.classList.toggle('flying', on);
  const el = document.getElementById('flyTag');
  if (el) el.textContent = on ? '飞行模式' : '';
  const bf = document.getElementById('btnFly');
  if (bf) bf.textContent = on ? '降落' : '起飞';
  if (!on) { touch.up = false; touch.down = false; }
}

// ------------------------------------------------------------------ loading
const raf = () => new Promise((r) => setTimeout(r, 20));
function setLoad(frac, msg) {
  loadBar.style.width = `${Math.max(0, Math.min(100, frac * 100)).toFixed(1)}%`;
  if (msg) loadMsg.textContent = msg;
}
function loadGLTF(loader, url, onFrac) {
  return new Promise((resolve, reject) => {
    loader.load(url, resolve, (e) => { if (e.total && onFrac) onFrac(e.loaded / e.total); }, reject);
  });
}

function makeCrossGeometry(planes = 3) {
  const pos = [], uv = [], idx = [];
  for (let i = 0; i < planes; i++) {
    const a = (i * Math.PI) / planes;
    const c = Math.cos(a), s = Math.sin(a);
    const hw = 0.5;
    const pts = [[-hw, 0, 0], [hw, 0, 0], [hw, 1, 0], [-hw, 1, 0]];
    const base = pos.length / 3;
    for (const [x, y, z] of pts) pos.push(x * c - z * s, y, x * s + z * c);
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function mergeGeometryForBVH(meshes) {
  let totalV = 0, totalI = 0;
  for (const m of meshes) {
    const g = m.geometry;
    totalV += g.attributes.position.count;
    totalI += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(totalV * 3);
  const idx = new Uint32Array(totalI);
  let vo = 0, io = 0;
  for (const m of meshes) {
    const g = m.geometry;
    const pa = g.attributes.position.array;
    pos.set(pa.subarray(0, g.attributes.position.count * 3), vo * 3);
    if (g.index) {
      const ia = g.index.array;
      for (let i = 0; i < ia.length; i++) idx[io + i] = ia[i] + vo;
      io += ia.length;
    } else {
      for (let i = 0; i < g.attributes.position.count; i++) idx[io + i] = i + vo;
      io += g.attributes.position.count;
    }
    vo += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

const _ray = new THREE.Ray();
const _down = new THREE.Vector3(0, -1, 0);
const _v1 = new THREE.Vector3();

function rayDown(bvh, x, z, fromY, far) {
  _ray.origin.set(x, fromY, z);
  _ray.direction.copy(_down);
  return bvh.raycastFirst(_ray, THREE.DoubleSide, 0, far);
}
function floorFromRay(bvh, x, z, fromY, far = 30) {
  const hit = rayDown(bvh, x, z, fromY, far);
  return hit ? hit.point.y : 0;
}

function prepBoxes(raw) {
  const out = [];
  for (const b of raw.boxes) {
    const [x, y, z, hx, hy, hz, yaw] = b;
    out.push({
      x, y, z, hx, hy, hz, yaw,
      c: Math.cos(yaw), s: Math.sin(yaw),
      rad: Math.hypot(hx, hz),
      top: y + hy, bot: y - hy,
    });
  }
  return out;
}

function makePortalLabel(text) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 128;
  const g = c.getContext('2d');
  const r = 26;
  g.beginPath();
  g.moveTo(r, 8); g.lineTo(512 - r, 8); g.quadraticCurveTo(504, 8, 504, 8 + r);
  g.lineTo(504, 120 - r); g.quadraticCurveTo(504, 120, 504 - r, 120);
  g.lineTo(r, 120); g.quadraticCurveTo(8, 120, 8, 120 - r);
  g.lineTo(8, 8 + r); g.quadraticCurveTo(8, 8, r, 8);
  g.closePath();
  g.fillStyle = 'rgba(12,20,32,0.82)'; g.fill();
  g.lineWidth = 4; g.strokeStyle = 'rgba(255,196,92,0.9)'; g.stroke();
  g.font = 'bold 56px "Microsoft YaHei", "PingFang SC", sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = '#ffd479';
  g.fillText(text, 256, 68);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
  sp.scale.set(4.4, 1.1, 1);
  return sp;
}

function addPortalBeacon(scene, x, y, z) {
  const grp = new THREE.Group();
  grp.position.set(x, y, z);
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0xffc45c, transparent: true, opacity: 0.16, depthWrite: false,
    side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false,
  });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.95, 15, 24, 1, true), beamMat);
  beam.position.y = 7.5;
  grp.add(beam);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xffc45c, transparent: true, opacity: 0.9, depthWrite: false, fog: false });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.7, 0.07, 8, 48), ringMat);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.08;
  grp.add(ring);
  const ring2 = new THREE.Mesh(new THREE.TorusGeometry(1.15, 0.045, 8, 40), ringMat);
  ring2.rotation.x = Math.PI / 2;
  ring2.position.y = 0.1;
  grp.add(ring2);
  const label = makePortalLabel('4 班教室入口');
  label.position.y = 3.6;
  grp.add(label);
  scene.add(grp);
  return { grp, ring, ring2, beam };
}

let beacon = null;

async function init() {
  try {
    const loader = new GLTFLoader();
    setLoad(0.01, '正在加载天空 HDRI 环境光…'); await raf();
    const skyHdr = await loadHDR(renderer, './assets/hdri/sky_2k.hdr');
    campusScene.environment = skyHdr.env;
    campusScene.background = skyHdr.texture;
    campusScene.backgroundRotation.y = SKY_ROT_Y;
    campusScene.environmentRotation.y = SKY_ROT_Y;
    campusScene.environmentIntensity = 0.55;
    campusScene.backgroundIntensity = 0.9;

    setLoad(0.05, '正在加载校园外景模型（约 78 MB）…'); await raf();
    const campusGltf = await loadGLTF(loader, './assets/campus.glb', (f) => setLoad(0.05 + f * 0.62, `正在加载校园外景模型 ${Math.round(f * 100)}%`));

    setLoad(0.67, '正在加载地面数据…'); await raf();
    const groundGltf = await loadGLTF(loader, './assets/ground.glb', (f) => setLoad(0.67 + f * 0.08, `正在加载地面数据 ${Math.round(f * 100)}%`));

    setLoad(0.75, '正在加载教室模型…'); await raf();
    const roomGltf = await loadGLTF(loader, './assets/classroom.glb', (f) => setLoad(0.75 + f * 0.08, `正在加载教室模型 ${Math.round(f * 100)}%`));

    setLoad(0.82, '正在加载英雄角色素材…'); await raf();
    const heroGltf = await loadGLTF(loader, './assets/character/hero.glb');

    setLoad(0.84, '正在加载教室环境光（HDRI）…'); await raf();
    const roomHdr = await loadHDR(renderer, './assets/hdri/room_2k.hdr');
    roomScene.environment = roomHdr.env;
    roomScene.environmentRotation.y = 0;
    roomScene.environmentIntensity = 0.85;

    setLoad(0.91, '正在读取场景信息…'); await raf();
    const [boxesRaw, boxesRoomRaw, treesRaw] = await Promise.all([
      fetch('./assets/boxes.json').then((r) => r.json()),
      fetch('./assets/boxes_room.json').then((r) => r.json()),
      fetch('./assets/trees.json').then((r) => r.json()),
    ]);
    const texLoader = new THREE.TextureLoader();
    const treeIds = ['tree_a', 'tree_b', 'autumn_0', 'autumn_1', 'autumn_2', 'autumn_3'];
    const treeTex = {};
    for (const id of treeIds) {
      const t = await texLoader.loadAsync(`./assets/trees/${id}.png`);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = renderer.capabilities.getMaxAnisotropy();
      treeTex[id] = t;
    }

    // ---- campus render mesh
    setLoad(0.94, '正在整理校园外景…'); await raf();
    enhanceScene(campusGltf.scene, 1.0);
    const campusCollMeshes = [];
    campusGltf.scene.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true; o.receiveShadow = true;
        if (!o.name.startsWith('CITY|')) campusCollMeshes.push(o);
      }
    });
    for (const o of [...campusGltf.scene.children]) campusScene.add(o);

    // ---- classroom render mesh
    enhanceScene(roomGltf.scene, 1.0);
    const roomMeshes = [];
    roomGltf.scene.traverse((o) => {
      if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; roomMeshes.push(o); }
    });
    for (const o of [...roomGltf.scene.children]) roomScene.add(o);

    // ---- classroom practical lights: daylight through window wall + warm ceiling tubes
    RectAreaLightUniformsLib.init();
    const winLight = new THREE.RectAreaLight(0xdfeeff, 9, 6.6, 1.55);
    winLight.position.set(-4.5, 1.85, -0.2);
    winLight.lookAt(3.0, 1.3, -0.2);
    roomScene.add(winLight);
    for (const z of [-2.3, 0.1, 2.5]) {
      const pl = new THREE.PointLight(0xfff3e0, 5.5, 14, 2);
      pl.position.set(0.1, 2.85, z);
      roomScene.add(pl);
    }

    // ---- ground collision mesh + BVH
    setLoad(0.955, '正在构建地面碰撞体…'); await raf();
    let groundGeom = null;
    groundGltf.scene.traverse((o) => { if (o.isMesh && !groundGeom) groundGeom = o.geometry; });
    if (!groundGeom) throw new Error('ground.glb 中没有网格');
    const groundBVH = new MeshBVH(groundGeom);
    const campusBVH = new MeshBVH(mergeGeometryForBVH(campusCollMeshes));
    campus = { bvh: campusBVH, groundBvh: groundBVH, boxes: prepBoxes(boxesRaw), meshCollide: true };

    setLoad(0.972, '正在构建教室碰撞体…'); await raf();
    const roomBVH = new MeshBVH(mergeGeometryForBVH(roomMeshes));
    room = { bvh: roomBVH, boxes: prepBoxes(boxesRoomRaw), meshCollide: true };

    // ---- trees (instanced billboards)
    setLoad(0.985, '正在种树…'); await raf();
    const treesByProto = {};
    for (const t of treesRaw) (treesByProto[t.p] || (treesByProto[t.p] = [])).push(t);
    const crossGeo = makeCrossGeometry(3);
    const dummy = new THREE.Object3D();
    const trunkList = [];
    for (const [proto, list] of Object.entries(treesByProto)) {
      const mat = new THREE.MeshBasicMaterial({ map: treeTex[proto], alphaTest: 0.35, side: THREE.DoubleSide, transparent: false });
      mat.color.setScalar(0.93);
      const im = new THREE.InstancedMesh(crossGeo, mat, list.length);
      im.frustumCulled = false;
      list.forEach((t, i) => {
        const tx = t.x, ty = t.z, tz = -t.y;
        dummy.position.set(tx, ty, tz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(t.w, t.h, t.w);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
        if (proto === 'tree_b') trunkList.push([tx, ty, tz, t.w]);
      });
      im.instanceMatrix.needsUpdate = true;
      campusScene.add(im);
    }
    // trunks for crown-only prototypes
    {
      const trunkMat = new THREE.MeshLambertMaterial({ color: 0x6a5441 });
      const trunkGeo = new THREE.CylinderGeometry(0.055, 0.105, 1, 7);
      trunkGeo.translate(0, 0.5, 0);
      const mats = [];
      for (const [tx, ty, tz, w] of trunkList) {
        const hit = rayDown(groundBVH, tx, tz, ty + 2.0, 80);
        if (!hit || hit.point.y > ty - 0.1) continue;
        const h = ty - hit.point.y + 0.35;
        dummy.position.set(tx, hit.point.y - 0.06, tz);
        dummy.rotation.set(0, 0, 0);
        const k = Math.max(0.55, w / 3.0);
        dummy.scale.set(k, h, k);
        dummy.updateMatrix();
        mats.push(dummy.matrix.clone());
      }
      if (mats.length) {
        const tm = new THREE.InstancedMesh(trunkGeo, trunkMat, mats.length);
        tm.frustumCulled = false;
        mats.forEach((m, i) => tm.setMatrixAt(i, m));
        tm.instanceMatrix.needsUpdate = true;
        campusScene.add(tm);
      }
    }

    // ---- portal on campus
    portalY = floorFromRay(groundBVH, CAMPUS.portalIn.x, CAMPUS.portalIn.z, 30, 80);
    beacon = addPortalBeacon(campusScene, CAMPUS.portalIn.x, portalY, CAMPUS.portalIn.z);

    // ---- hero character
    rig = createHero(heroGltf, { height: 1.8, tint: HERO_TINT });
    campusScene.add(rig.root);

    // ---- minimap bounds
    {
      let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
      for (const b of campus.boxes) {
        minX = Math.min(minX, b.x - b.rad); maxX = Math.max(maxX, b.x + b.rad);
        minZ = Math.min(minZ, b.z - b.rad); maxZ = Math.max(maxZ, b.z + b.rad);
      }
      for (const t of treesRaw) { minX = Math.min(minX, t.x); maxX = Math.max(maxX, t.x); minZ = Math.min(minZ, -t.y); maxZ = Math.max(maxZ, -t.y); }
      const pad = 8;
      mapInfo.scale = Math.min((mapCv.width - pad * 2) / (maxX - minX), (mapCv.height - pad * 2) / (maxZ - minZ));
      mapInfo.cx = (minX + maxX) / 2;
      mapInfo.cz = (minZ + maxZ) / 2;
    }
    window.__debug = { campus, room, portalY, trees: treesRaw.length, boxes: campus.boxes.length, trunks: trunkList.length, collMeshes: campusCollMeshes.length };

    // ---- spawn
    activeKey = 'campus'; activeScene = campusScene;
    const gy = floorFromRay(groundBVH, CAMPUS.spawn.x, CAMPUS.spawn.z, 30, 80);
    placePlayer(CAMPUS.spawn.x, gy, CAMPUS.spawn.z, CAMPUS.spawn.yaw, CAMPUS.spawn.camYaw);

    // ---- cinematic post-processing pipeline (one per scene)
    setLoad(0.99, '正在编译电影级后处理管线…'); await raf();
    post = {
      campus: createPost(renderer, campusScene, camera, {
        ao: !IS_MOBILE, aoRadius: 0.8, aoIntensity: 0.85, aoSamples: IS_MOBILE ? 8 : 12,
        bloomStrength: IS_MOBILE ? 0.22 : 0.30, bloomRadius: 0.6, bloomThreshold: 0.9,
      }),
      room: createPost(renderer, roomScene, camera, {
        ao: !IS_MOBILE, aoRadius: 0.45, aoIntensity: 0.85, aoSamples: IS_MOBILE ? 8 : 12,
        bloomStrength: IS_MOBILE ? 0.18 : 0.24, bloomRadius: 0.5, bloomThreshold: 0.95,
      }),
    };
    window.__debug.post = post;
    window.__debug.skyHdr = skyHdr;

    setLoad(1, '加载完成'); await raf();
    ready = true;
    loadPanel.style.display = 'none';
    startPanel.style.display = '';
    last = performance.now();
    requestAnimationFrame(frame);
  } catch (e) {
    console.error(e);
    errEl.textContent = '加载失败：' + (e && e.message ? e.message : e);
  }
}

// the rig lives in one scene at a time: re-parented when entering / leaving the classroom
function placeRigIn(scene) {
  if (rig && rig.root.parent !== scene) scene.add(rig.root);
}

// ------------------------------------------------------------------ map
const mapInfo = { scale: 1, cx: 0, cz: 0 };
const mapX = (x) => mapCv.width / 2 + (x - mapInfo.cx) * mapInfo.scale;
const mapY = (z) => mapCv.height / 2 + (z - mapInfo.cz) * mapInfo.scale;

function drawMap(time) {
  const g = mapCtx, W = mapCv.width, H = mapCv.height;
  g.clearRect(0, 0, W, H);
  g.fillStyle = 'rgba(14,22,34,0.88)';
  g.fillRect(0, 0, W, H);
  g.fillStyle = 'rgba(158,180,206,0.42)';
  for (const b of campus.boxes) {
    const w = Math.max(1, b.hx * 2 * mapInfo.scale), h = Math.max(1, b.hz * 2 * mapInfo.scale);
    g.save();
    g.translate(mapX(b.x), mapY(b.z));
    g.rotate(-b.yaw);
    g.fillRect(-w / 2, -h / 2, w, h);
    g.restore();
  }
  // portal
  const px = mapX(CAMPUS.portalIn.x), py = mapY(CAMPUS.portalIn.z);
  const pulse = 4 + Math.sin(time * 0.006) * 1.6;
  g.beginPath(); g.arc(px, py, pulse + 3.5, 0, Math.PI * 2); g.fillStyle = 'rgba(255,180,70,0.28)'; g.fill();
  g.beginPath(); g.arc(px, py, 3.4, 0, Math.PI * 2); g.fillStyle = '#ffb347'; g.fill();
  // player
  if (activeKey === 'campus') {
    const ux = mapX(player.pos.x), uy = mapY(player.pos.z);
    const fx = Math.sin(player.yaw), fz = Math.cos(player.yaw);
    const rx = -fz, rz = fx;
    g.beginPath();
    g.moveTo(ux + fx * 8, uy + fz * 8);
    g.lineTo(ux - fx * 5 + rx * 4.5, uy - fz * 5 + rz * 4.5);
    g.lineTo(ux - fx * 5 - rx * 4.5, uy - fz * 5 - rz * 4.5);
    g.closePath();
    g.fillStyle = '#4aa8ff';
    g.fill();
    g.lineWidth = 1.3; g.strokeStyle = '#ffffff'; g.stroke();
  }
}

// ------------------------------------------------------------------ input
window.addEventListener('keydown', (e) => {
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.repeat) { keys[e.code] = true; return; }
  keys[e.code] = true;
  if (!ready || switching) return;
  if (e.code === 'Space') jumpQueued = true;
  if (e.code === 'KeyE') tryInteract();
  if (e.code === 'KeyF') toggleFly();
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });
window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

let dragging = false;
canvas.addEventListener('mousedown', () => { if (!locked && started && ready) dragging = true; });
window.addEventListener('mouseup', () => { dragging = false; });
document.addEventListener('mousemove', (e) => {
  if ((!locked && !dragging) || !ready) return;
  player.camYaw -= e.movementX * 0.0022;
  const minP = player.flying ? -1.12 : -0.3, maxP = player.flying ? 1.25 : 1.12;
  player.camPitch = Math.max(minP, Math.min(maxP, player.camPitch + e.movementY * 0.0022));
});

overlay.addEventListener('click', () => {
  if (!ready) return;
  overlay.classList.add('hidden');
  started = true;
  if (!locked) {
    try {
      const p = canvas.requestPointerLock();
      if (p && p.catch) p.catch(() => {});
    } catch (_) { /* pointer lock unavailable */ }
  }
});
document.addEventListener('pointerlockchange', () => {
  locked = document.pointerLockElement === canvas;
  if (locked) {
    overlay.classList.add('hidden');
  } else if (started && ready) {
    startLead.textContent = '已暂停 · 点击画面继续游览';
    $('cta').textContent = '点击继续游览';
    overlay.classList.remove('hidden');
  }
});
const startLead = $('startLead');

// ---- touch controls (virtual joystick + action buttons + drag-to-look)
{
  const joy = $('joy'), joyKnob = $('joyKnob');
  let joyId = null, joyCx = 0, joyCy = 0, joyR = 46;
  const setJoy = (e) => {
    let dx = e.clientX - joyCx, dy = e.clientY - joyCy;
    const l = Math.hypot(dx, dy);
    if (l > joyR) { dx *= joyR / l; dy *= joyR / l; }
    joyKnob.style.transform = `translate(${dx}px, ${dy}px)`;
    const nx = dx / joyR, ny = -dy / joyR;
    touch.move.x = Math.abs(nx) < 0.14 ? 0 : nx;
    touch.move.y = Math.abs(ny) < 0.14 ? 0 : ny;
  };
  const resetJoy = () => { joyId = null; joyKnob.style.transform = ''; touch.move.x = 0; touch.move.y = 0; };
  if (joy) {
    joy.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (joyId !== null) return;
      joyId = e.pointerId;
      try { joy.setPointerCapture(joyId); } catch (_) { /* ignore */ }
      const r = joy.getBoundingClientRect();
      joyCx = r.left + r.width / 2; joyCy = r.top + r.height / 2; joyR = r.width * 0.36;
      setJoy(e);
    });
    joy.addEventListener('pointermove', (e) => { if (e.pointerId === joyId) { e.preventDefault(); setJoy(e); } });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) joy.addEventListener(ev, (e) => { if (e.pointerId === joyId) resetJoy(); });
  }
  const holdBtn = (id, on, off) => {
    const el = $(id); if (!el) return;
    let pid = null;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (pid !== null) return;
      pid = e.pointerId;
      try { el.setPointerCapture(pid); } catch (_) { /* ignore */ }
      el.classList.add('on');
      on();
    });
    const up = (e) => {
      if (pid === null || (e && e.pointerId !== undefined && e.pointerId !== pid)) return;
      pid = null; el.classList.remove('on'); off();
    };
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(ev, up);
  };
  const tapBtn = (id, fn) => {
    const el = $(id); if (!el) return;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      el.classList.add('on');
      setTimeout(() => el.classList.remove('on'), 160);
      fn();
    });
  };
  holdBtn('btnJump', () => { if (ready && !switching) jumpQueued = true; }, () => {});
  holdBtn('btnBoost', () => { touch.boost = true; }, () => { touch.boost = false; });
  holdBtn('btnUp', () => { touch.up = true; }, () => { touch.up = false; });
  holdBtn('btnDown', () => { touch.down = true; }, () => { touch.down = false; });
  tapBtn('btnFly', () => toggleFly());
  tapBtn('btnE', () => tryInteract());

  // drag on canvas to look around
  let lookId = null, lookX = 0, lookY = 0;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || !ready || !started || lookId !== null) return;
    lookId = e.pointerId; lookX = e.clientX; lookY = e.clientY;
    try { canvas.setPointerCapture(lookId); } catch (_) { /* ignore */ }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== lookId) return;
    const dx = e.clientX - lookX, dy = e.clientY - lookY;
    lookX = e.clientX; lookY = e.clientY;
    player.camYaw -= dx * 0.0042;
    const minP = player.flying ? -1.12 : -0.3, maxP = player.flying ? 1.25 : 1.12;
    player.camPitch = Math.max(minP, Math.min(maxP, player.camPitch + dy * 0.0034));
  });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(ev, (e) => { if (e.pointerId === lookId) lookId = null; });
}

// ------------------------------------------------------------------ interaction
let promptText = '';
function setPrompt(html) {
  if (html === promptText) return;
  promptText = html;
  promptEl.innerHTML = html;
  promptEl.classList.toggle('show', !!html);
}

function tryInteract() {
  if (switching || !ready) return;
  if (activeKey === 'campus') {
    if (player.flying || !player.onGround) return;
    const d = Math.hypot(player.pos.x - CAMPUS.portalIn.x, player.pos.z - CAMPUS.portalIn.z);
    if (d < CAMPUS.portalIn.r + 0.6) switchScene('room');
  } else {
    const d = Math.hypot(player.pos.x - ROOM.portalOut.x, player.pos.z - ROOM.portalOut.z);
    if (d < ROOM.portalOut.r + 0.5) switchScene('campus');
  }
}

function switchScene(to) {
  if (switching) return;
  switching = true;
  setPrompt('');
  fadeEl.style.opacity = '1';
  setTimeout(() => {
    if (to === 'room') {
      activeKey = 'room'; activeScene = roomScene;
      sceneNameEl.textContent = GLB_ROOM_NAME;
      const gy = floorFromRay(room.bvh, ROOM.spawn.x, ROOM.spawn.z, 2.4, 10);
      placePlayer(ROOM.spawn.x, gy, ROOM.spawn.z, ROOM.spawn.yaw, ROOM.spawn.camYaw);
    } else {
      activeKey = 'campus'; activeScene = campusScene;
      sceneNameEl.textContent = GLB_CAMPUS_NAME;
      placePlayer(CAMPUS.returnFromRoom.x, portalY, CAMPUS.returnFromRoom.z, CAMPUS.returnFromRoom.yaw, CAMPUS.returnFromRoom.camYaw);
    }
    placeRigIn(activeScene);
    if (rig) { rig.root.position.copy(player.pos); rig.root.rotation.y = player.yaw; }
    document.body.classList.toggle('room', activeKey === 'room');
    syncFlyUI();
    mapBox.style.display = activeKey === 'campus' ? '' : 'none';
    last = performance.now();
    setTimeout(() => {
      fadeEl.style.opacity = '0';
      setTimeout(() => { switching = false; }, 330);
    }, 60);
  }, 340);
}

// ------------------------------------------------------------------ physics
const _tmp = new THREE.Vector3();

const _cp = new THREE.Vector3();
function collideMesh(pos, feetY, radius, bvh) {
  for (let iter = 0; iter < 2; iter++) {
    for (const h of [0.35, 0.8, 1.2, 1.55]) {
      _tmp.set(pos.x, feetY + h, pos.z);
      const res = bvh.closestPointToPoint(_tmp, _cp, 0, radius + 0.02);
      if (!res) continue;
      const cp = res.point;
      const dx = _tmp.x - cp.x, dz = _tmp.z - cp.z;
      const dy = _tmp.y - cp.y;
      const d3 = res.distance;
      if (d3 >= radius) continue;
      const hd = Math.hypot(dx, dz);
      if (hd < 0.02) continue; // floor/ceiling contact
      const k = (radius - hd) / hd;
      pos.x += dx * k;
      pos.z += dz * k;
    }
  }
}

function groundAt(sc, x, z, fromY) {
  const hit = rayDown(sc.groundBvh || sc.bvh, x, z, fromY, 60);
  return hit ? hit.point.y : -Infinity;
}

function physicsStep(dt) {
  const n = Math.max(1, Math.ceil(dt / 0.018));
  let hs = 0;
  for (let i = 0; i < n; i++) hs = physicsSub(dt / n);
  return hs;
}

function physicsSub(dt) {
  const sc = activeKey === 'campus' ? campus : room;
  const p = player.pos, v = player.vel;
  const flying = player.flying && activeKey === 'campus';

  // input direction (camera relative; keyboard + virtual joystick)
  let fwd = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0) + touch.move.y;
  let strafe = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0) + touch.move.x;
  fwd = Math.max(-1, Math.min(1, fwd));
  strafe = Math.max(-1, Math.min(1, strafe));
  const cfx = -Math.sin(player.camYaw), cfz = -Math.cos(player.camYaw);
  const crx = -cfz, crz = cfx;
  let mx = cfx * fwd + crx * strafe, mz = cfz * fwd + crz * strafe;
  const ml = Math.hypot(mx, mz);
  if (ml > 1) { mx /= ml; mz /= ml; }
  const running = !!(keys.ShiftLeft || keys.ShiftRight || touch.boost);

  if (flying) {
    jumpQueued = false;
    const maxSp = running ? FLY_BOOST : FLY_SPEED;
    const cp = Math.cos(player.camPitch), sp = Math.sin(player.camPitch);
    const rawY = -sp;
    const fy = rawY < 0 ? rawY * 0.35 : rawY;
    const lift = (keys.Space || touch.up ? 1 : 0) - (keys.KeyC || touch.down ? 1 : 0);
    let dx = (-Math.sin(player.camYaw) * cp) * fwd + crx * strafe;
    let dz = (-Math.cos(player.camYaw) * cp) * fwd + crz * strafe;
    let dy = fy * fwd + lift * 0.85;
    const dl = Math.hypot(dx, dy, dz);
    const moving = dl > 0.03;
    if (moving) {
      const s = dl > 1 ? 1 / dl : 1;
      dx *= s; dy *= s; dz *= s;
    }
    const kf = 1 - Math.exp(-(moving ? 3.6 : 4.8) * dt);
    v.x += (dx * maxSp - v.x) * kf;
    v.y += (dy * maxSp - v.y) * kf;
    v.z += (dz * maxSp - v.z) * kf;

    const prevY = p.y;
    p.x += v.x * dt;
    p.z += v.z * dt;
    collideMesh(p, p.y, RADIUS, sc.bvh);
    p.x = Math.max(CAMPUS.bounds.minX, Math.min(CAMPUS.bounds.maxX, p.x));
    p.z = Math.max(CAMPUS.bounds.minZ, Math.min(CAMPUS.bounds.maxZ, p.z));
    p.y = Math.min(MAX_ALT, p.y + v.y * dt);
    player.onGround = false;

    // touch down on terrain (walk again) or perch on a rooftop (keep hovering)
    if (v.y <= 0.5) {
      const fromY = prevY + 0.5;
      const hit = rayDown(sc.bvh, p.x, p.z, fromY, Math.max(0.4, fromY - p.y + 0.25));
      if (hit && hit.point.y >= p.y - 0.02) {
        p.y = hit.point.y;
        v.y = 0;
        const terrain = groundAt(sc, p.x, p.z, p.y + 1.0);
        if (terrain > -1e7 && p.y - terrain < 0.6) {
          player.onGround = true;
          player.flying = false;
          syncFlyUI();
          player.lastSafe.copy(p);
        }
      }
    }
    if (p.y < -4) { p.copy(player.lastSafe); v.set(0, 0, 0); player.flying = false; syncFlyUI(); }

    // face the flight direction
    const hs = Math.hypot(v.x, v.z);
    if (hs > 0.6) {
      const targetYaw = Math.atan2(v.x, v.z);
      let d = targetYaw - player.yaw;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      player.yaw += d * (1 - Math.exp(-9 * dt));
    }
    return hs;
  }

  const maxSpeed = running ? RUN : WALK;
  const accel = player.onGround ? (ml > 0 ? 14 : 12) : 3.2;
  const k = 1 - Math.exp(-accel * dt);
  v.x += (mx * maxSpeed - v.x) * k;
  v.z += (mz * maxSpeed - v.z) * k;

  if (jumpQueued && player.onGround) {
    v.y = JUMP_V;
    player.onGround = false;
  }
  jumpQueued = false;
  v.y -= GRAV * dt;

  // horizontal move + collisions
  const prevX = p.x, prevZ = p.z;
  p.x += v.x * dt;
  p.z += v.z * dt;

  collideMesh(p, p.y, RADIUS, sc.bvh);
  if (activeKey === 'campus') {
    p.x = Math.max(CAMPUS.bounds.minX, Math.min(CAMPUS.bounds.maxX, p.x));
    p.z = Math.max(CAMPUS.bounds.minZ, Math.min(CAMPUS.bounds.maxZ, p.z));
  }

  // vertical
  const prevY = p.y;
  p.y += v.y * dt;

  if (v.y <= 0) {
    let gY = groundAt(sc, p.x, p.z, prevY + STEP_UP + 0.06);
    if (gY > prevY + STEP_UP + 0.04) {
      // tried to walk into something taller than a step: block horizontal move
      p.x = prevX; p.z = prevZ;
      gY = groundAt(sc, p.x, p.z, prevY + STEP_UP + 0.06);
    }
    if (gY > -1e7) {
      if (gY >= p.y - SNAP_DOWN) {
        if (gY - prevY <= STEP_UP + 0.06 || player.onGround || gY <= p.y + 0.001) {
          p.y = gY; v.y = 0; player.onGround = true;
        }
      } else {
        player.onGround = false;
      }
    } else {
      player.onGround = false;
    }
  } else {
    player.onGround = false;
  }

  // fell through the world
  if (p.y < -8) {
    p.copy(player.lastSafe); v.set(0, 0, 0); player.onGround = true;
  }
  player.safeTimer += dt;
  if (player.onGround && player.safeTimer > 0.4) {
    player.safeTimer = 0;
    player.lastSafe.copy(p);
  }

  // facing
  const hSpeed = Math.hypot(v.x, v.z);
  if (ml > 1e-5 && hSpeed > 0.4) {
    const targetYaw = Math.atan2(mx, mz);
    let d = targetYaw - player.yaw;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    player.yaw += d * (1 - Math.exp(-14 * dt));
  }
  return hSpeed;
}

// ------------------------------------------------------------------ camera
function updateCamera(dt = 0.016) {
  const p = player.pos;
  const tx = p.x, ty = p.y + EYE - 0.1, tz = p.z;
  const cp = Math.cos(player.camPitch), sp = Math.sin(player.camPitch);
  const dx = Math.sin(player.camYaw) * cp, dy = sp, dz = Math.cos(player.camYaw) * cp; // from target toward camera
  const flyW = rig ? rig.state.flyW : 0;
  let d = CAM_DIST + (CAM_DIST_FLY - CAM_DIST) * flyW;
  const sc = activeKey === 'campus' ? campus : room;
  _ray.origin.set(tx, ty, tz);
  _ray.direction.set(dx, dy, dz);
  const hit = sc.bvh.raycastFirst(_ray, THREE.DoubleSide, 0, d);
  if (hit) d = Math.max(0.28, hit.distance - 0.22);
  if (rig) rig.root.visible = d > 0.9; // squeeze camera into first person when jammed against a wall
  camera.position.set(tx + dx * d, Math.max(p.y + 0.32, ty + dy * d), tz + dz * d);
  camera.lookAt(tx, ty, tz);

  // speed-sense FOV kick while flying fast
  const spd = player.flying ? Math.hypot(player.vel.x, player.vel.y, player.vel.z) : Math.hypot(player.vel.x, player.vel.z);
  const kick = THREE.MathUtils.clamp((spd - 8.5) / (FLY_BOOST - 8.5), 0, 1);
  const fovT = 60 + flyW * 11 * kick;
  if (Math.abs(camera.fov - fovT) > 0.01) {
    camera.fov += (fovT - camera.fov) * (1 - Math.exp(-5 * dt));
    camera.updateProjectionMatrix();
  }
}

// ------------------------------------------------------------------ main loop
let rig = null;
let last = performance.now();
let frameNo = 0;
let perfAcc = 0, perfN = 0;

// drop render resolution progressively if the device can't hold ~30 fps
function adaptQuality(dt) {
  perfAcc += dt; perfN++;
  if (perfN < 90) return;
  const avg = perfAcc / perfN;
  perfAcc = 0; perfN = 0;
  const cur = renderer.getPixelRatio();
  if (avg > 0.034 && cur > 0.72) {
    renderer.setPixelRatio(Math.max(0.72, cur - 0.22));
    renderer.setSize(window.innerWidth, window.innerHeight);
    if (post) {
      const pr = renderer.getPixelRatio();
      post.campus.resize(window.innerWidth, window.innerHeight, pr);
      post.room.resize(window.innerWidth, window.innerHeight, pr);
    }
  }
}

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
  last = now;
  frameNo++;
  if (started && ready) adaptQuality(dt);

  if (ready) {
    if (!switching) {
      const hSpeed = physicsStep(dt);
      if (rig) {
        rig.root.position.copy(player.pos);
        rig.root.rotation.y = player.yaw;
        const flying = player.flying && activeKey === 'campus';
        rig.update(dt, {
          speed: flying ? Math.hypot(player.vel.x, player.vel.y, player.vel.z) : hSpeed,
          onGround: player.onGround,
          flying,
          vy: player.vel.y,
          fwd: player.vel.x * Math.sin(player.yaw) + player.vel.z * Math.cos(player.yaw),
          yaw: player.yaw,
          t: now * 0.001,
        });
      }

      // prompts
      if (activeKey === 'campus') {
        const dp = Math.hypot(player.pos.x - CAMPUS.portalIn.x, player.pos.z - CAMPUS.portalIn.z);
        const inZone = dp < CAMPUS.portalIn.r && player.pos.y - portalY < 4;
        setPrompt(inZone ? (player.onGround ? PROMPT_ENTER : PROMPT_ENTER_AIR) : '');
        mapDistEl.textContent = dp < 6 ? '就在入口处' : `距 4 班入口 ${Math.round(dp)} m`;
      } else {
        const dp = Math.hypot(player.pos.x - ROOM.portalOut.x, player.pos.z - ROOM.portalOut.z);
        setPrompt(dp < ROOM.portalOut.r ? PROMPT_EXIT : '');
      }
    }
    updateCamera(dt);
    if (activeKey === 'campus') {
      cSun.position.copy(player.pos).addScaledVector(C_SUN_DIR, 115);
      cSun.target.position.copy(player.pos);
      cSun.target.updateMatrixWorld();
      if (beacon) {
        const s = 1 + Math.sin(now * 0.004) * 0.07;
        beacon.ring.scale.set(s, s, 1);
        beacon.beam.material.opacity = 0.14 + Math.sin(now * 0.003) * 0.04;
      }
    }
    if (activeKey === 'campus' && frameNo % 2 === 0) drawMap(now);
  }
  cineTime.value = now * 0.001;
  if (post) {
    renderer.toneMappingExposure = activeKey === 'campus' ? 0.9 : 0.95;
    post[activeKey].render(now * 0.001);
  } else {
    renderer.render(activeScene, camera);
  }
}

// test / automation hooks
window.__game = {
  get pos() { return player.pos; },
  get state() { return { activeKey, yaw: player.yaw, camYaw: player.camYaw, camPitch: player.camPitch, onGround: player.onGround, flying: player.flying, flyW: rig ? rig.state.flyW : 0, anim: rig ? rig.state.anim : '', fov: camera.fov, vel: player.vel, ready, locked, started, switching }; },
  start() { overlay.classList.add('hidden'); started = true; },
  tp(x, z, yaw, camYaw, y) {
    const sc = activeKey === 'campus' ? campus : room;
    const gy = y !== undefined ? y : (activeKey === 'room' ? floorFromRay(sc.bvh, x, z, 2.4, 5) : groundAt(sc, x, z, 30));
    placePlayer(x, Number.isFinite(gy) ? gy : 0, z, yaw ?? player.yaw, camYaw ?? player.camYaw);
    if (rig) { rig.root.position.copy(player.pos); rig.root.rotation.y = player.yaw; }
    document.body.classList.toggle('room', activeKey === 'room');
    syncFlyUI();
  },
  setCam(yaw, pitch) { player.camYaw = yaw; if (pitch !== undefined) player.camPitch = pitch; },
  look(yaw, pitch) { player.camYaw = yaw; if (pitch !== undefined) player.camPitch = pitch; player.yaw = yaw + Math.PI; },
  groundAt(x, z, fromY = 30) { const sc = activeKey === 'campus' ? campus : room; return groundAt(sc, x, z, fromY); },
  portalIn: CAMPUS.portalIn, portalOut: ROOM.portalOut,
  switchScene, tryInteract, toggleFly,
  key(code, down) { keys[code] = down; if (code === 'Space' && down) jumpQueued = true; if (code === 'KeyF' && down) toggleFly(); },
};

init();
