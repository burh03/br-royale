import * as THREE from 'three';
import { Client, Room } from 'colyseus.js';
import { HALF, SLOTS, WEAPONS, EYE, walls, covers, heightAt, step, Body, Input, WeaponId } from '../shared/game';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.shadowMap.enabled = true;
document.body.prepend(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9ccbee);
scene.fog = new THREE.Fog(0x9ccbee, 120, 420);
const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 900);
const resize = () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); };
addEventListener('resize', resize); resize();
const sun = new THREE.DirectionalLight(0xfff0d0, 2);
sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, far: 300 });
scene.add(new THREE.HemisphereLight(0xcfe8ff, 0x55663a, 1.4), sun, sun.target);

const mat = (color: number) => new THREE.MeshLambertMaterial({ color });
function box(color: number, w: number, h: number, d: number, x: number, y: number, z: number, parent: THREE.Object3D = scene) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color));
  m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; parent.add(m); return m;
}
// terrain, water, buildings, roads, trees and rocks
const ground = new THREE.PlaneGeometry(HALF * 2, HALF * 2, 160, 160).rotateX(-Math.PI / 2);
const pos = ground.attributes.position, colors: number[] = [];
for (let i = 0; i < pos.count; i++) {
  const x = pos.getX(i), z = pos.getZ(i), y = heightAt(x, z);
  pos.setY(i, y);
  const road = Math.abs(x - z * 0.86) < 3 || Math.abs(x + z * 1.6) < 3;
  const c = new THREE.Color(y < 0.8 ? 0xd8c58a : road ? 0x6d665c : 0x5f9a45);
  colors.push(c.r, c.g, c.b);
}
ground.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
ground.computeVertexNormals();
const land = new THREE.Mesh(ground, new THREE.MeshLambertMaterial({ vertexColors: true }));
land.receiveShadow = true; scene.add(land);
const water = new THREE.Mesh(new THREE.PlaneGeometry(1600, 1600).rotateX(-Math.PI / 2), mat(0x2470a8));
water.position.y = -0.1; scene.add(water);
for (const w of walls) box(0xcdb99a, w.w, w.h, w.d, w.x, w.y + w.h / 2, w.z);
for (const c of covers) {
  const y = heightAt(c.x, c.z);
  if (c.rock) { const m = new THREE.Mesh(new THREE.DodecahedronGeometry(c.r), mat(0x85878a)); m.position.set(c.x, y + 0.4, c.z); m.castShadow = true; scene.add(m); }
  else {
    box(0x6b4a2b, 0.6, 4, 0.6, c.x, y + 2, c.z);
    const m = new THREE.Mesh(new THREE.ConeGeometry(2.2, 5, 8), mat(0x2f7a3e)); m.position.set(c.x, y + 6, c.z); m.castShadow = true; scene.add(m);
  }
}
const ring = (color: number, opacity: number, h: number) => {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, h, 96, 1, true), new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false }));
  scene.add(m); return m;
};
const blue = ring(0x2a7bff, 0.3, 120), white = ring(0xffffff, 0.5, 8);

function soldier(color: number) {
  const g = new THREE.Group();
  box(color, 0.6, 0.7, 0.35, 0, 1.05, 0, g); box(0xe0b48a, 0.32, 0.32, 0.32, 0, 1.6, 0, g);
  box(0x2b3a2b, 0.22, 0.7, 0.24, -0.16, 0.35, 0, g); box(0x2b3a2b, 0.22, 0.7, 0.24, 0.16, 0.35, 0, g);
  box(0x222222, 0.1, 0.14, 0.9, -0.25, 1.2, 0.45, g);
  scene.add(g); return g;
}
const meshes = new Map<string, THREE.Group>();
const tracers: { m: THREE.Mesh; v: THREE.Vector3; life: number }[] = [];
const keys: Record<string, boolean> = {};
const stick = { x: 0, y: 0 };
let yaw = 0, pitch = 0, ads = false, firing = false, stance = 0, seq = 0, spectate = '', room: Room;
const me: Body = { x: 0, y: 0, z: 0, vy: 0 };
let pending: Input[] = [];

function feed(text: string) {
  const d = document.createElement('div'); d.textContent = text; $('#feed').prepend(d); setTimeout(() => d.remove(), 5000);
}
async function connect() {
  const prod = (import.meta as any).env?.PROD;
  const url = prod ? `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}` : `ws://${location.hostname}:2567`;
  room = await new Client(url).joinOrCreate('battle', { name: 'You' });
  room.onMessage('kill', feed);
  room.onMessage('hit', () => { $('#cross').style.color = 'red'; setTimeout(() => ($('#cross').style.color = ''), 120); });
  room.onMessage('shot', b => {
    const m = box(0xffe066, 0.04, 0.04, 2, b.x, b.y, b.z);
    const v = new THREE.Vector3(b.vx, b.vy, b.vz); m.lookAt(m.position.clone().add(v));
    tracers.push({ m, v, life: 0.5 });
  });
  room.onMessage('stats', s => {
    const won = (room.state as any).players.get(room.sessionId)?.alive;
    $('#title').textContent = won ? 'Winner Winner Chicken Dinner!' : 'Eliminated';
    $('#info').textContent = `Kills ${s.kills} · Damage ${s.damage} · Survived ${s.time}s`;
    $('#start').textContent = 'Play again'; $('#menu').hidden = false; document.exitPointerLock?.();
  });
  room.onStateChange((s: any) => { // reconcile: take the server position, then replay unconfirmed inputs
    const p = s.players.get(room.sessionId);
    if (!p) return;
    Object.assign(me, { x: p.x, y: p.y, z: p.z, vy: p.vy });
    pending = pending.filter(i => i.seq > p.seq);
    pending.forEach(i => step(me, i));
  });
  $<HTMLInputElement>('#fill').onchange = e => room.send('fill', (e.target as HTMLInputElement).checked);
}
connect().catch(() => ($('#info').textContent = 'Cannot reach the game server. Is it running?'));

// controls
const touchBox = $<HTMLInputElement>('#usetouch');
touchBox.checked = matchMedia('(pointer: coarse)').matches;
$('#touch').hidden = !touchBox.checked;
touchBox.onchange = () => ($('#touch').hidden = !touchBox.checked);
const play = () => { $('#menu').hidden = true; if (!touchBox.checked) renderer.domElement.requestPointerLock?.(); };
$('#resume').onclick = play;
$('#start').onclick = () => {
  if ($('#start').textContent === 'Play again') return location.reload();
  room?.send('start'); play();
};
const press = (k: string) => {
  if (k === 'reload') room?.send('reload');
  if (k === 'swap') { room?.send('swap'); ads = false; }
  if (k === 'ads') ads = !ads;
  if (k === 'crouch') stance = stance === 1 ? 0 : 1;
  if (k === 'prone') stance = stance === 2 ? 0 : 2;
};
addEventListener('keydown', e => {
  keys[e.code] = true;
  if (e.repeat) return;
  const action = ({ KeyR: 'reload', Digit1: 'swap', Digit2: 'swap', KeyC: 'crouch', KeyZ: 'prone' } as any)[e.code];
  if (action) press(action);
  if (e.code === 'KeyM') $('#map').classList.toggle('big');
  if (e.code === 'Escape') $('#menu').hidden = false;
});
addEventListener('keyup', e => (keys[e.code] = false));
addEventListener('blur', () => { firing = false; for (const k in keys) keys[k] = false; });
addEventListener('contextmenu', e => e.preventDefault());
const look = (dx: number, dy: number) => {
  const k = ads ? 0.0012 : 0.004;
  yaw -= dx * k; pitch = Math.max(-1.2, Math.min(1.2, pitch - dy * k));
};
const drags = new Map<number, { x: number; y: number }>();
const drag = (e: PointerEvent) => { drags.set(e.pointerId, { x: e.clientX, y: e.clientY }); (e.target as HTMLElement).setPointerCapture(e.pointerId); };
renderer.domElement.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'mouse') return drag(e);
  if (!document.pointerLockElement) return play();
  if (e.button === 0) firing = true;
  if (e.button === 2) press('ads');
});
addEventListener('mousemove', e => { if (document.pointerLockElement) look(e.movementX, e.movementY); });
addEventListener('pointermove', e => {
  const d = drags.get(e.pointerId);
  if (d) { look(e.clientX - d.x, e.clientY - d.y); d.x = e.clientX; d.y = e.clientY; }
});
const end = (e: PointerEvent) => { drags.delete(e.pointerId); if (e.pointerType === 'mouse' && e.button === 0) firing = false; };
addEventListener('pointerup', end); addEventListener('pointercancel', end);
document.querySelectorAll<HTMLElement>('.t').forEach(b => {
  const k = b.dataset.k!;
  b.onpointerdown = e => { if (k === 'fire') { firing = true; drag(e); } else if (k === 'jump') { keys.Space = true; b.setPointerCapture(e.pointerId); } else press(k); };
  b.onlostpointercapture = () => { if (k === 'fire') firing = false; if (k === 'jump') keys.Space = false; };
});
const pad = $('#stick');
let padId = -1;
const padMove = (e: PointerEvent) => {
  if (e.pointerId !== padId) return;
  const r = pad.getBoundingClientRect();
  stick.x = Math.max(-1, Math.min(1, (e.clientX - r.left - 60) / 45)); stick.y = Math.max(-1, Math.min(1, (e.clientY - r.top - 60) / 45));
};
pad.onpointerdown = e => { padId = e.pointerId; pad.setPointerCapture(padId); padMove(e); };
pad.onpointermove = padMove;
pad.onlostpointercapture = () => { padId = -1; stick.x = stick.y = 0; };

const map = $<HTMLCanvasElement>('#map').getContext('2d')!;
function hud(s: any, p: any) {
  const alive = [...s.players.values()].filter((o: any) => o.alive).length;
  const dirs = ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW'];
  const heading = ((Math.round(yaw / (Math.PI / 4)) % 8) + 8) % 8;
  $('#top').textContent = `${dirs[heading]} · Alive ${alive}` + (p && !p.alive ? ` · Spectating ${s.players.get(spectate)?.name ?? ''}` : '');
  if (s.phase === 'lobby') $('#info').textContent = `${s.players.size}/${SLOTS} players · starts in ${Math.ceil(s.countdown)}s`;
  $('#ammo').textContent = p ? `${WEAPONS[p.weapon as WeaponId].name}  ${p.reloading ? 'reloading…' : p.ammo} / ∞  ·  Kills ${p.kills}` : '';
  ($('#hp i') as HTMLElement).style.width = `${p?.hp ?? 0}%`;
  const at = (v: number) => (v + HALF) / 2;
  map.clearRect(0, 0, 200, 200);
  map.fillStyle = '#5f9a45'; map.beginPath(); map.arc(100, 100, 83, 0, 7); map.fill();
  map.fillStyle = '#cdb99a'; for (const w of walls) map.fillRect(at(w.x) - 1, at(w.z) - 1, 3, 3);
  for (const [x, z, r, c] of [[s.zx, s.zz, s.zr, '#2a7bff'], [s.nx, s.nz, s.nr, '#fff']]) {
    map.strokeStyle = c as string; map.lineWidth = 2; map.beginPath(); map.arc(at(x as number), at(z as number), (r as number) / 2, 0, 7); map.stroke();
  }
  map.fillStyle = '#ff0'; map.fillRect(at(me.x) - 3, at(me.z) - 3, 6, 6);
}

const clock = new THREE.Clock();
let sendT = 0;
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05), s = room?.state as any;
  const p = s?.players?.get(room.sessionId);
  if (p) {
    if (s.phase === 'play' && p.alive) {
      const axis = (a: string, b: string) => (keys[a] ? 1 : 0) - (keys[b] ? 1 : 0);
      const input: Input = {
        seq: ++seq, dt, yaw, stance, jump: !!keys.Space,
        mx: axis('KeyD', 'KeyA') + stick.x, mz: axis('KeyW', 'KeyS') - stick.y,
        sprint: !!keys.ShiftLeft || stick.y < -0.95,
      };
      step(me, input); pending.push(input); room.send('input', input);
    }
    let view: any = me, vYaw = yaw;
    if (!p.alive) { // spectate someone who is still alive
      ads = false;
      if (!s.players.get(spectate)?.alive) spectate = [...s.players.entries()].find(([, o]: any) => o.alive)?.[0] ?? '';
      const o = s.players.get(spectate);
      if (o) { view = o; vYaw = o.yaw; }
    }
    s.players.forEach((o: any, id: string) => {
      let g = meshes.get(id);
      if (!g) { g = soldier(id === room.sessionId ? 0x3b6ea5 : 0xa0522d); meshes.set(id, g); g.position.set(o.x, o.y, o.z); }
      const mine = id === room.sessionId;
      g.visible = o.alive && !(mine && ads);
      g.position.lerp(new THREE.Vector3(mine ? me.x : o.x, mine ? me.y : o.y, mine ? me.z : o.z), mine ? 1 : Math.min(1, dt * 15));
      g.rotation.y = mine ? yaw : o.yaw;
      const st = mine ? stance : o.stance;
      g.scale.y = st === 1 ? 0.7 : 1; g.rotation.x = st === 2 ? Math.PI / 2 : 0;
    });
    meshes.forEach((g, id) => { if (!s.players.has(id)) { scene.remove(g); meshes.delete(id); } });

    const dir = new THREE.Vector3(Math.sin(vYaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(vYaw) * Math.cos(pitch));
    const eye = new THREE.Vector3(view.x, view.y + EYE[p.alive ? stance : 0], view.z);
    if (ads && p.alive) camera.position.copy(eye);
    else {
      camera.position.copy(eye).addScaledVector(dir, -3.5).add(new THREE.Vector3(-Math.cos(vYaw) * 0.8, 0.5, Math.sin(vYaw) * 0.8));
      camera.position.y = Math.max(camera.position.y, heightAt(camera.position.x, camera.position.z) + 0.3);
    }
    const aim = camera.position.clone().addScaledVector(dir, 80);
    camera.lookAt(aim);
    const fov = ads ? (p.weapon === 'kar98k' ? 22 : 45) : 70;
    if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
    if (firing && p.alive && (sendT -= dt) <= 0 && s.phase === 'play') {
      const shot = aim.sub(eye).normalize();
      room.send('fire', { x: shot.x, y: shot.y, z: shot.z });
      sendT = WEAPONS[p.weapon as WeaponId].rate;
      pitch += p.weapon === 'm416' ? 0.004 : 0.02; // recoil
    }
    if (!firing) sendT = 0;
    blue.position.set(s.zx, 20, s.zz); blue.scale.set(s.zr, 1, s.zr);
    white.position.set(s.nx, heightAt(s.nx, s.nz), s.nz); white.scale.set(s.nr, 1, s.nr);
    sun.position.set(view.x + 60, 100, view.z + 30); sun.target.position.set(view.x, 0, view.z);
    hud(s, p);
  }
  for (let i = tracers.length - 1; i >= 0; i--) {
    const t = tracers[i];
    t.m.position.addScaledVector(t.v, dt);
    if ((t.life -= dt) <= 0) { scene.remove(t.m); t.m.geometry.dispose(); tracers.splice(i, 1); }
  }
  renderer.render(scene, camera);
});
