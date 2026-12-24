import * as THREE from 'three';

// ------------------------------------------------------------------ helpers
const _bp = new THREE.Vector3(), _cp = new THREE.Vector3();
const _cur = new THREE.Vector3(), _tgt = new THREE.Vector3();
const _qd = new THREE.Quaternion(), _qp = new THREE.Quaternion(), _qpi = new THREE.Quaternion();
const _ql = new THREE.Quaternion(), _qi = new THREE.Quaternion();
const _tiltQ = new THREE.Quaternion();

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

// ------------------------------------------------------------------ hero
const PIVOT_Y = 0.95;   // flight tilt pivots around the chest, not the feet

export function createHero(gltf, opts = {}) {
  const root = new THREE.Group();     // world position + yaw (set by caller)
  const tilt = new THREE.Group();     // flight pitch / bank
  tilt.position.y = PIVOT_Y;
  root.add(tilt);

  const model = gltf.scene;
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const s = (opts.height ?? 1.8) / (box.max.y - box.min.y);
  model.scale.setScalar(s);
  model.position.set(-(box.min.x + box.max.x) * 0.5 * s, -box.min.y * s - PIVOT_Y, -(box.min.z + box.max.z) * 0.5 * s);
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
      tiltTarget = 0.52 + moveK * 0.78 - THREE.MathUtils.clamp(st.vy * 0.02, -0.2, 0.22);
      if (state.prevYaw !== null) {
        let dyaw = st.yaw - state.prevYaw;
        while (dyaw > Math.PI) dyaw -= Math.PI * 2;
        while (dyaw < -Math.PI) dyaw += Math.PI * 2;
        rollTarget = THREE.MathUtils.clamp((-dyaw / Math.max(dt, 1e-3)) * 0.14, -0.5, 0.5) * (0.35 + 0.65 * moveK);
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
      aimBone(bones.LeftArm, bones.LeftForeArm, -0.24 + wob * 0.015, 0.935, 0.26 + wob2 * 0.03, w);
      aimBone(bones.LeftForeArm, bones.LeftHand, -0.05, 0.99, 0.12 + wob * 0.035, w);
      aimBone(bones.RightArm, bones.RightForeArm, 0.24 - wob * 0.015, 0.935, 0.26 - wob2 * 0.03, w);
      aimBone(bones.RightForeArm, bones.RightHand, 0.05, 0.99, 0.12 - wob * 0.035, w);
      aimBone(bones.LeftUpLeg, bones.LeftLeg, -0.09, -0.985, 0.03 + wob2 * 0.045, w);
      aimBone(bones.LeftLeg, bones.LeftFoot, -0.03, -0.995, -0.04 + wob * 0.055, w);
      aimBone(bones.RightUpLeg, bones.RightLeg, 0.09, -0.985, 0.03 - wob2 * 0.045, w);
      aimBone(bones.RightLeg, bones.RightFoot, 0.03, -0.995, -0.04 - wob * 0.055, w);
      aimBone(bones.Neck, bones.Head, 0, 0.86, -0.50, w);
    }
  }

  return { root, tilt, model, bones, mixer, state, update };
}
