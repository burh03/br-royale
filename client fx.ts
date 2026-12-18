import * as THREE from 'three';

// Bullet impacts: dark holes stuck onto walls / trees / rocks / ground (one InstancedMesh = very cheap on phones)
// plus a little puff of dust, bark chips, blood or sparks.
// Server sends: [kind, x, y, z, nx, ny, nz]   kind: 0 ground · 1 wall · 2 tree · 3 rock · 4 player · 5 vehicle

const HOLE = [0x2a2016, 0x16130f, 0x24150a, 0x2c2e30];            // colour of the mark per surface
const PUFF = [0x9b8a68, 0xd2c9b4, 0x9c7b4a, 0xb8b8b8, 0xb01010, 0xffc040]; // colour of the particles
const COUNT = [5, 5, 6, 4, 7, 6];                                   // particles per hit

export function createFx(scene: THREE.Scene, camera: THREE.Camera, quality: string) {
  const MAX = quality === 'low' ? 30 : quality === 'medium' ? 90 : 220; // how many marks stay on the map
  const PN = quality === 'low' ? 60 : quality === 'medium' ? 150 : 300; // particle pool
  const lite = quality === 'low' ? 0.5 : 1;

  // bullet-hole texture: solid centre, soft rim, a few cracks (white; the per-instance colour tints it)
  const cv = document.createElement('canvas'); cv.width = cv.height = 64;
  const c = cv.getContext('2d')!;
  const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.2, 'rgba(255,255,255,1)'); g.addColorStop(0.3, 'rgba(255,255,255,0.55)');
  g.addColorStop(0.6, 'rgba(255,255,255,0.18)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g; c.fillRect(0, 0, 64, 64);
  c.strokeStyle = 'rgba(255,255,255,0.75)'; c.lineWidth = 1.3;
  for (let i = 0; i < 8; i++) {
    const a = Math.random() * 6.283, r0 = 8 + Math.random() * 4, r1 = 16 + Math.random() * 13;
    c.beginPath(); c.moveTo(32 + Math.cos(a) * r0, 32 + Math.sin(a) * r0); c.lineTo(32 + Math.cos(a + 0.15) * r1, 32 + Math.sin(a + 0.15) * r1); c.stroke();
  }
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;

  const decals = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
    MAX,
  );
  decals.frustumCulled = false;
  const zero = new THREE.Matrix4().makeScale(0, 0, 0), black = new THREE.Color(0);
  for (let i = 0; i < MAX; i++) { decals.setMatrixAt(i, zero); decals.setColorAt(i, black); }
  scene.add(decals);

  // particles
  const pp = new Float32Array(PN * 3).fill(-9999), pc = new Float32Array(PN * 3), pv = new Float32Array(PN * 3), pl = new Float32Array(PN);
  const pg = new THREE.BufferGeometry();
  pg.setAttribute('position', new THREE.BufferAttribute(pp, 3)); pg.setAttribute('color', new THREE.BufferAttribute(pc, 3));
  const pts = new THREE.Points(pg, new THREE.PointsMaterial({ size: 0.13, vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false, sizeAttenuation: true }));
  pts.frustumCulled = false; scene.add(pts);

  const P = new THREE.Vector3(), N = new THREE.Vector3(), S = new THREE.Vector3(), Z = new THREE.Vector3(0, 0, 1);
  const Q = new THREE.Quaternion(), Q2 = new THREE.Quaternion(), M = new THREE.Matrix4(), col = new THREE.Color();
  let di = 0, pi = 0, dirty = false, live = 0;

  function hit(h: number[]) {
    const [k, x, y, z, nx, ny, nz] = h;
    P.set(x, y, z);
    if (P.distanceToSquared(camera.position) > 200 * 200) return; // too far to matter
    N.set(nx, ny, nz).normalize();
    if (k < 4) {
      Q.setFromUnitVectors(Z, N); Q2.setFromAxisAngle(Z, Math.random() * 6.283); Q.multiply(Q2);
      const s = 0.18 + Math.random() * 0.1;
      M.compose(S.copy(P).addScaledVector(N, 0.02), Q, new THREE.Vector3(s, s, s));
      decals.setMatrixAt(di, M); decals.setColorAt(di, col.setHex(HOLE[k]));
      di = (di + 1) % MAX; dirty = true;
    }
    col.setHex(PUFF[k]);
    const n = Math.max(2, Math.round(COUNT[k] * lite));
    for (let i = 0; i < n; i++) {
      const j = pi; pi = (pi + 1) % PN; const sp = 1.2 + Math.random() * 2.6;
      pp[j * 3] = P.x + N.x * 0.05; pp[j * 3 + 1] = P.y + N.y * 0.05; pp[j * 3 + 2] = P.z + N.z * 0.05;
      pv[j * 3] = N.x * sp + (Math.random() - 0.5) * 1.6; pv[j * 3 + 1] = N.y * sp + Math.random() * 1.2 + 0.3; pv[j * 3 + 2] = N.z * sp + (Math.random() - 0.5) * 1.6;
      pl[j] = 0.25 + Math.random() * 0.35;
      pc[j * 3] = col.r; pc[j * 3 + 1] = col.g; pc[j * 3 + 2] = col.b;
    }
    live = PN; // keep the particle loop running until they all die
    (pg.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  }

  function update(dt: number) {
    if (dirty) { decals.instanceMatrix.needsUpdate = true; if (decals.instanceColor) decals.instanceColor.needsUpdate = true; dirty = false; }
    if (live <= 0) return;
    let any = 0;
    for (let j = 0; j < PN; j++) {
      if (pl[j] <= 0) continue;
      if ((pl[j] -= dt) <= 0) { pp[j * 3 + 1] = -9999; continue; }
      pv[j * 3 + 1] -= 7 * dt;
      pp[j * 3] += pv[j * 3] * dt; pp[j * 3 + 1] += pv[j * 3 + 1] * dt; pp[j * 3 + 2] += pv[j * 3 + 2] * dt;
      any++;
    }
    live = any;
    (pg.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  return { hit, update };
}
