import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Client, Room } from 'colyseus.js';
import {
  HALF, SLOTS, WEAPONS, VEHICLES, LOOT_NAMES, EYE, walls, covers, buildings, towns, roads, peaks,
  heightAt, isRoad, step, Body, Input, WeaponId, SCOPES, SCOPE_IDS, ScopeId, scopeList, fovFor,
} from '../shared/game';
import { createFx } from './fx';
import { createComms } from './comms';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;

// ---------- graphics quality (saved on this device) ----------
const coarse = matchMedia('(pointer: coarse)').matches;
let quality = coarse ? 'medium' : 'high';
try { const q = localStorage.getItem('quality'); if (q === 'low' || q === 'medium' || q === 'high') quality = q; } catch {}
const cfg = ({
  low:    { dpr: 1,   shadow: 0,    grass: 0,     bush: 0,   seg: 110, aa: false },
  medium: { dpr: 1.5, shadow: 1024, grass: 9000,  bush: 300, seg: 190, aa: false },
  high:   { dpr: 2,   shadow: 2048, grass: 22000, bush: 650, seg: 280, aa: true },
} as any)[quality];
const qSel = $<HTMLSelectElement>('#quality');
qSel.value = quality;
qSel.onchange = () => { try { localStorage.setItem('quality', qSel.value); } catch {} location.reload(); };

const renderer = new THREE.WebGLRenderer({ antialias: cfg.aa, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, cfg.dpr));
renderer.shadowMap.enabled = cfg.shadow > 0;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
document.body.prepend(renderer.domElement);
const HORIZON = 0xbcd9ee;
const scene = new THREE.Scene();
scene.background = new THREE.Color(HORIZON);
scene.fog = new THREE.Fog(HORIZON, 160, 560);
const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 900);
const resize = () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); };
addEventListener('resize', resize); resize();
const sunDir = new THREE.Vector3(60, 100, 30).normalize();
const sun = new THREE.DirectionalLight(0xfff1d6, 2.4);
if (cfg.shadow) {
  sun.castShadow = true; sun.shadow.mapSize.set(cfg.shadow, cfg.shadow); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.05;
  Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, far: 300 });
}
scene.add(new THREE.HemisphereLight(0xcfe8ff, 0x55663a, 1.3), sun, sun.target);

// bullet marks + voice/text chat (see fx.ts and comms.ts)
const fx = createFx(scene, camera, quality);
let comms: ReturnType<typeof createComms> | undefined;

// ---------- player name (saved on this device) ----------
const nameBox = $<HTMLInputElement>('#name');
try { nameBox.value = localStorage.getItem('name') || ''; } catch {}
const cleanName = () => nameBox.value.replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 12) || 'Player';

// ---------- sound (all generated in the browser, no audio files) ----------
let actx: AudioContext | null = null, master: GainNode, noiseBuf: AudioBuffer, lastHurt = 0, soundOn = true;
let eng: { o: OscillatorNode; g: GainNode } | null = null;
const soundBox = $<HTMLInputElement>('#sound');
try { soundOn = localStorage.getItem('sound') !== 'off'; } catch {}
soundBox.checked = soundOn;
soundBox.onchange = () => {
  soundOn = soundBox.checked;
  try { localStorage.setItem('sound', soundOn ? 'on' : 'off'); } catch {}
  if (master) master.gain.value = soundOn ? 0.7 : 0;
};
function initAudio() {
  if (actx) { if (actx.state === 'suspended') actx.resume(); return; }
  const AC = window.AudioContext || (window as any).webkitAudioContext;
  if (!AC) return;
  const c = (actx = new AC());
  master = c.createGain(); master.gain.value = soundOn ? 0.7 : 0;
  const comp = c.createDynamicsCompressor(); master.connect(comp); comp.connect(c.destination);
  noiseBuf = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
  const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const w = c.createBufferSource(); w.buffer = noiseBuf; w.loop = true; // wind
  const wf = c.createBiquadFilter(); wf.type = 'bandpass'; wf.frequency.value = 450; wf.Q.value = 0.4;
  const wg = c.createGain(); wg.gain.value = 0.06;
  const lfo = c.createOscillator(), lg = c.createGain(); lfo.frequency.value = 0.13; lg.gain.value = 0.035; lfo.connect(lg); lg.connect(wg.gain);
  w.connect(wf); wf.connect(wg); wg.connect(master); w.start(); lfo.start();
}
['pointerdown', 'keydown', 'touchend'].forEach(e => addEventListener(e, initAudio));
function out(vol: number, pan = 0, lp = 0): AudioNode {
  const c = actx!, head = c.createGain(); head.gain.value = vol; let tail: AudioNode = head;
  if (lp) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lp; tail.connect(f); tail = f; }
  if (pan && c.createStereoPanner) { const p = c.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan)); tail.connect(p); tail = p; }
  tail.connect(master); return head;
}
function burst(dest: AudioNode, t: number, dur: number, type: BiquadFilterType, freq: number, q: number, vol: number) {
  const c = actx!, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
  s.buffer = noiseBuf; f.type = type; f.frequency.value = freq; f.Q.value = q;
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  s.connect(f); f.connect(g); g.connect(dest); s.start(t, Math.random() * 1.4, dur + 0.02);
}
function tone(dest: AudioNode, t: number, dur: number, f0: number, f1: number, vol: number, type: OscillatorType = 'sine') {
  const c = actx!, o = c.createOscillator(), g = c.createGain(); o.type = type;
  o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g); g.connect(dest); o.start(t); o.stop(t + dur + 0.02);
}
const _v = new THREE.Vector3(), _f = new THREE.Vector3();
function spatial(x: number, y: number, z: number) { // distance and left/right position relative to the camera
  _v.set(x, y, z).sub(camera.position); const d = _v.length(); camera.getWorldDirection(_f);
  const rx = -_f.z, rz = _f.x, rl = Math.hypot(rx, rz) || 1, hl = Math.hypot(_v.x, _v.z) || 1;
  return { d, pan: d < 2 ? 0 : (_v.x * rx + _v.z * rz) / (rl * hl) };
}
const near = (d: number) => 1 / (1 + Math.pow(d / 22, 1.4));
const sfx = {
  ready: () => !!actx && soundOn,
  shot(w: string, x: number, y: number, z: number, mine: boolean) {
    if (!sfx.ready()) return;
    const { d, pan } = mine ? { d: 0, pan: 0 } : spatial(x, y, z), vol = mine ? 0.9 : near(d);
    if (vol < 0.02) return;
    const o = out(vol, pan, mine ? 0 : 9000 / (1 + d / 30)), t = actx!.currentTime;
    if (w === 'kar98k' || w === 'dmr') { burst(o, t, 0.2, 'bandpass', 1800, 0.6, 1.3); burst(o, t, 0.55, 'lowpass', 500, 0.7, 1.1); tone(o, t, 0.3, 95, 28, 1.4); burst(o, t + 0.12, 0.5, 'lowpass', 380, 0.7, 0.35); }
    else if (w === 'shotgun') { burst(o, t, 0.12, 'bandpass', 1400, 0.5, 1.5); burst(o, t, 0.35, 'lowpass', 600, 0.6, 1.3); tone(o, t, 0.25, 110, 30, 1.5); }
    else if (w === 'pistol') { burst(o, t, 0.06, 'bandpass', 3000, 0.8, 0.8); tone(o, t, 0.08, 200, 70, 0.6); }
    else if (w === 'akm') { burst(o, t, 0.1, 'bandpass', 2000, 0.6, 1.1); burst(o, t, 0.24, 'lowpass', 800, 0.7, 0.9); tone(o, t, 0.14, 130, 40, 1); }
    else { burst(o, t, 0.09, 'bandpass', 2600, 0.7, 1); burst(o, t, 0.2, 'lowpass', 900, 0.7, 0.8); tone(o, t, 0.12, 150, 45, 0.9); }
  },
  step(vol: number, pan = 0, d = 0) {
    if (!sfx.ready()) return;
    const v = vol * near(d); if (v < 0.02) return;
    const o = out(v, pan, 1200), t = actx!.currentTime;
    burst(o, t, 0.09, 'lowpass', 380, 0.8, 0.7); tone(o, t, 0.07, 95, 50, 0.35);
  },
  reload(done: boolean) {
    if (!sfx.ready()) return;
    const o = out(0.5), t = actx!.currentTime;
    if (!done) { burst(o, t, 0.05, 'highpass', 1800, 1, 0.8); burst(o, t + 0.35, 0.06, 'bandpass', 1200, 2, 0.9); }
    else { burst(o, t, 0.06, 'bandpass', 900, 2, 1); burst(o, t + 0.09, 0.05, 'highpass', 2500, 1, 0.8); }
  },
  hitmarker() { if (!sfx.ready()) return; const o = out(0.35), t = actx!.currentTime; tone(o, t, 0.07, 1900, 1300, 0.8, 'square'); },
  impact(k: number, x: number, y: number, z: number) { // bullet hitting a wall / tree / ground / player / car near you
    if (!sfx.ready()) return;
    const { d, pan } = spatial(x, y, z); if (d > 40) return;
    const v = 0.5 * near(d); if (v < 0.04) return;
    const o = out(v, pan, 6000), t = actx!.currentTime;
    if (k === 5) burst(o, t, 0.07, 'bandpass', 3200, 2, 0.8);
    else if (k === 4) burst(o, t, 0.08, 'lowpass', 500, 0.8, 0.9);
    else burst(o, t, 0.05, 'bandpass', k === 2 ? 900 : 1800, 1, 0.8);
  },
  hurt() {
    if (!sfx.ready() || actx!.currentTime - lastHurt < 0.25) return; lastHurt = actx!.currentTime;
    const o = out(0.8), t = actx!.currentTime; tone(o, t, 0.22, 140, 55, 1); burst(o, t, 0.15, 'lowpass', 700, 0.7, 0.7);
  },
  zone() { if (!sfx.ready()) return; const o = out(0.22), t = actx!.currentTime; tone(o, t, 0.12, 880, 880, 0.6, 'triangle'); tone(o, t + 0.17, 0.12, 880, 880, 0.6, 'triangle'); },
  pickup() { if (!sfx.ready()) return; const o = out(0.3), t = actx!.currentTime; tone(o, t, 0.08, 600, 900, 0.7, 'triangle'); tone(o, t + 0.07, 0.1, 900, 1200, 0.7, 'triangle'); },
  boom(d: number) {
    if (!sfx.ready()) return;
    const v = Math.min(1.4, 2.5 * near(d)); if (v < 0.03) return;
    const o = out(v, 0, 1500), t = actx!.currentTime;
    burst(o, t, 0.9, 'lowpass', 500, 0.6, 1.5); tone(o, t, 0.8, 70, 18, 1.8); burst(o, t, 0.2, 'bandpass', 1500, 0.5, 1);
  },
  engine(speed: number, vol: number) { // one engine loop, driven by the loudest nearby vehicle
    if (!sfx.ready()) return;
    if (!eng) {
      const c = actx!, o = c.createOscillator(), g = c.createGain(), f = c.createBiquadFilter();
      o.type = 'sawtooth'; f.type = 'lowpass'; f.frequency.value = 420; g.gain.value = 0;
      o.connect(f); f.connect(g); g.connect(master); o.start(); eng = { o, g };
    }
    const t = actx!.currentTime;
    eng.o.frequency.setTargetAtTime(38 + Math.abs(speed) * 3.4, t, 0.1);
    eng.g.gain.setTargetAtTime(vol, t, 0.1);
  },
  whiz(pan: number) {
    if (!sfx.ready()) return;
    const c = actx!, t = c.currentTime, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(), o = out(0.6, pan);
    s.buffer = noiseBuf; f.type = 'bandpass'; f.Q.value = 4; f.frequency.setValueAtTime(4200, t); f.frequency.exponentialRampToValueAtTime(1400, t + 0.16);
    g.gain.setValueAtTime(0.9, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    s.connect(f); f.connect(g); g.connect(o); s.start(t, Math.random() * 1.4, 0.2);
  },
  result(win: boolean) {
    if (!sfx.ready()) return;
    const o = out(0.5), t = actx!.currentTime;
    if (win) [523, 659, 784, 1047].forEach((f, i) => tone(o, t + i * 0.14, 0.4, f, f, 0.5, 'triangle'));
    else { tone(o, t, 0.9, 330, 110, 0.6, 'sawtooth'); }
  },
};

// ---------- helpers ----------
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const shadows = cfg.shadow > 0;
const matCache = new Map<number, THREE.MeshLambertMaterial>();
const mat = (color: number) => { let m = matCache.get(color); if (!m) { m = new THREE.MeshLambertMaterial({ color }); matCache.set(color, m); } return m; };
function box(material: THREE.Material | number, w: number, h: number, d: number, x: number, y: number, z: number, parent: THREE.Object3D = scene, cast = true) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), typeof material === 'number' ? mat(material) : material);
  m.position.set(x, y, z); m.castShadow = cast && shadows; m.receiveShadow = shadows; parent.add(m); return m;
}
function paint(g: THREE.BufferGeometry, hex: number) {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function canvasTex(size: number, draw: (c: CanvasRenderingContext2D, s: number) => void) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  draw(cv.getContext('2d')!, size);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}
const wrapped = (s: number, f: (ox: number, oy: number) => void) => { for (const ox of [0, -s]) for (const oy of [0, -s]) f(ox, oy); };
const lootName = (k: string) => (k in WEAPONS ? WEAPONS[k as WeaponId].name : LOOT_NAMES[k] ?? k);

// ---------- procedural textures ----------
const grassTex = canvasTex(256, (c, s) => {
  c.fillStyle = '#d4d4d4'; c.fillRect(0, 0, s, s);
  for (let i = 0; i < 2600; i++) {
    const x = Math.random() * s, y = Math.random() * s, v = 150 + Math.random() * 105 | 0;
    c.strokeStyle = `rgba(${v},${v},${v},0.55)`; c.lineWidth = 1 + Math.random() * 1.5;
    const dx = (Math.random() - 0.5) * 5, dy = -3 - Math.random() * 6;
    wrapped(s, (ox, oy) => { c.beginPath(); c.moveTo(x + ox, y + oy); c.lineTo(x + ox + dx, y + oy + dy); c.stroke(); });
  }
});
grassTex.repeat.set(190, 190);
const plasterTex = canvasTex(128, (c, s) => {
  c.fillStyle = '#e8e8e8'; c.fillRect(0, 0, s, s);
  for (let i = 0; i < 700; i++) { const v = 190 + Math.random() * 65 | 0; c.fillStyle = `rgba(${v},${v},${v},0.5)`; c.fillRect(Math.random() * s, Math.random() * s, 1 + Math.random() * 3, 1 + Math.random() * 3); }
  c.fillStyle = 'rgba(0,0,0,0.07)'; for (let y = 0; y < s; y += 16) c.fillRect(0, y, s, 1.5);
});
const roofTex = canvasTex(128, (c, s) => {
  c.fillStyle = '#e4e4e4'; c.fillRect(0, 0, s, s);
  c.fillStyle = 'rgba(0,0,0,0.22)';
  for (let y = 0; y < s; y += 16) { c.fillRect(0, y, s, 2); for (let x = (y / 16) % 2 ? 0 : 8; x < s; x += 16) c.fillRect(x, y, 1.5, 16); }
});
roofTex.repeat.set(5, 2);
const waterTex = canvasTex(128, (c, s) => {
  c.fillStyle = '#ffffff'; c.fillRect(0, 0, s, s);
  for (let i = 0; i < 160; i++) {
    const x = Math.random() * s, y = Math.random() * s, v = 205 + Math.random() * 50 | 0;
    c.strokeStyle = `rgba(${v},${v},255,0.5)`; c.lineWidth = 1;
    wrapped(s, (ox, oy) => { c.beginPath(); c.moveTo(x + ox, y + oy); c.quadraticCurveTo(x + ox + 6, y + oy - 3, x + ox + 14, y + oy); c.stroke(); });
  }
});
waterTex.repeat.set(160, 160);

// ---------- buildings ----------
const nearBuilding = (x: number, z: number, r: number) => buildings.some(b => Math.abs(x - b.x) < b.w / 2 + r && Math.abs(z - b.z) < b.d / 2 + r);

// ---------- terrain ----------
const wob = (x: number, z: number) => Math.sin(x * 0.11 + Math.sin(z * 0.07) * 2) * 0.5 + Math.sin(z * 0.17 - x * 0.05) * 0.3 + Math.sin((x + z) * 0.31) * 0.2;
const ground = new THREE.PlaneGeometry(HALF * 2, HALF * 2, cfg.seg, cfg.seg).rotateX(-Math.PI / 2);
const pos = ground.attributes.position, colors: number[] = [];
const cA = new THREE.Color(0x4a8236), cB = new THREE.Color(0x7eab4e), cDry = new THREE.Color(0xa09c55);
const cSand = new THREE.Color(0xdac98e), cRock = new THREE.Color(0x837c6e), cRoad = new THREE.Color(0x8e8372), cDirt = new THREE.Color(0xa08a62), cSnow = new THREE.Color(0xf2f5f8);
for (let i = 0; i < pos.count; i++) {
  const x = pos.getX(i), z = pos.getZ(i), y = heightAt(x, z);
  pos.setY(i, y);
  const slope = Math.hypot(heightAt(x + 2, z) - y, heightAt(x, z + 2) - y) / 2;
  const col = cA.clone().lerp(cB, wob(x, z) * 0.5 + 0.5);
  col.lerp(cDry, Math.max(0, wob(x * 2.3 + 9, z * 2.1 - 4) * 0.5 + 0.5 - 0.6) * 1.6);
  if (y > 22) col.lerp(cRock, Math.min(1, (y - 22) / 12)); // bare rock on the mountains…
  if (y > 40) col.lerp(cSnow, Math.min(1, (y - 40) / 8));  // …and snow caps
  if (slope > 0.5) col.lerp(cRock, Math.min(1, (slope - 0.5) * 2.5));
  if (y > 0.8 && isRoad(x, z)) col.lerp(cRoad, 0.85);
  if (nearBuilding(x, z, 4)) col.lerp(cDirt, 0.7);
  if (y < 1.5) col.lerp(cSand, Math.min(1, (1.5 - y) / 0.8));
  colors.push(col.r, col.g, col.b);
}
ground.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
ground.computeVertexNormals();
const land = new THREE.Mesh(ground, new THREE.MeshLambertMaterial({ vertexColors: true, map: grassTex }));
land.receiveShadow = shadows; scene.add(land);
const water = new THREE.Mesh(new THREE.PlaneGeometry(1800, 1800).rotateX(-Math.PI / 2),
  new THREE.MeshPhongMaterial({ color: 0x2b86bd, map: waterTex, transparent: true, opacity: 0.88, specular: 0xffffff, shininess: 90 }));
water.position.y = -0.1; scene.add(water);

// ---------- sky, sun, clouds ----------
const skyGeo = new THREE.SphereGeometry(700, 32, 16), sc: number[] = [];
const top = new THREE.Color(0x2f78d0), hor = new THREE.Color(HORIZON);
for (let i = 0; i < skyGeo.attributes.position.count; i++) {
  const t = Math.pow(Math.max(0, skyGeo.attributes.position.getY(i) / 700), 0.6), c = hor.clone().lerp(top, t);
  sc.push(c.r, c.g, c.b);
}
skyGeo.setAttribute('color', new THREE.Float32BufferAttribute(sc, 3));
const sky = new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false, toneMapped: false }));
sky.renderOrder = -2; scene.add(sky);
const glowTex = canvasTex(128, (c, s) => {
  const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.18, 'rgba(255,248,220,0.95)'); g.addColorStop(0.4, 'rgba(255,230,170,0.25)'); g.addColorStop(1, 'rgba(255,220,150,0)');
  c.fillStyle = g; c.fillRect(0, 0, s, s);
});
const sunSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, fog: false, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
sunSprite.scale.set(240, 240, 1); sunSprite.renderOrder = -1; scene.add(sunSprite);
const cloudTex = canvasTex(128, (c, s) => {
  for (let i = 0; i < 26; i++) {
    const x = s * (0.2 + Math.random() * 0.6), y = s * (0.4 + Math.random() * 0.2), r = s * (0.1 + Math.random() * 0.14);
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(255,255,255,0.55)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g; c.fillRect(0, 0, s, s);
  }
});
const clouds: THREE.Sprite[] = [];
for (let i = 0; i < 18; i++) {
  const c = new THREE.Sprite(new THREE.SpriteMaterial({ map: cloudTex, fog: false, depthWrite: false, transparent: true, opacity: rand(0.55, 0.9), toneMapped: false }));
  const w = rand(130, 260); c.scale.set(w, w * 0.4, 1); c.position.set(rand(-500, 500), rand(150, 240), rand(-500, 500));
  scene.add(c); clouds.push(c);
}

// ---------- buildings: textured walls, gable roofs, doors, windows (any size) ----------
const wallMats = [0xcdb99a, 0xd9d2c3, 0xbfae8e].map(c => new THREE.MeshLambertMaterial({ color: c, map: plasterTex, side: THREE.DoubleSide }));
const roofMat = new THREE.MeshLambertMaterial({ color: 0xa5503c, map: roofTex, side: THREE.DoubleSide });
const woodMat = mat(0x5b4636);
const glassMat = new THREE.MeshBasicMaterial({ color: 0x9fd0ff, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false });
walls.forEach(w => box(wallMats[w.b % 3], w.w, w.h, w.d, w.x, w.y + w.h / 2, w.z));
const roofs: { g: THREE.Group; x: number; z: number; hw: number; hd: number }[] = [];
buildings.forEach((b, i) => {
  const wm = wallMats[i % 3], g = new THREE.Group(), hw = b.w / 2, hd = b.d / 2;
  g.position.set(b.x, b.y + 4.7, b.z);
  const proj = hd + 0.7, plankD = proj / Math.cos(0.42), off = (proj - 0.4) / 2, rise = Math.tan(0.42) * off;
  for (const s of [1, -1]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(b.w + 1.2, 0.22, plankD), roofMat);
    m.position.set(0, rise, s * off); m.rotation.x = s * 0.42; m.castShadow = shadows; m.receiveShadow = shadows; g.add(m);
  }
  const tri = new THREE.Shape(); tri.moveTo(-hd - 0.2, 0); tri.lineTo(hd + 0.2, 0); tri.lineTo(0, Math.tan(0.42) * hd * 1.1);
  for (const sx of [hw, -hw]) { const t = new THREE.Mesh(new THREE.ShapeGeometry(tri).rotateY(Math.PI / 2), wm); t.position.x = sx; g.add(t); }
  scene.add(g); roofs.push({ g, x: b.x, z: b.z, hw, hd });
  for (const sx of [-1.65, 1.65]) box(woodMat, 0.25, 3.7, 0.45, b.x + sx, b.y + 1.85, b.z + hd);
  box(woodMat, 3.55, 1.0, 0.45, b.x, b.y + 4.2, b.z + hd);
  const gl = new THREE.Mesh(new THREE.PlaneGeometry(4, 1.3).rotateY(Math.PI / 2), glassMat); gl.position.set(b.x + hw, b.y + 3.05, b.z); scene.add(gl);
});

// ---------- trees, rocks, bushes and grass (instanced = fast) ----------
const pine = mergeGeometries([
  paint(new THREE.CylinderGeometry(0.22, 0.32, 5, 6).translate(0, 2.5, 0), 0x5a3d22),
  paint(new THREE.ConeGeometry(2.7, 3.4, 8).translate(0, 3.6, 0), 0x2a6a38),
  paint(new THREE.ConeGeometry(2.2, 3.0, 8).translate(0, 5.4, 0), 0x2f7a3e),
  paint(new THREE.ConeGeometry(1.5, 2.6, 8).translate(0, 7.2, 0), 0x378a46),
])!;
const rockGeo = new THREE.DodecahedronGeometry(1, 1);
{ const p = rockGeo.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i), f = 1 + 0.2 * Math.sin(x * 7.3 + y * 5.1 + z * 3.7); p.setXYZ(i, x * f, y * f, z * f); } }
rockGeo.computeVertexNormals();
const trees = covers.filter(c => !c.rock), rocks = covers.filter(c => c.rock);
const dummy = new THREE.Object3D(), tint = new THREE.Color();
function instanced(geo: THREE.BufferGeometry, material: THREE.Material, count: number, place: (i: number, o: THREE.Object3D) => boolean, cast: boolean, base: [number, number, number] = [0.85, 0.85, 0.85]) {
  const m = new THREE.InstancedMesh(geo, material, count); let n = 0;
  for (let i = 0; i < count; i++) {
    dummy.position.set(0, 0, 0); dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1);
    if (!place(i, dummy)) continue;
    dummy.updateMatrix(); m.setMatrixAt(n, dummy.matrix);
    const v = rand(0.82, 1.12); m.setColorAt(n, tint.setRGB(Math.min(1, base[0] * v * rand(0.95, 1.05)), Math.min(1, base[1] * v), Math.min(1, base[2] * v * rand(0.95, 1.05)))); n++;
  }
  m.count = n; m.castShadow = cast && shadows; m.receiveShadow = shadows; m.frustumCulled = false; scene.add(m); return m;
}
instanced(pine, new THREE.MeshLambertMaterial({ vertexColors: true }), trees.length, (i, o) => {
  const c = trees[i], s = rand(0.85, 1.35); o.position.set(c.x, heightAt(c.x, c.z) - 0.2, c.z); o.rotation.y = rand(0, 6.28); o.scale.set(s, s * rand(0.9, 1.2), s); return true;
}, true, [1, 1, 1]);
instanced(rockGeo, new THREE.MeshLambertMaterial({ color: 0x8a8c8f, flatShading: true }), rocks.length, (i, o) => {
  const c = rocks[i]; o.position.set(c.x, heightAt(c.x, c.z) + c.r * 0.3, c.z); o.rotation.set(rand(0, 1), rand(0, 6), rand(0, 1)); o.scale.set(c.r * rand(1, 1.3), c.r * rand(0.6, 0.85), c.r * rand(1, 1.3)); return true;
}, true, [1, 1, 1]);
const scatter = (n: number, place: (x: number, z: number, o: THREE.Object3D) => void, geo: THREE.BufferGeometry, material: THREE.Material, cast: boolean, base?: [number, number, number]) => {
  if (n <= 0) return;
  let tries = 0;
  instanced(geo, material, n, (_i, o) => {
    for (let k = 0; k < 6 && tries < n * 6; k++, tries++) {
      const x = rand(-320, 320), z = rand(-320, 320), h = heightAt(x, z);
      if (h < 1.3 || h > 30 || isRoad(x, z) || nearBuilding(x, z, 3) || covers.some(c => Math.hypot(x - c.x, z - c.z) < c.r + 0.8)) continue;
      place(x, z, o); return true;
    }
    return false;
  }, cast, base);
};
const tuft = (() => {
  const parts: THREE.BufferGeometry[] = [];
  for (const [rx, rz, ry] of [[0.15, 0, 0], [-0.1, 0.2, 2.1], [0.05, -0.2, 4.2]]) {
    const g = new THREE.ConeGeometry(0.08, 0.65, 3).translate(0, 0.32, 0).rotateX(rx).rotateZ(rz).rotateY(ry);
    const p = g.attributes.position, c = new THREE.Color(), a: number[] = [];
    for (let i = 0; i < p.count; i++) { c.set(0x3b7a2c).lerp(new THREE.Color(0x93c85e), Math.min(1, p.getY(i) / 0.65)); a.push(c.r, c.g, c.b); }
    g.setAttribute('color', new THREE.Float32BufferAttribute(a, 3)); parts.push(g);
  }
  return mergeGeometries(parts)!;
})();
scatter(cfg.grass, (x, z, o) => { o.position.set(x, heightAt(x, z) - 0.05, z); o.rotation.y = rand(0, 6.28); const s = rand(0.8, 1.7); o.scale.set(s, s * rand(0.8, 1.3), s); },
  tuft, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), false, [1, 1, 1]);
scatter(cfg.bush, (x, z, o) => { const s = rand(0.7, 1.4); o.position.set(x, heightAt(x, z) + 0.25 * s, z); o.rotation.y = rand(0, 6.28); o.scale.set(s * 1.2, s * 0.8, s * 1.2); },
  new THREE.IcosahedronGeometry(0.7, 1), new THREE.MeshLambertMaterial({ color: 0x3f7d33, flatShading: true }), true, [1, 1, 1]);

const ring = (color: number, opacity: number, h: number) => {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, h, 96, 1, true), new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false }));
  scene.add(m); return m;
};
const blue = ring(0x2a7bff, 0.3, 160), white = ring(0xffffff, 0.5, 8);

// ---------- soldiers: articulated model with helmet, vest, backpack, rifle and parachute ----------
const G = {
  leg: new THREE.BoxGeometry(0.21, 0.82, 0.23).translate(0, -0.41, 0), boot: new THREE.BoxGeometry(0.23, 0.14, 0.33).translate(0, -0.78, 0.04),
  torso: new THREE.BoxGeometry(0.5, 0.6, 0.27), vest: new THREE.BoxGeometry(0.54, 0.38, 0.31), pack: new THREE.BoxGeometry(0.4, 0.5, 0.2),
  arm: new THREE.BoxGeometry(0.12, 0.5, 0.12).translate(0, -0.25, 0), head: new THREE.SphereGeometry(0.14, 10, 8),
  helmet: new THREE.SphereGeometry(0.175, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), rifle: new THREE.BoxGeometry(0.07, 0.1, 0.85),
  mag: new THREE.BoxGeometry(0.06, 0.2, 0.08), scope: new THREE.BoxGeometry(0.05, 0.06, 0.2), stock: new THREE.BoxGeometry(0.07, 0.14, 0.22),
  flash: new THREE.ConeGeometry(0.09, 0.4, 6).rotateX(Math.PI / 2).translate(0, 0, 0.2),
  chute: new THREE.SphereGeometry(2.3, 14, 7, 0, Math.PI * 2, 0, 1.45),
};
const chuteMat = new THREE.MeshLambertMaterial({ color: 0xe8742a, side: THREE.DoubleSide });
const flashMat = new THREE.MeshBasicMaterial({ color: 0xffc34d, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
const UNIFORMS = [0x4b5d3a, 0x6b5a3a, 0x3d4a5c, 0x5a4a3a, 0x4a5a4a, 0x6a4a4a];
const uniformFor = (id: string) => { let h = 0; for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return UNIFORMS[h % UNIFORMS.length]; };
function setLabel(sp: THREE.Sprite, text: string) {
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64;
  const c = cv.getContext('2d')!; c.font = 'bold 30px system-ui'; c.textAlign = 'center';
  c.fillStyle = 'rgba(0,0,0,0.45)'; c.fillRect(0, 8, 256, 48); c.fillStyle = '#fff'; c.fillText(text, 128, 43);
  const mt = sp.material as THREE.SpriteMaterial, old = mt.map, t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
  mt.map = t; mt.needsUpdate = true; old?.dispose();
}
function soldier(uniform: number) {
  const g = new THREE.Group(), b = new THREE.Group(); g.add(b);
  const part = (geo: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = b) => {
    const m = new THREE.Mesh(geo, material); m.position.set(x, y, z); m.castShadow = shadows; parent.add(m); return m;
  };
  const pants = mat(0x2d3328), black = mat(0x1d1d1f), skin = mat(0xe0b48a);
  const legs = [-0.11, 0.11].map(x => { const l = new THREE.Group(); l.position.set(x, 0.88, 0); b.add(l); part(G.leg, pants, 0, 0, 0, l); part(G.boot, black, 0, 0, 0, l); return l; });
  part(G.torso, mat(uniform), 0, 1.18, 0); part(G.vest, mat(0x3a3f35), 0, 1.22, 0.01); part(G.pack, mat(0x6b5f45), 0, 1.22, -0.25);
  part(G.head, skin, 0, 1.62, 0); part(G.helmet, mat(0x3f4a35), 0, 1.65, 0);
  for (const [sx, ry] of [[-0.31, 0.2], [0.31, -0.45]]) { const a = part(G.arm, mat(uniform), sx, 1.42, 0); a.rotation.order = 'YXZ'; a.rotation.set(-1.3, ry, 0); }
  part(G.rifle, black, -0.12, 1.2, 0.4); part(G.mag, black, -0.12, 1.08, 0.35); part(G.scope, black, -0.12, 1.28, 0.38); part(G.stock, black, -0.12, 1.18, -0.1);
  const flash = part(G.flash, flashMat, -0.12, 1.2, 0.83); flash.visible = false; flash.castShadow = false;
  const chute = part(G.chute, chuteMat, 0, 3.0, 0, g); chute.visible = false; chute.scale.y = 0.7;
  const lab = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false, fog: false, toneMapped: false }));
  lab.scale.set(1.8, 0.45, 1); lab.position.y = 2.15; g.add(lab);
  Object.assign(g.userData, { body: b, legs, flash, chute, flashT: 0, phase: 0, last: new THREE.Vector3(), deadT: undefined, label: lab, labelText: '', stepAcc: 0 });
  scene.add(g); return g;
}
const meshes = new Map<string, THREE.Group>();

// ---------- vehicles ----------
function carMesh(kind: string) {
  const g = new THREE.Group(), jeep = kind === 'jeep', wheels: THREE.Group[] = [];
  g.rotation.order = 'YXZ';
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = shadows; g.add(o); return o; };
  const dark = mat(0x222426), glass = new THREE.MeshBasicMaterial({ color: 0x9fd0ff, transparent: true, opacity: 0.5 }), lamp = new THREE.MeshBasicMaterial({ color: 0xfff2b0, toneMapped: false });
  if (jeep) {
    add(new THREE.BoxGeometry(2, 0.7, 4.3), mat(0x4f6140), 0, 0.95, 0);
    add(new THREE.BoxGeometry(1.8, 0.75, 1.9), mat(0x5a6d4a), 0, 1.65, -0.5);
    add(new THREE.BoxGeometry(1.7, 0.5, 0.05), glass, 0, 1.7, 0.47);
    add(new THREE.BoxGeometry(2.1, 0.25, 0.3), dark, 0, 0.7, 2.2);
    for (const sx of [-0.7, 0.7]) add(new THREE.BoxGeometry(0.3, 0.2, 0.1), lamp, sx, 1.0, 2.16);
  } else {
    add(new THREE.BoxGeometry(1.7, 0.4, 3.4), mat(0xd9822b), 0, 0.8, 0);
    for (const sx of [-0.78, 0.78]) for (const sz of [-0.5, 0.9]) add(new THREE.BoxGeometry(0.08, 1.1, 0.08), dark, sx, 1.4, sz);
    add(new THREE.BoxGeometry(1.7, 0.08, 1.5), dark, 0, 1.95, 0.2);
    add(new THREE.BoxGeometry(0.7, 0.3, 0.6), dark, 0, 1.1, -0.3);
    for (const sx of [-0.55, 0.55]) add(new THREE.BoxGeometry(0.3, 0.2, 0.1), lamp, sx, 0.9, 1.72);
  }
  const wr = jeep ? 0.5 : 0.55, wx = jeep ? 1.1 : 1.05, wz = jeep ? 1.4 : 1.2;
  for (const [sx, sz] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) {
    const w = new THREE.Group(); w.position.set(sx * wx, wr, sz * wz);
    const tire = new THREE.Mesh(new THREE.CylinderGeometry(wr, wr, 0.38, 12).rotateZ(Math.PI / 2), mat(0x151515)); tire.castShadow = shadows; w.add(tire);
    w.add(new THREE.Mesh(new THREE.BoxGeometry(0.4, wr * 0.5, 0.14), mat(0x9a9a9a))); // spokes so you can see it spin
    g.add(w); wheels.push(w);
  }
  g.userData = { wheels, spin: 0 };
  scene.add(g); return g;
}
const vMeshes = new Map<string, THREE.Group>();

// ---------- loot ----------
const lootGeo = { gun: new THREE.BoxGeometry(0.95, 0.2, 0.24), kit: new THREE.BoxGeometry(0.5, 0.32, 0.38), vest: new THREE.BoxGeometry(0.5, 0.55, 0.24),
  helm: new THREE.SphereGeometry(0.3, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2), nade: new THREE.SphereGeometry(0.17, 8, 6),
  scope: new THREE.CylinderGeometry(0.13, 0.13, 0.6, 10).rotateZ(Math.PI / 2) }; // a scope lying on its side
const beamGeo = new THREE.CylinderGeometry(0.07, 0.07, 4, 6, 1, true).translate(0, 2, 0);
const basicCache = new Map<string, THREE.Material>();
const basic = (color: number, beam = false) => {
  const k = color + (beam ? 'b' : ''); let m = basicCache.get(k);
  if (!m) { m = new THREE.MeshBasicMaterial(beam ? { color, transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false } : { color, toneMapped: false }); basicCache.set(k, m); }
  return m;
};
const LOOT_COLORS: Record<string, number> = { medkit: 0xffffff, armor: 0x4a7bd0, helmet: 0x7aa14e, grenade: 0x58b04a,
  ...Object.fromEntries(SCOPE_IDS.map(id => [id, SCOPES[id].color])) };
function makeLoot(kind: string) {
  const g = new THREE.Group(), c = kind in WEAPONS ? WEAPONS[kind as WeaponId].color : LOOT_COLORS[kind];
  const geo = kind in WEAPONS ? lootGeo.gun : kind in SCOPES ? lootGeo.scope : kind === 'medkit' ? lootGeo.kit : kind === 'armor' ? lootGeo.vest : kind === 'helmet' ? lootGeo.helm : lootGeo.nade;
  const item = new THREE.Mesh(geo, basic(c)); item.position.y = 0.5; g.add(item);
  g.add(new THREE.Mesh(beamGeo, basic(c, true)));
  return g;
}
const lootMeshes = new Map<string, THREE.Group>();
const nadeMeshes = new Map<string, THREE.Mesh>();
const nadeGeo = new THREE.SphereGeometry(0.16, 8, 6), nadeMat = mat(0x2f4a26);
const booms: { m: THREE.Mesh; life: number; r: number }[] = [];
const boomGeo = new THREE.SphereGeometry(1, 14, 10);

const tracerGeo = new THREE.BoxGeometry(0.035, 0.035, 3.5);
const tracerMat = new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
const tracers: { m: THREE.Mesh; v: THREE.Vector3; life: number }[] = [];
const keys: Record<string, boolean> = {};
const stick = { x: 0, y: 0 };
// Fire is tracked three ways so a shot can never be lost: the mouse, every finger currently on a Fire button,
// and a short "tap grace" window (fireTap) so a tap that starts AND ends between two frames still shoots once.
let yaw = 0, pitch = 0, ads = false, mouseFire = false, semi = false, fireTap = 0, stance = 0, seq = 0, spectate = '', room: Room;
const fireHolds = new Set<number>();
let scopeMag = 1, lastScopes = 0, autoRun = false, sens = 1, targetFov = 70;
const shotDir = new THREE.Vector3(0, 0, 1);
const me: Body = { x: 0, y: 0, z: 0, vy: 0 };
let pending: Input[] = [];

function feed(text: string) {
  const d = document.createElement('div'); d.textContent = text; $('#feed').prepend(d); setTimeout(() => d.remove(), 5000);
}
async function connect() {
  const prod = (import.meta as any).env?.PROD;
  const url = prod ? `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}` : `ws://${location.hostname}:2567`;
  room = await new Client(url).joinOrCreate('battle', { name: cleanName() });
  room.onMessage('kill', feed);
  room.onMessage('hole', (h: number[]) => { fx.hit(h); sfx.impact(h[0], h[1], h[2], h[3]); }); // bullet hit something: leave a mark
  comms = createComms(room, camera, coarse, () => renderer.domElement.requestPointerLock?.()); // voice + text chat
  room.onMessage('hit', () => { $('#cross').style.color = 'red'; setTimeout(() => ($('#cross').style.color = ''), 120); sfx.hitmarker(); });
  room.onMessage('dmg', (a: { x: number; z: number }) => { // red arrow pointing at whoever hit you
    const d = document.createElement('div'); d.className = 'dd f';
    const dx = a.x - me.x, dz = a.z - me.z;
    d.style.transform = `rotate(${Math.atan2(-Math.cos(yaw) * dx + Math.sin(yaw) * dz, Math.sin(yaw) * dx + Math.cos(yaw) * dz)}rad)`;
    document.body.append(d); setTimeout(() => (d.style.opacity = '0'), 700); setTimeout(() => d.remove(), 1800);
  });
  room.onMessage('boom', (b: { x: number; y: number; z: number; r: number }) => {
    const m = new THREE.Mesh(boomGeo, new THREE.MeshBasicMaterial({ color: 0xffa030, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    m.position.set(b.x, b.y, b.z); scene.add(m); booms.push({ m, life: 0.6, r: b.r });
    sfx.boom(spatial(b.x, b.y, b.z).d);
  });
  room.onMessage('shot', b => {
    const m = new THREE.Mesh(tracerGeo, tracerMat);
    m.position.set(b.x, b.y, b.z);
    const v = new THREE.Vector3(b.vx, b.vy, b.vz); m.lookAt(m.position.clone().add(v)); scene.add(m);
    tracers.push({ m, v, life: 0.5 });
    const g = meshes.get(b.owner);
    if (g) { g.userData.flash.visible = true; g.userData.flashT = 0.06; }
    const mine = b.owner === room.sessionId;
    if (b.snd !== false) sfx.shot(b.w, b.x, b.y, b.z, mine);
    if (!mine) { // bullet whizzing past you
      const vv = v.lengthSq(), w = camera.position.clone().sub(_v.set(b.x, b.y, b.z)), t = w.dot(v) / vv;
      if (t > 0 && t < 1.5) {
        const cp = new THREE.Vector3(b.x, b.y, b.z).addScaledVector(v, t);
        if (cp.distanceTo(camera.position) < 4) { const pan = spatial(cp.x, cp.y, cp.z).pan; setTimeout(() => sfx.whiz(pan), t * 1000); }
      }
    }
  });
  room.onMessage('stats', s => {
    const won = (room.state as any).players.get(room.sessionId)?.alive;
    $('#title').textContent = won ? 'Winner Winner Chicken Dinner!' : 'Eliminated';
    $('#info').textContent = `Kills ${s.kills} · Damage ${s.damage} · Survived ${s.time}s`;
    $('#start').textContent = 'Play again'; $('#menu').hidden = false; document.exitPointerLock?.(); sfx.result(!!won);
  });
  room.onStateChange((s: any) => { // reconcile: take the server position, then replay unconfirmed inputs
    const p = s.players.get(room.sessionId);
    if (!p) return;
    Object.assign(me, { x: p.x, y: p.y, z: p.z, vy: p.vy });
    pending = pending.filter(i => i.seq > p.seq);
    if (!p.vehicle) pending.forEach(i => step(me, i));
  });
  nameBox.onchange = () => { const n = cleanName(); nameBox.value = n; try { localStorage.setItem('name', n); } catch {} room?.send('name', n); };
  $<HTMLInputElement>('#fill').onchange = e => room.send('fill', (e.target as HTMLInputElement).checked);
}
connect().catch(() => ($('#info').textContent = 'Cannot reach the game server. Is it running?'));

// controls
const touchBox = $<HTMLInputElement>('#usetouch');
touchBox.checked = matchMedia('(pointer: coarse)').matches;
const applyTouch = () => { $('#touch').hidden = !touchBox.checked; document.body.classList.toggle('touchui', touchBox.checked); }; // touchui = phone layout of the HUD
applyTouch(); touchBox.onchange = applyTouch;
const useKey = () => (touchBox.checked ? 'Tap' : 'F');

// full screen: hides the browser bars so the buttons get the whole screen (phones only, needs a tap to start)
const fsBox = $<HTMLInputElement>('#fs');
try { const v = localStorage.getItem('fs'); fsBox.checked = v ? v === 'on' : coarse; } catch { fsBox.checked = coarse; }
fsBox.onchange = () => { try { localStorage.setItem('fs', fsBox.checked ? 'on' : 'off'); } catch {} if (!fsBox.checked && document.fullscreenElement) document.exitFullscreen?.(); };
async function goFullscreen() {
  if (!fsBox.checked || document.fullscreenElement || !document.documentElement.requestFullscreen) return;
  try { await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); await (screen.orientation as any)?.lock?.('landscape'); } catch {}
}

// look sensitivity (saved on this device)
const sensBox = $<HTMLInputElement>('#sens');
try { const v = Number(localStorage.getItem('sens')); if (v >= 40 && v <= 200) sensBox.value = String(v); } catch {}
sens = Number(sensBox.value) / 100;
sensBox.oninput = () => { sens = Number(sensBox.value) / 100; try { localStorage.setItem('sens', sensBox.value); } catch {} };

const play = () => {
  (document.activeElement as HTMLElement)?.blur?.(); $('#menu').hidden = true;
  if (!touchBox.checked) renderer.domElement.requestPointerLock?.(); else goFullscreen();
  comms?.applyMenu(); // start / stop voice chat to match the menu choice (needs this tap to allow the mic)
};
$('#resume').onclick = play;
$('#start').onclick = () => {
  if ($('#start').textContent === 'Play again') return location.reload();
  room?.send('start'); play();
};
const myPlayer = () => (room?.state as any)?.players?.get(room.sessionId);
const press = (k: string) => {
  if (k === 'reload') room?.send('reload');
  if (k === 'swap') { room?.send('swap'); ads = false; }
  if (k === 'ads') ads = !ads;
  if (k === 'scope') { // next zoom level this gun can use (its own, then every scope you picked up)
    const p = myPlayer();
    if (p) { const list = scopeList(p.weapon as WeaponId, p.scopes || 0); scopeMag = list[(list.indexOf(scopeMag) + 1) % list.length]; }
  }
  if (k === 'sprint') autoRun = !autoRun;
  if (k === 'menu') $('#menu').hidden = false;
  if (k === 'map') $('#map').classList.toggle('big');
  if (k === 'crouch') stance = stance === 1 ? 0 : 1;
  if (k === 'prone') stance = stance === 2 ? 0 : 2;
  if (k === 'use') { room?.send('use'); sfx.pickup(); }
  if (k === 'heal') room?.send('heal');
  if (k === 'nade') room?.send('throw', { x: shotDir.x, y: shotDir.y, z: shotDir.z });
};
addEventListener('keydown', e => {
  if (e.target instanceof HTMLInputElement && e.target.type === 'text') return; // typing the name
  keys[e.code] = true;
  if (e.repeat) return;
  const action = ({ KeyR: 'reload', Digit1: 'swap', Digit2: 'swap', KeyC: 'crouch', KeyZ: 'prone', KeyF: 'use', KeyE: 'use', KeyG: 'nade', KeyH: 'heal', KeyQ: 'scope' } as any)[e.code];
  if (action) press(action);
  if (e.code === 'KeyM') $('#map').classList.toggle('big');
  if (e.code === 'Escape') $('#menu').hidden = false;
});
addEventListener('keyup', e => (keys[e.code] = false));
addEventListener('blur', () => { mouseFire = false; fireHolds.clear(); for (const k in keys) keys[k] = false; });
addEventListener('contextmenu', e => e.preventDefault());
const look = (dx: number, dy: number) => {
  // while aiming, turn slower the more you are zoomed in, so a 8x scope is as steady as a 1x sight
  const zoom = ads ? Math.tan((targetFov * Math.PI) / 360) / Math.tan((35 * Math.PI) / 180) : 1;
  const k = 0.004 * sens * (ads ? 0.55 * zoom : 1);
  yaw -= dx * k; pitch = Math.max(-1.2, Math.min(1.2, pitch - dy * k));
};
const drags = new Map<number, { x: number; y: number }>();
const drag = (e: PointerEvent) => { drags.set(e.pointerId, { x: e.clientX, y: e.clientY }); (e.target as HTMLElement).setPointerCapture(e.pointerId); };
renderer.domElement.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'mouse') return drag(e);
  if (!document.pointerLockElement) return play();
  if (e.button === 0) { mouseFire = true; semi = true; fireTap = 0.2; }
  if (e.button === 2) press('ads');
});
addEventListener('mousemove', e => { if (document.pointerLockElement) look(e.movementX, e.movementY); });
addEventListener('pointermove', e => {
  const d = drags.get(e.pointerId);
  if (d) { look(e.clientX - d.x, e.clientY - d.y); d.x = e.clientX; d.y = e.clientY; }
});
const end = (e: PointerEvent) => { drags.delete(e.pointerId); if (e.pointerType === 'mouse' && e.button === 0) mouseFire = false; };
addEventListener('pointerup', end); addEventListener('pointercancel', end);

// on-screen buttons. Each finger is tracked by its own pointer id, so Fire + joystick + Jump can all be held at once.
document.querySelectorAll<HTMLElement>('#touch [data-k]').forEach(b => {
  const k = b.dataset.k!, mine = new Set<number>();
  b.addEventListener('pointerdown', e => {
    e.preventDefault(); mine.add(e.pointerId); b.setPointerCapture(e.pointerId); b.classList.add('on');
    if (k === 'fire') { fireHolds.add(e.pointerId); semi = true; fireTap = 0.2; drags.set(e.pointerId, { x: e.clientX, y: e.clientY }); } // sliding the fire finger still turns the camera
    else if (k === 'jump') keys.Space = true;
    else press(k);
  });
  const up = (e: PointerEvent) => {
    if (!mine.delete(e.pointerId)) return;
    if (!mine.size) b.classList.remove('on');
    if (k === 'fire') { fireHolds.delete(e.pointerId); drags.delete(e.pointerId); }
    else if (k === 'jump' && !mine.size) keys.Space = false;
  };
  b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('lostpointercapture', up);
});
$('#map').addEventListener('pointerdown', e => { if (touchBox.checked) { e.preventDefault(); press('map'); } }); // tap the minimap to enlarge / close it
$('#prompt').addEventListener('pointerdown', e => { if (touchBox.checked) { e.preventDefault(); press('use'); } }); // tap the "Pick up ..." hint to pick it up

// joystick: the knob follows your thumb; push it all the way up to sprint, push gently to walk
const pad = $('#stick'), knob = $('#knob');
let padId = -1;
const knobTo = (x: number, y: number) => { knob.style.setProperty('--kx', `${x}px`); knob.style.setProperty('--ky', `${y}px`); };
const padMove = (e: PointerEvent) => {
  if (e.pointerId !== padId) return;
  const r = pad.getBoundingClientRect(), rad = (r.width / 2) * 0.8; // full speed at 80% of the way to the edge
  let dx = (e.clientX - (r.left + r.width / 2)) / rad, dy = (e.clientY - (r.top + r.height / 2)) / rad;
  const m = Math.hypot(dx, dy);
  if (m > 1) { dx /= m; dy /= m; }
  const dead = m < 0.12; // a tiny thumb wobble does nothing
  stick.x = dead ? 0 : dx; stick.y = dead ? 0 : dy;
  knobTo(dx * rad, dy * rad);
};
pad.onpointerdown = e => { e.preventDefault(); padId = e.pointerId; pad.setPointerCapture(padId); padMove(e); };
pad.onpointermove = padMove;
const padEnd = (e: PointerEvent) => { if (e.pointerId !== padId) return; padId = -1; stick.x = stick.y = 0; knobTo(0, 0); };
pad.onpointerup = padEnd; pad.onpointercancel = padEnd; pad.onlostpointercapture = padEnd;

// ---------- HUD + minimap ----------
const map = $<HTMLCanvasElement>('#map').getContext('2d')!;
const mm = (v: number) => ((v + HALF) * 100) / HALF; // world → minimap pixels
function hud(s: any, p: any, alt: number) {
  const alive = [...s.players.values()].filter((o: any) => o.alive).length;
  const dirs = ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW'];
  const heading = ((Math.round(yaw / (Math.PI / 4)) % 8) + 8) % 8;
  const zone = s.phase === 'play' ? ` · ${s.shrinking ? 'Zone closing' : 'Zone closes in'} ${Math.ceil(s.zt)}s` : '';
  $('#top').textContent = `${dirs[heading]} · Alive ${alive}${zone}` + (alt > 6 ? ` · Alt ${Math.round(alt)}m` : '') + ` · ${Math.round(fps)} fps` + (p && !p.alive ? ` · Spectating ${s.players.get(spectate)?.name ?? ''}` : '');
  if (s.phase === 'lobby') $('#info').textContent = `${s.players.size}/${SLOTS} players · drop starts in ${Math.ceil(s.countdown)}s`;
  const W = p && WEAPONS[p.weapon as WeaponId];
  $('#ammo').textContent = p ? `${W.name} ${p.reloading ? 'reloading…' : p.ammo}/${W.mag}${p.other ? ` [${WEAPONS[p.other as WeaponId].name}]` : ''}  ·  🛡 ${Math.round(p.armor)}${p.helmet ? ' ⛑' : ''}  ·  Med ${p.meds}  ·  Nade ${p.nades}  ·  Kills ${p.kills}` : '';
  ($('#hp i') as HTMLElement).style.width = `${p?.hp ?? 0}%`;
  map.clearRect(0, 0, 200, 200);
  map.fillStyle = '#5f9a45'; map.beginPath(); map.arc(100, 100, 85, 0, 7); map.fill();
  for (const [x, z, r] of peaks) { map.fillStyle = '#8a7d62'; map.beginPath(); map.arc(mm(x), mm(z), (r * 100) / HALF * 0.75, 0, 7); map.fill(); map.fillStyle = '#f2f5f8'; map.beginPath(); map.arc(mm(x), mm(z), (r * 100) / HALF * 0.22, 0, 7); map.fill(); }
  map.strokeStyle = '#d8c79a'; map.lineWidth = 1.5; map.beginPath();
  for (const [a, b] of roads) { map.moveTo(mm(towns[a][0]), mm(towns[a][1])); map.lineTo(mm(towns[b][0]), mm(towns[b][1])); }
  map.stroke();
  map.fillStyle = '#e8d8b0'; for (const b of buildings) map.fillRect(mm(b.x) - 1, mm(b.z) - 1, 3, 3);
  map.fillStyle = '#ff9a1f'; s.vehicles.forEach((v: any) => map.fillRect(mm(v.x) - 2, mm(v.z) - 2, 4, 4));
  for (const [x, z, r, c] of [[s.zx, s.zz, s.zr, '#2a7bff'], [s.nx, s.nz, s.nr, '#fff']]) {
    map.strokeStyle = c as string; map.lineWidth = 2; map.beginPath(); map.arc(mm(x as number), mm(z as number), ((r as number) * 100) / HALF, 0, 7); map.stroke();
  }
  map.save(); map.translate(mm(me.x), mm(me.z)); map.rotate(Math.PI - yaw); // you, as an arrow pointing where you look
  map.fillStyle = '#ff0'; map.beginPath(); map.moveTo(0, -6); map.lineTo(4, 4); map.lineTo(-4, 4); map.closePath(); map.fill(); map.restore();
}

const clock = new THREE.Clock();
const hurt = $('#hurt'), promptEl = $('#prompt'), scopeEl = $('#scope'), crossEl = $('#cross');
const bAds = $('#bAds'), bSprint = $('#bSprint'), bCrouch = $('#bCrouch'), bProne = $('#bProne'), bScope = $('#bScope');
const eyeV = new THREE.Vector3();
let fps = 60, sendT = 0, driveT = 0, lastHp = 100, time = 0, lastReload = false, zoneT = 0, stepAcc = 0, scopeShown = '';
renderer.setAnimationLoop(() => {
  const rawDt = clock.getDelta(), dt = Math.min(rawDt, 0.05), s = room?.state as any;
  time += dt;
  fps += (1 / Math.max(rawDt, 0.001) - fps) * 0.05; // smoothed frames per second, shown in the top bar
  const p = s?.players?.get(room.sessionId);
  if (p) {
    const axis = (a: string, b: string) => (keys[a] ? 1 : 0) - (keys[b] ? 1 : 0);
    const mx = axis('KeyD', 'KeyA') + stick.x, mz = axis('KeyW', 'KeyS') - stick.y;
    const myAlt = me.y - heightAt(me.x, me.z);
    if (p.vehicle) ads = false;
    if (s.phase === 'play' && p.alive && !p.vehicle) {
      const input: Input = {
        seq: ++seq, dt, yaw, stance, jump: !!keys.Space, mx, mz,
        sprint: !!keys.ShiftLeft || stick.y < -0.9 || (autoRun && mz > 0.3), // joystick pushed to the top, or "Auto Run" is on
      };
      step(me, input); pending.push(input); room.send('input', input);
      const moving = Math.hypot(input.mx, input.mz) > 0.1 && myAlt < 1;
      if (moving) { // my own footsteps
        const sp = stance === 2 ? 1.2 : stance === 1 ? 2.5 : input.sprint ? 7.5 : 4.5;
        stepAcc += sp * dt;
        if (stepAcc > 2.2) { stepAcc = 0; sfx.step(stance ? 0.25 : input.sprint ? 0.7 : 0.5); }
      }
      if (Math.hypot(me.x - s.zx, me.z - s.zz) > s.zr && (zoneT -= dt) <= 0) { zoneT = 1.3; sfx.zone(); } // outside the blue zone
    }
    if (s.phase === 'play' && p.alive && p.vehicle && (driveT -= dt) <= 0) { // driving: send steering to the server
      driveT = 0.03; room.send('drive', { t: Math.max(-1, Math.min(1, mz)), s: Math.max(-1, Math.min(1, mx)), b: !!keys.Space });
    }
    if (p.reloading !== lastReload) { lastReload = p.reloading; if (p.alive) sfx.reload(!p.reloading); }
    let view: any = me, vYaw = yaw;
    if (!p.alive) { // spectate someone who is still alive
      ads = false;
      if (!s.players.get(spectate)?.alive) spectate = [...s.players.entries()].find(([, o]: any) => o.alive)?.[0] ?? '';
      const o = s.players.get(spectate);
      if (o) { view = o; vYaw = o.yaw; }
    }
    s.players.forEach((o: any, id: string) => {
      const mine = id === room.sessionId;
      let g = meshes.get(id);
      if (!g) { g = soldier(mine ? 0x2f5f9a : uniformFor(id)); meshes.set(id, g); g.position.set(o.x, o.y, o.z); g.userData.last.copy(g.position); }
      const u = g.userData;
      if (!o.alive) { if (u.deadT === undefined) u.deadT = time; } else u.deadT = undefined;
      g.visible = (o.alive || time - u.deadT < 6) && !(mine && ads) && !o.vehicle;
      g.position.lerp(new THREE.Vector3(mine ? me.x : o.x, mine ? me.y : o.y, mine ? me.z : o.z), mine ? 1 : Math.min(1, dt * 15));
      g.rotation.y = mine ? yaw : o.yaw;
      const alt = g.position.y - heightAt(g.position.x, g.position.z);
      // walk cycle from actual movement
      const speed = Math.hypot(g.position.x - u.last.x, g.position.z - u.last.z) / Math.max(dt, 0.001);
      u.last.copy(g.position); u.phase += speed * dt * 1.5;
      const swing = alt > 6 ? 0 : Math.sin(u.phase) * Math.min(1, speed / 3) * 0.85;
      u.legs[0].rotation.x = swing; u.legs[1].rotation.x = -swing;
      // stance: crouch squashes, prone / dead / skydiving lie flat
      const st = mine ? stance : o.stance, b = u.body as THREE.Group, dive = o.alive && alt > 45;
      const lying = !o.alive || st === 2 || dive;
      b.rotation.x = lying ? (o.alive ? Math.PI / 2 : -Math.PI / 2) : 0;
      b.position.y = lying ? 0.18 : 0; b.scale.y = st === 1 && o.alive ? 0.75 : 1;
      u.chute.visible = o.alive && alt > 6 && alt <= 45;
      if (u.flashT > 0 && (u.flashT -= dt) <= 0) u.flash.visible = false;
      // name tag above other players (shows a speaker icon while they talk on voice chat)
      const tag = (o.talk ? '🔊 ' : '') + o.name;
      if (!mine && u.labelText !== tag) { setLabel(u.label, tag); u.labelText = tag; }
      u.label.visible = !mine && o.alive && g.position.distanceTo(camera.position) < 90;
      // other players' footsteps, positional
      if (!mine && o.alive && !o.vehicle && alt < 1 && speed > 1.5) {
        u.stepAcc += speed * dt;
        if (u.stepAcc > 2.2) { u.stepAcc = 0; const sp = spatial(g.position.x, g.position.y, g.position.z); sfx.step(0.6, sp.pan, sp.d); }
      }
    });
    meshes.forEach((g, id) => { if (!s.players.has(id)) { scene.remove(g); meshes.delete(id); } });

    // vehicles: smooth toward the server, tilt with the hill, spin wheels
    let engV = 0, engS = 0;
    s.vehicles.forEach((v: any, id: string) => {
      let g = vMeshes.get(id);
      if (!g) { g = carMesh(v.kind); vMeshes.set(id, g); g.position.set(v.x, v.y, v.z); g.rotation.y = v.yaw; }
      g.position.lerp(eyeV.set(v.x, v.y, v.z), Math.min(1, dt * 14));
      const dy = ((v.yaw - g.rotation.y + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
      g.rotation.y += dy * Math.min(1, dt * 14);
      const sy = Math.sin(g.rotation.y), cy = Math.cos(g.rotation.y);
      g.rotation.x = -Math.atan2(heightAt(g.position.x + sy * 2.2, g.position.z + cy * 2.2) - heightAt(g.position.x - sy * 2.2, g.position.z - cy * 2.2), 4.4);
      g.userData.spin += v.speed * dt / 0.5; g.userData.wheels.forEach((w: THREE.Group) => (w.rotation.x = g!.userData.spin));
      if (v.driver) { const mineCar = v.driver === room.sessionId || v.rider === room.sessionId, vol = (mineCar ? 0.22 : 0.18 * near(spatial(v.x, v.y, v.z).d)); if (vol > engV) { engV = vol; engS = v.speed; } }
    });
    vMeshes.forEach((g, id) => { if (!s.vehicles.has(id)) { scene.remove(g); vMeshes.delete(id); } });
    sfx.engine(engS, engV);

    // loot on the ground (only draw what is close), grenades in flight
    s.loot.forEach((l: any, id: string) => {
      let g = lootMeshes.get(id);
      if (!g) { g = makeLoot(l.kind); g.position.set(l.x, l.y, l.z); scene.add(g); lootMeshes.set(id, g); }
      g.visible = Math.hypot(l.x - camera.position.x, l.z - camera.position.z) < 140;
      if (g.visible) { g.rotation.y = time * 1.5; g.children[0].position.y = 0.55 + Math.sin(time * 2 + l.x) * 0.1; }
    });
    lootMeshes.forEach((g, id) => { if (!s.loot.has(id)) { scene.remove(g); lootMeshes.delete(id); } });
    s.nades.forEach((n: any, id: string) => {
      let m = nadeMeshes.get(id);
      if (!m) { m = new THREE.Mesh(nadeGeo, nadeMat); scene.add(m); nadeMeshes.set(id, m); }
      m.position.set(n.x, n.y, n.z);
    });
    nadeMeshes.forEach((m, id) => { if (!s.nades.has(id)) { scene.remove(m); nadeMeshes.delete(id); } });

    const myVeh = p.vehicle ? vMeshes.get(p.vehicle) : null;
    if (myVeh && p.alive) view = { x: myVeh.position.x, y: myVeh.position.y, z: myVeh.position.z };
    const inCar = !!myVeh && p.alive;
    const dir = new THREE.Vector3(Math.sin(vYaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(vYaw) * Math.cos(pitch));
    const eye = new THREE.Vector3(view.x, view.y + (inCar ? 2 : EYE[p.alive ? stance : 0]), view.z);
    if (ads && p.alive) camera.position.copy(eye);
    else {
      const back = inCar ? 9 : 3.5, side = inCar ? 0 : 0.8;
      camera.position.copy(eye).addScaledVector(dir, -back).add(new THREE.Vector3(-Math.cos(vYaw) * side, inCar ? 1.5 : 0.5, Math.sin(vYaw) * side));
      camera.position.y = Math.max(camera.position.y, heightAt(camera.position.x, camera.position.z) + 0.3);
    }
    const aim = camera.position.clone().addScaledVector(dir, 80);
    camera.lookAt(aim);
    shotDir.copy(aim).sub(eye).normalize();
    const W = WEAPONS[p.weapon as WeaponId];
    // scopes: keep the chosen zoom valid for this gun, and switch to a scope as soon as you pick it up
    const owned = p.scopes || 0, list = scopeList(p.weapon as WeaponId, owned);
    if (owned !== lastScopes) {
      const gained = owned & ~lastScopes; lastScopes = owned;
      for (const id of SCOPE_IDS) if ((gained & SCOPES[id].bit) && list.includes(SCOPES[id].mag)) scopeMag = SCOPES[id].mag;
    }
    if (!list.includes(scopeMag)) scopeMag = list[0];
    targetFov = ads ? (scopeMag > 1 ? fovFor(scopeMag) : W.fov) : 70;
    if (Math.abs(camera.fov - targetFov) > 0.05) { camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 16); camera.updateProjectionMatrix(); } // quick smooth zoom
    const aiming = ads && p.alive;
    const scopeCls = !aiming ? '' : scopeMag === 1 ? 'dot' : scopeMag < 4 ? 'mid' : 'lens';
    if (scopeShown !== scopeCls) { scopeShown = scopeCls; scopeEl.className = ('f ' + scopeCls).trim(); crossEl.style.visibility = scopeCls ? 'hidden' : ''; }
    // fire: held (mouse or any finger on a Fire button) or just tapped
    const wantFire = mouseFire || fireHolds.size > 0;
    if (fireTap > 0) fireTap -= dt;
    if ((wantFire || fireTap > 0) && p.alive && !p.vehicle && s.phase === 'play' && (sendT -= dt) <= 0) {
      if (W.auto || semi) {
        room.send('fire', { x: shotDir.x, y: shotDir.y, z: shotDir.z });
        sendT = W.rate; semi = false; fireTap = 0;
        pitch += W.recoil; yaw += (Math.random() - 0.5) * W.recoil * 0.8; // recoil
      } else sendT = 0;
    }
    if (!wantFire && fireTap <= 0) sendT = 0;
    // highlight the buttons that are switched on
    bAds.classList.toggle('act', ads); bSprint.classList.toggle('act', autoRun);
    bCrouch.classList.toggle('act', stance === 1); bProne.classList.toggle('act', stance === 2);
    const scopeTxt = `Scope\n${scopeMag}x`; if (bScope.textContent !== scopeTxt) bScope.textContent = scopeTxt;
    bScope.classList.toggle('act', scopeMag > W.scope);
    blue.position.set(s.zx, 20, s.zz); blue.scale.set(s.zr, 1, s.zr);
    white.position.set(s.nx, heightAt(s.nx, s.nz), s.nz); white.scale.set(s.nr, 1, s.nr);
    sun.position.set(view.x + 60, 100, view.z + 30); sun.target.position.set(view.x, 0, view.z);
    for (const r of roofs) r.g.visible = !(Math.abs(view.x - r.x) < r.hw + 1.2 && Math.abs(view.z - r.z) < r.hd + 1.2 && view.y < heightAt(r.x, r.z) + 4); // lift the roof when you are inside
    if (p.hp < lastHp - 0.5) { hurt.style.opacity = '1'; setTimeout(() => (hurt.style.opacity = '0'), 140); sfx.hurt(); }
    lastHp = p.hp;

    // context hint: loot / vehicle / parachute
    let hint = '';
    if (p.alive && s.phase === 'play') {
      const K = useKey();
      if (p.vehicle) hint = `${K}  Exit vehicle`;
      else if (myAlt > 45) hint = touchBox.checked ? 'Skydiving: push the stick up to glide · parachute opens at 45 m' : 'Skydiving: hold W to glide · parachute opens at 45 m';
      else if (myAlt > 6) hint = `Parachute open · ${Math.round(myAlt)} m`;
      else {
        let bd = 3, name = '';
        s.loot.forEach((l: any) => {
          if (l.kind in SCOPES && (owned & SCOPES[l.kind as ScopeId].bit)) return; // you already have this scope
          const d = Math.hypot(l.x - me.x, l.z - me.z); if (d < bd) { bd = d; name = `${K}  Pick up ${lootName(l.kind)}`; }
        });
        if (!name) s.vehicles.forEach((v: any) => { const d = Math.hypot(v.x - me.x, v.z - me.z); if (d < 5 && (!v.driver || (!v.rider && VEHICLES[v.kind as keyof typeof VEHICLES].seats > 1))) name = `${K}  ${v.driver ? 'Ride in' : 'Drive'} ${VEHICLES[v.kind as keyof typeof VEHICLES].name}`; });
        hint = name;
      }
    }
    promptEl.textContent = hint; promptEl.hidden = !hint;
    comms?.update(s, p, dt); // voice: mic gating, nearby links, volume and pan
    hud(s, p, myAlt);
  }
  // sky follows the camera, clouds drift, water ripples
  sky.position.copy(camera.position);
  sunSprite.position.copy(camera.position).addScaledVector(sunDir, 650);
  for (const c of clouds) { c.position.x += dt * 2.5; if (c.position.x > 520) c.position.x = -520; }
  const wm = water.material as THREE.MeshPhongMaterial; wm.map!.offset.set(time * 0.004, time * 0.0025);
  for (let i = tracers.length - 1; i >= 0; i--) {
    const t = tracers[i];
    t.m.position.addScaledVector(t.v, dt);
    if ((t.life -= dt) <= 0) { scene.remove(t.m); tracers.splice(i, 1); }
  }
  for (let i = booms.length - 1; i >= 0; i--) { // explosion fireballs
    const b = booms[i], k = 1 - b.life / 0.6;
    b.m.scale.setScalar(0.5 + b.r * 0.5 * Math.sqrt(k)); (b.m.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - k);
    if ((b.life -= dt) <= 0) { scene.remove(b.m); (b.m.material as THREE.Material).dispose(); booms.splice(i, 1); }
  }
  fx.update(dt); // bullet marks and impact particles
  renderer.render(scene, camera);
});
