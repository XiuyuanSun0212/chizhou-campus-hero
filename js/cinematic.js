import * as THREE from 'three';
import { RGBELoader } from '../lib/loaders/RGBELoader.js';
import { EffectComposer } from '../lib/postprocessing/EffectComposer.js';
import { RenderPass } from '../lib/postprocessing/RenderPass.js';
import { ShaderPass } from '../lib/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from '../lib/postprocessing/UnrealBloomPass.js';
import { OutputPass } from '../lib/postprocessing/OutputPass.js';
import { GTAOPass } from '../lib/postprocessing/GTAOPass.js';

// ------------------------------------------------------------------ HDRI / IBL
export async function loadHDR(renderer, url) {
  const texture = await new RGBELoader().loadAsync(url);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromEquirectangular(texture).texture;
  pmrem.dispose();
  return { texture, env };
}

// ------------------------------------------------------------------ procedural micro detail (world-space, no UVs needed)
export const cineTime = { value: 0 };

const DETAIL_HEAD = /* glsl */`
  uniform float uCineFreq; uniform float uCineBump; uniform float uCineAlb; uniform float uCineRough;
  uniform float uCineSeed; uniform float uCineFlow; uniform float uCineTime;
  float cineHash(vec3 p) {
    p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419));
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float cineNoise(vec3 x) {
    vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(cineHash(i + vec3(0.0, 0.0, 0.0)), cineHash(i + vec3(1.0, 0.0, 0.0)), f.x),
                   mix(cineHash(i + vec3(0.0, 1.0, 0.0)), cineHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
               mix(mix(cineHash(i + vec3(0.0, 0.0, 1.0)), cineHash(i + vec3(1.0, 0.0, 1.0)), f.x),
                   mix(cineHash(i + vec3(0.0, 1.0, 1.0)), cineHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);
  }
  float cineFbm(vec3 p) {
    float a = 0.5; float s = 0.0;
    for (int i = 0; i < 4; i++) { s += a * cineNoise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; }
    return s;
  }
`;

function patchDetail(mat, d, textured) {
  const alb = textured ? 0 : d.alb;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uCineFreq = { value: d.freq };
    shader.uniforms.uCineBump = { value: d.bump };
    shader.uniforms.uCineAlb = { value: alb };
    shader.uniforms.uCineRough = { value: d.rough };
    shader.uniforms.uCineSeed = { value: d.seed ?? 0 };
    shader.uniforms.uCineFlow = { value: d.flow ?? 0 };
    shader.uniforms.uCineTime = cineTime;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCineW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCineW = (modelMatrix * vec4(position, 1.0)).xyz;');

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCineW;\n' + DETAIL_HEAD)
      .replace('#include <color_fragment>', /* glsl */`#include <color_fragment>
        vec3 cineP = vCineW * uCineFreq + vec3(uCineSeed) + uCineFlow * uCineTime * vec3(0.35, 0.0, 0.22);
        float cineMacro = cineFbm(vCineW * uCineFreq * 0.31 + vec3(uCineSeed * 2.3));
        float cineFine = cineNoise(cineP);
        diffuseColor.rgb *= max(0.0, 1.0 + uCineAlb * ((cineFine - 0.5) * 1.5 + (cineMacro - 0.47) * 1.4));
      `)
      .replace('#include <roughnessmap_fragment>', /* glsl */`#include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor + uCineRough * (cineFbm(cineP * 0.7 + 5.0) - 0.47), 0.03, 1.0);
      `)
      .replace('#include <normal_fragment_maps>', /* glsl */`#include <normal_fragment_maps>
        {
          float fade = 1.0 - smoothstep(24.0, 60.0, length(vViewPosition));
          float h = cineFbm(cineP) - 0.47;
          vec3 dpx = dFdx(vViewPosition); vec3 dpy = dFdy(vViewPosition);
          float dhx = dFdx(h); float dhy = dFdy(h);
          vec3 rr1 = cross(dpy, normal); vec3 rr2 = cross(normal, dpx);
          float det = dot(dpx, rr1);
          vec3 gradN = sign(det) * (dhx * rr1 + dhy * rr2) / max(abs(det), 1e-10);
          normal = normalize(normal - uCineBump * fade * gradN);
        }
      `);
  };
  mat.customProgramCacheKey = () => 'cine-micro-v1';
  mat.needsUpdate = true;
}

// ------------------------------------------------------------------ material presets
const P = {
  MATTE:    { t: 'std',  rough: 0.9,  metal: 0.0,  env: 0.85, d: { freq: 1.2, bump: 0.07, alb: 0.05, rough: 0.08 } },
  PLASTER:  { t: 'std',  rough: 0.9,  metal: 0.0,  env: 0.85, d: { freq: 0.9, bump: 0.06, alb: 0.035, rough: 0.06 } },
  STONE:    { t: 'std',  rough: 0.85, metal: 0.0,  env: 0.9,  d: { freq: 1.1, bump: 0.10, alb: 0.07, rough: 0.08 } },
  BRICK:    { t: 'std',  rough: 0.84, metal: 0.0,  env: 0.9,  d: { freq: 1.5, bump: 0.14, alb: 0.09, rough: 0.08 } },
  ROOF:     { t: 'std',  rough: 0.9,  metal: 0.0,  env: 0.9,  d: { freq: 1.8, bump: 0.16, alb: 0.10, rough: 0.10 } },
  ASPHALT:  { t: 'std',  rough: 0.84, metal: 0.0,  env: 0.85, d: { freq: 2.0, bump: 0.14, alb: 0.08, rough: 0.10 } },
  GRASS:    { t: 'std',  rough: 0.95, metal: 0.0,  env: 0.8,  d: { freq: 2.4, bump: 0.10, alb: 0.20, rough: 0.05 } },
  LEAF:     { t: 'std',  rough: 0.88, metal: 0.0,  env: 0.8,  d: { freq: 3.0, bump: 0.14, alb: 0.14, rough: 0.08 } },
  BARK:     { t: 'std',  rough: 0.95, metal: 0.0,  env: 0.8,  d: { freq: 2.8, bump: 0.22, alb: 0.10, rough: 0.08 } },
  METAL:    { t: 'std',  rough: 0.34, metal: 0.88, env: 1.25, d: { freq: 6.0, bump: 0.02, alb: 0.02, rough: 0.06 } },
  PAINT:    { t: 'phys', rough: 0.3,  metal: 0.35, env: 1.2,  cc: 1.0, ccr: 0.06, d: { freq: 3.0, bump: 0.015, alb: 0.015, rough: 0.04 } },
  GLASS:    { t: 'phys', rough: 0.07, metal: 0.0,  env: 1.3,  cc: 1.0, ccr: 0.03, d: null },
  WATER:    { t: 'phys', rough: 0.06, metal: 0.0,  env: 1.5,  cc: 1.0, ccr: 0.03, d: { freq: 2.2, bump: 0.12, alb: 0.0, rough: 0.06, flow: 1 } },
  WOOD:     { t: 'phys', rough: 0.46, metal: 0.0,  env: 1.0,  cc: 0.5, ccr: 0.16, d: { freq: 2.6, bump: 0.05, alb: 0.06, rough: 0.08 } },
  TERRAZZO: { t: 'phys', rough: 0.3,  metal: 0.0,  env: 1.05, cc: 0.4, ccr: 0.10, d: { freq: 1.8, bump: 0.02, alb: 0.08, rough: 0.12 } },
  FABRIC:   { t: 'std',  rough: 0.92, metal: 0.0,  env: 0.75, d: { freq: 5.0, bump: 0.08, alb: 0.05, rough: 0.05 } },
  RUBBER:   { t: 'std',  rough: 0.9,  metal: 0.0,  env: 0.8,  d: { freq: 4.0, bump: 0.06, alb: 0.03, rough: 0.05 } },
  BLACKBOARD: { t: 'std', rough: 0.55, metal: 0.0, env: 0.7, d: { freq: 2.0, bump: 0.03, alb: 0.05, rough: 0.10 } },
  LAMP:     { t: 'std',  rough: 0.5,  metal: 0.0,  env: 1.0,  d: null },
};

function ruleFor(name) {
  if (!name) return null;
  if (/^(印刷|贴图)/.test(name)) return null;            // printed decals & wall charts stay crisp
  if (/孔影/.test(name)) return null;
  if (/筒灯扩散器/.test(name)) return { p: P.LAMP, emissive: [0xffe6b8, 1.6] };
  if (/磨砂白荧光罩/.test(name)) return { p: P.LAMP, emissive: [0xfff0d8, 2.6] };
  if (/大灯面/.test(name)) return { p: P.LAMP, emissive: [0xfff2cc, 0.9] };
  if (/尾灯/.test(name)) return { p: P.LAMP, emissive: [0xff2a1a, 0.9] };
  if (/叶片\s*\d/.test(name)) return { p: P.METAL };
  if (/玻璃|汽车窗|隔壁楼窗|乳白蒙皮/.test(name)) return { p: P.GLASS };
  if (/水面/.test(name)) return { p: P.WATER };
  if (/树皮/.test(name)) return { p: P.BARK };
  if (/草坪|草尖|草纹/.test(name)) return { p: P.GRASS };
  if (/叶|林下新绿|松针|圆篱|枝/.test(name)) return { p: P.LEAF };
  if (/木纹|木饰面|浅木|封边|木/.test(name)) return { p: P.WOOD };
  if (/水磨石/.test(name)) return { p: P.TERRAZZO };
  if (/黑板/.test(name)) return { p: P.BLACKBOARD };
  if (/窗帘|红旗|旗布|布面|麻|纤维|纸张|篮网/.test(name)) return { p: P.FABRIC };
  if (/橡胶|胎|尼龙/.test(name)) return { p: P.RUBBER };
  if (/交通漆|校边停车|烤漆|喷漆|喷涂|漆/.test(name)) return { p: P.PAINT };
  if (/不锈钢|拉丝|镀锌|金属|铁艺|青铜|黄铜|碳钢|铝|钢|银灰|银色球顶|门窗|丝面|旗杆/.test(name)) return { p: P.METAL };
  if (/砖/.test(name)) return { p: P.BRICK };
  if (/屋面|瓦|卷材|防水层/.test(name)) return { p: P.ROOF };
  if (/Asphalt|沥青|涂线|划线|标线|球线/.test(name)) return { p: P.ASPHALT };
  if (/混凝土|水泥|石|抹面|粉刷|墙面|灰墙|石灰|石膏|砂浆|勾缝|压顶|台帽|台座|砌|墙裙|顶面|讲台|背衬/.test(name)) return { p: P.STONE };
  return { p: P.MATTE };
}

function toPhysical(src) {
  const m = new THREE.MeshPhysicalMaterial();
  m.name = src.name;
  m.color.copy(src.color);
  m.map = src.map;
  m.emissive.copy(src.emissive);
  m.emissiveMap = src.emissiveMap;
  m.emissiveIntensity = src.emissiveIntensity;
  m.alphaMap = src.alphaMap;
  m.alphaTest = src.alphaTest;
  m.envMapIntensity = src.envMapIntensity;
  m.side = src.side;
  m.fog = src.fog;
  m.flatShading = src.flatShading;
  m.depthWrite = src.depthWrite;
  m.depthTest = src.depthTest;
  m.vertexColors = src.vertexColors;
  m.transparent = src.transparent;
  m.opacity = src.opacity;
  return m;
}

function buildMaterial(src, envScale, seed) {
  const rule = ruleFor(src.name);
  if (!rule) return src;
  const p = rule.p;
  let mat = src;
  if (p.t === 'phys') {
    mat = toPhysical(src);
    mat.clearcoat = p.cc ?? 0;
    mat.clearcoatRoughness = p.ccr ?? 0.1;
  }
  mat.roughness = p.rough;
  mat.metalness = p.metal;
  mat.envMapIntensity = p.env * envScale;
  if (rule.emissive) {
    mat.emissive.setHex(rule.emissive[0]);
    mat.emissiveIntensity = rule.emissive[1];
  }
  if (p.d) patchDetail(mat, { ...p.d, seed: seed * 0.37 + 11.3 }, !!src.map);
  return mat;
}

// degenerate (zero / NaN) vertex normals become NaN after normalize() in the
// shader; harmless in an 8-bit framebuffer but fatal once bloom blurs an HDR buffer
function sanitizeNormals(root) {
  const seen = new Set();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3();
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const g = o.geometry;
    if (seen.has(g)) return;
    seen.add(g);
    const n = g.attributes.normal, p = g.attributes.position;
    if (!n || !p) return;
    let bad = 0;
    for (let i = 0; i < n.count; i++) {
      const x = n.getX(i), y = n.getY(i), z = n.getZ(i);
      if (!(isFinite(x) && isFinite(y) && isFinite(z) && x * x + y * y + z * z > 1e-12)) bad++;
    }
    if (!bad) return;
    const idx = g.index;
    const tri = idx ? idx.count / 3 : p.count / 3;
    const acc = new Float32Array(n.count * 3);
    for (let t = 0; t < tri; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      a.fromBufferAttribute(p, i0); b.fromBufferAttribute(p, i1); c.fromBufferAttribute(p, i2);
      ab.copy(b).sub(a); ac.copy(c).sub(a); ab.cross(ac);
      acc[i0 * 3] += ab.x; acc[i0 * 3 + 1] += ab.y; acc[i0 * 3 + 2] += ab.z;
      acc[i1 * 3] += ab.x; acc[i1 * 3 + 1] += ab.y; acc[i1 * 3 + 2] += ab.z;
      acc[i2 * 3] += ab.x; acc[i2 * 3 + 1] += ab.y; acc[i2 * 3 + 2] += ab.z;
    }
    for (let i = 0; i < n.count; i++) {
      const x = n.getX(i), y = n.getY(i), z = n.getZ(i);
      if (isFinite(x) && isFinite(y) && isFinite(z) && x * x + y * y + z * z > 1e-12) continue;
      let fx = acc[i * 3], fy = acc[i * 3 + 1], fz = acc[i * 3 + 2];
      const l = Math.hypot(fx, fy, fz);
      if (l > 1e-9) n.setXYZ(i, fx / l, fy / l, fz / l);
      else n.setXYZ(i, 0, 1, 0);
    }
    n.needsUpdate = true;
  });
}

export function enhanceScene(root, envScale = 1) {
  sanitizeNormals(root);
  const map = new Map();
  let seed = 0;
  root.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o.isSprite) return;
    const src = o.material;
    if (!src || Array.isArray(src) || !src.isMeshStandardMaterial) return;
    let mat = map.get(src);
    if (!mat) {
      mat = buildMaterial(src, envScale, seed++);
      map.set(src, mat);
      if (mat !== src) src.dispose();
    }
    o.material = mat;
  });
  return map.size;
}

// ------------------------------------------------------------------ post processing
const GradeShader = {
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) } },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse; uniform float uTime; uniform vec2 uRes;
    varying vec2 vUv;
    float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
    void main() {
      vec2 uv = vUv;
      vec2 c = uv - 0.5;
      float r2 = dot(c, c);
      vec3 col = texture2D(tDiffuse, uv).rgb;
      // gentle filmic S-curve + saturation
      vec3 s = col * col * (3.0 - 2.0 * col);
      col = mix(col, s, 0.30);
      float l = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(vec3(l), col, 1.10);
      // teal shadows / warm highlights
      col += (1.0 - smoothstep(0.0, 0.55, l)) * vec3(-0.010, 0.006, 0.020);
      col += smoothstep(0.45, 1.0, l) * vec3(0.020, 0.008, -0.016);
      // vignette
      col *= 1.0 - smoothstep(0.22, 0.95, r2 * 1.45) * 0.36;
      // fine film grain
      float g = hash12(gl_FragCoord.xy + fract(uTime * 0.37) * 91.7) - 0.5;
      col += g * 0.028 * (1.0 - l * 0.6);
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }
  `,
};

export function createPost(renderer, scene, camera, opts = {}) {
  const size = renderer.getSize(new THREE.Vector2());
  const dpr = renderer.getPixelRatio();
  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
  const composer = new EffectComposer(renderer, rt);
  composer.setPixelRatio(1);
  const applySize = (w, h, pr) => {
    const pw = Math.max(1, Math.round(w * pr)), ph = Math.max(1, Math.round(h * pr));
    composer.setSize(pw, ph);
    grade.uniforms.uRes.value.set(pw, ph);
  };

  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  let gtao = null;
  if (opts.ao !== false) {
    gtao = new GTAOPass(scene, camera, 1, 1);
    gtao.output = GTAOPass.OUTPUT.Default;
    gtao.blendIntensity = opts.aoIntensity ?? 0.9;
    gtao.updateGtaoMaterial({
      radius: opts.aoRadius ?? 0.6, distanceExponent: 1.3, thickness: 1.0, scale: 1.1,
      samples: opts.aoSamples ?? 12, distanceFallOff: 1.0, screenSpaceRadius: false,
    });
    gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, radiusExponent: 1, rings: 2, samples: 16 });
    composer.addPass(gtao);
  }

  let bloom = null;
  if (opts.bloom !== false) {
    bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), opts.bloomStrength ?? 0.3, opts.bloomRadius ?? 0.55, opts.bloomThreshold ?? 0.9);
    composer.addPass(bloom);
  }

  composer.addPass(new OutputPass());

  const grade = new ShaderPass(GradeShader);
  if (opts.grading === false) grade.enabled = false;
  composer.addPass(grade);
  applySize(size.x, size.y, dpr);

  return {
    composer, renderPass, gtao, bloom, grade,
    resize(w, h, pr) { applySize(w, h, pr); },
    render(t) {
      grade.uniforms.uTime.value = t;
      composer.render();
    },
  };
}
