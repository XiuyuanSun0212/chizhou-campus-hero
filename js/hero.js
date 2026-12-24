import * as THREE from 'three';

// ------------------------------------------------------------------ helpers
const _bp = new THREE.Vector3(), _cp = new THREE.Vector3();
const _cur = new THREE.Vector3(), _tgt = new THREE.Vector3();
const _qd = new THREE.Quaternion(), _qp = new THREE.Quaternion(), _qpi = new THREE.Quaternion();
const _ql = new THREE.Quaternion(), _qi = new THREE.Quaternion();
const _tiltQ = new THREE.Quaternion();
const _va = new THREE.Vector3(), _vb = new THREE.Vector3();

// rotate a bone in world space so the (bone -> child) segment points along a
// direction given in the tilted-body frame; weight blends from the animated pose
function aimBone(bone, child, x, y, z, w) {
  if (!bone || !child) return;
  bone.getWorldPosition(_bp);
  child.getWorldPosition(_cp);
  _cur.subVectors(_cp, _bp);
  if (_cur.lengthSq() < 1e-10) return;
  _cur.normalize();
  _tgt.set(x, y, z).normalize().applyQuaternion(_tiltQ);
  _qd.setFromUnitVectors(_cur, _tgt);
  if (w < 0.999) {
    _qi.identity();
    _qi.slerp(_qd, Math.max(0, w));
    _qd.copy(_qi);
  }
  bone.parent.getWorldQuaternion(_qp);
  _qpi.copy(_qp).invert();
  _ql.copy(bone.quaternion);
  // newLocal = qp⁻¹ · qd · qp · oldLocal
  _qd.premultiply(_qp).premultiply(_qpi);
  _ql.premultiply(_qd);
  bone.quaternion.copy(_ql).normalize();
  bone.updateMatrixWorld(true);
}

// ------------------------------------------------------------------ cape (verlet cloth in hero-local space)
class Cape {
  constructor(root, tilt, o = {}) {
    this.root = root;
    this.tilt = tilt;
    this.cols = 7;
    this.rows = 13;
    this.width = o.width ?? 0.56;
    this.length = o.length ?? 1.34;
    this.anchorY = o.anchorY ?? 1.45;
    this.anchorZ = o.anchorZ ?? -0.15;
    const n = this.cols * this.rows;
    this.n = n;
    this.pos = new Float32Array(n * 3);
    this.prev = new Float32Array(n * 3);
    this.restV = this.length / (this.rows - 1);
    this.restH = this.width / (this.cols - 1);
    this.seeds = [];
    for (let i = 0; i < n; i++) this.seeds.push([Math.random() * 6.283, Math.random() * 6.283, 0.6 + Math.random() * 0.8]);

    const geo = new THREE.BufferGeometry();
    this.attr = new THREE.BufferAttribute(this.pos, 3);
    this.attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.attr);
    const idx = [];
    for (let r = 0; r < this.rows - 1; r++) {
      for (let c = 0; c < this.cols - 1; c++) {
        const a = r * this.cols + c, b = a + 1, d = a + this.cols, e = d + 1;
        idx.push(a, d, b, b, d, e);
      }
    }
    geo.setIndex(idx);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 3);
    this.geo = geo;
    this.mat = new THREE.MeshStandardMaterial({ color: 0xb3121b, roughness: 0.5, metalness: 0.0, side: THREE.DoubleSide });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    root.add(this.mesh);
    this.acc = 0;
    this.ready = false;
    this._mInv = new THREE.Matrix4();
    this._v = new THREE.Vector3();
  }

  anchorsInto(out) {
    const { cols, tilt, root } = this;
    const hw = this.width * 0.5;
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1) - 0.5;
      _va.set(u * 2 * hw, this.anchorY - Math.abs(u) * 0.04, this.anchorZ + u * u * 0.38 * hw * 2);
      tilt.localToWorld(_va);
      root.worldToLocal(_va);
      out[c * 3] = _va.x; out[c * 3 + 1] = _va.y; out[c * 3 + 2] = _va.z;
    }
  }

  seed(anchors) {
    const { cols, rows, pos, prev } = this;
    for (let r = 0; r < rows; r++) {
      const u = r / (rows - 1);
      for (let c = 0; c < cols; c++) {
        const i = (r * cols + c) * 3;
        const a = c * 3;
        pos[i] = anchors[a];
        pos[i + 1] = anchors[a + 1] - this.restV * r;
        pos[i + 2] = anchors[a + 2] - 0.03 * r * (0.6 + 0.4 * Math.abs(c / (cols - 1) - 0.5) * 2);
        prev[i] = pos[i]; prev[i + 1] = pos[i + 1]; prev[i + 2] = pos[i + 2];
      }
    }
    this.ready = true;
  }

  step(h, st, anchors, t) {
    const { cols, rows, pos, prev } = this;
    const fwd = st.fwd || 0, vy = st.vy || 0;
    const spd = Math.abs(fwd) + Math.abs(vy);
    const g = -7.2;
    // airflow (root-local: +z is character forward, so wind pushes toward -z)
    const ax0 = -fwd * 2.6, ay0 = g - vy * 2.2, az0 = -fwd * 2.6;
    const turb = 2.2 + spd * 0.5;
    const h2 = h * h;
    const damp = 0.975;

    for (let r = 1; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const p = (r * cols + c) * 3;
        const sd = this.seeds[r * cols + c];
        const x = pos[p], y = pos[p + 1], z = pos[p + 2];
        const vx = (x - prev[p]) * damp, vyv = (y - prev[p + 1]) * damp, vz = (z - prev[p + 2]) * damp;
        prev[p] = x; prev[p + 1] = y; prev[p + 2] = z;
        // flutter grows toward the free hem
        const w = 0.25 + 0.75 * (r / (rows - 1));
        const nx = Math.sin(t * 5.1 + sd[0] + r * 0.55) * turb * 0.55 * w;
        const ny = Math.sin(t * 4.3 + sd[1] + r * 0.42) * turb * 0.35 * w;
        const nz = Math.sin(t * 6.2 + sd[2] + c * 0.7 + r * 0.5) * turb * 0.8 * w;
        pos[p] = x + vx + (ax0 + nx) * h2;
        pos[p + 1] = y + vyv + (ay0 + ny) * h2;
        pos[p + 2] = z + vz + (az0 + nz) * h2;
      }
    }
    // pin the top row
    for (let c = 0; c < cols; c++) {
      const p = c * 3;
      pos[p] = anchors[p]; pos[p + 1] = anchors[p + 1]; pos[p + 2] = anchors[p + 2];
      prev[p] = anchors[p]; prev[p + 1] = anchors[p + 1]; prev[p + 2] = anchors[p + 2];
    }

    // distance constraints
    const restV = this.restV, restH = this.restH;
    for (let it = 0; it < 4; it++) {
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const a = (r * cols + c) * 3;
          if (c < cols - 1) {
            const b = a + 3;
            this.solve(a, b, restH, r === 0, r === 0 ? c === 0 : false);
          }
          if (r < rows - 1) {
            const b = a + cols * 3;
            this.solve(a, b, restV, r === 0, false);
          }
        }
      }
    }

    // keep the cloth behind the back when tilted upright-ish (tilt-local test)
    const mt = this.tilt.matrixWorld;
    const isFlying = st.flying;
    for (let i = 0; i < this.n; i++) {
      const p = i * 3;
      // ground
      if (pos[p + 1] < 0.05) {
        pos[p + 1] = 0.05;
        prev[p] += (pos[p] - prev[p]) * 0.3;
        prev[p + 2] += (pos[p + 2] - prev[p + 2]) * 0.3;
      }
      // body collision in tilt-local frame
      _vb.set(pos[p], pos[p + 1], pos[p + 2]).applyMatrix4(this.root.matrixWorld).applyMatrix4(this._mInv);
      let ly = _vb.y, lz = _vb.z, lx = _vb.x;
      if (ly > 0.42 && ly < 1.56 && Math.abs(lx) < 0.42) {
        const zBack = isFlying ? -0.02 : -0.085;
        if (lz > zBack) {
          lz = zBack;
          _vb.set(lx, ly, lz).applyMatrix4(mt).applyMatrix4(this.rootInv);
          pos[p] = _vb.x; pos[p + 1] = _vb.y; pos[p + 2] = _vb.z;
        }
      }
    }
  }

  solve(a, b, rest, pinA, pinB) {
    const pos = this.pos;
    const dx = pos[b] - pos[a], dy = pos[b + 1] - pos[a + 1], dz = pos[b + 2] - pos[a + 2];
    const d = Math.hypot(dx, dy, dz);
    if (d < 1e-7) return;
    const diff = (d - rest) / d;
    if (pinA) {
      pos[b] -= dx * diff; pos[b + 1] -= dy * diff; pos[b + 2] -= dz * diff;
    } else if (pinB) {
      pos[a] += dx * diff; pos[a + 1] += dy * diff; pos[a + 2] += dz * diff;
    } else {
      const h = diff * 0.5;
      pos[a] += dx * h; pos[a + 1] += dy * h; pos[a + 2] += dz * h;
      pos[b] -= dx * h; pos[b + 1] -= dy * h; pos[b + 2] -= dz * h;
    }
  }

  update(dt, st, t) {
    this.root.updateMatrixWorld(true);
    this.rootInv = this.rootInv || new THREE.Matrix4();
    this.rootInv.copy(this.root.matrixWorld).invert();
    this._mInv.copy(this.tilt.matrixWorld).invert();
    const anchors = this._anchors || (this._anchors = new Float32Array(this.cols * 3));
    this.anchorsInto(anchors);
    if (!this.ready) this.seed(anchors);
    this.acc = Math.min(this.acc + dt, 0.1);
    const h = 1 / 60;
    let n = 0;
    while (this.acc >= h && n < 4) {
      this.step(h, st, anchors, t);
      this.acc -= h; n++;
    }
    if (!n) return;
    this.attr.needsUpdate = true;
    this.geo.computeVertexNormals();
  }
}

// ------------------------------------------------------------------ hero
export function createHero(gltf, opts = {}) {
  const root = new THREE.Group();     // world position + yaw (set by caller)
  const tilt = new THREE.Group();     // flight pitch / bank
  root.add(tilt);

  const model = gltf.scene;
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const s = (opts.height ?? 1.8) / (box.max.y - box.min.y);
  model.scale.setScalar(s);
  model.position.set(-(box.min.x + box.max.x) * 0.5 * s, -box.min.y * s, -(box.min.z + box.max.z) * 0.5 * s);
  tilt.add(model);

  const bones = {};
  model.traverse((o) => {
    if (o.isBone) bones[o.name.replace(/^mixamorig:?/, '')] = o;
    if (o.isMesh) {
      o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        if (opts.tint && m.map && /Body/i.test(m.name)) {
          m.color.setHex(opts.tint);
        }
        if (/Visor/i.test(m.name)) {
          m.emissive = new THREE.Color(0x3a1408);
          m.emissiveIntensity = 0.55;
          m.roughness = 0.25;
        }
      }
    }
  });

  const mixer = new THREE.AnimationMixer(model);
  const actions = {};
  for (const c of gltf.animations) actions[c.name] = mixer.clipAction(c);
  let cur = null;
  function play(name, fade = 0.22) {
    const next = actions[name];
    if (!next || next === cur) return;
    next.reset();
    next.setEffectiveWeight(1);
    next.play();
    if (cur) cur.crossFadeTo(next, fade, false);
    cur = next;
  }

  const cape = new Cape(root, tilt, {});

  const state = { flyW: 0, tilt: 0, roll: 0, anim: '', prevYaw: null };

  function update(dt, st) {
    const t = st.t || 0;
    const flyT = st.flying ? 1 : 0;
    state.flyW += (flyT - state.flyW) * (1 - Math.exp(-dt * 6.5));
    if (state.flyW < 0.003) state.flyW = 0;

    // ---- locomotion clip
    let name, ts;
    if (state.flyW > 0.5) {
      name = 'Idle'; ts = 1.15;
    } else if (!st.onGround) {
      name = st.speed > 1.6 ? 'Run' : 'Idle';
      ts = st.speed > 1.6 ? 0.8 : 1;
    } else if (st.speed < 0.35) {
      name = 'Idle'; ts = 1;
    } else if (st.speed < 5.8) {
      name = 'Walk'; ts = Math.min(1.9, Math.max(0.62, st.speed / 1.5));
    } else {
      name = 'Run'; ts = Math.min(2.05, Math.max(0.82, st.speed / 4.6));
    }
    play(name);
    if (cur) cur.setEffectiveTimeScale(ts);
    state.anim = name;
    mixer.update(dt);

    // ---- body tilt / bank
    let tiltTarget = 0, rollTarget = 0;
    if (st.flying) {
      const moveK = Math.min(1, st.speed / 10.5);
      tiltTarget = 0.34 + moveK * 0.98 - THREE.MathUtils.clamp(st.vy * 0.022, -0.22, 0.26);
      if (state.prevYaw !== null) {
        let dyaw = st.yaw - state.prevYaw;
        while (dyaw > Math.PI) dyaw -= Math.PI * 2;
        while (dyaw < -Math.PI) dyaw += Math.PI * 2;
        rollTarget = THREE.MathUtils.clamp((-dyaw / Math.max(dt, 1e-3)) * 0.14, -0.5, 0.5) * moveK;
      }
    }
    state.prevYaw = st.yaw;
    state.tilt += (tiltTarget - state.tilt) * (1 - Math.exp(-dt * 5.2));
    state.roll += (rollTarget - state.roll) * (1 - Math.exp(-dt * 4.2));
    tilt.rotation.set(state.tilt, 0, state.roll);

    // ---- superman flight pose (bone aim overrides on top of the Idle clip)
    if (state.flyW > 0.004) {
      root.updateMatrixWorld(true);
      tilt.getWorldQuaternion(_tiltQ);
      const w = state.flyW;
      const wob = Math.sin(t * 2.4), wob2 = Math.sin(t * 1.7 + 1.1);
      aimBone(bones.LeftArm, bones.LeftForeArm, -0.14 + wob * 0.015, 0.975, 0.12 + wob2 * 0.03, w);
      aimBone(bones.LeftForeArm, bones.LeftHand, -0.02, 0.995, 0.10 + wob * 0.035, w);
      aimBone(bones.RightArm, bones.RightForeArm, 0.14 - wob * 0.015, 0.975, 0.12 - wob2 * 0.03, w);
      aimBone(bones.RightForeArm, bones.RightHand, 0.02, 0.995, 0.10 - wob * 0.035, w);
      aimBone(bones.LeftUpLeg, bones.LeftLeg, -0.055, -0.99, 0.05 + wob2 * 0.045, w);
      aimBone(bones.LeftLeg, bones.LeftFoot, -0.02, -0.995, -0.04 + wob * 0.055, w);
      aimBone(bones.RightUpLeg, bones.RightLeg, 0.055, -0.99, 0.05 - wob2 * 0.045, w);
      aimBone(bones.RightLeg, bones.RightFoot, 0.02, -0.995, -0.04 - wob * 0.055, w);
      aimBone(bones.Neck, bones.Head, 0, 0.90, -0.42, w);
    }

    // ---- cape
    cape.update(dt, { fwd: st.fwd || 0, vy: st.vy || 0, flying: !!st.flying }, t);
  }

  return { root, tilt, model, bones, mixer, cape, state, update };
}
