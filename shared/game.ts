// Code shared by client and server: map, weapons, vehicles, movement.
export const HALF = 400, SLOTS = 24;

// fov = zoom when aiming with the iron sight / red dot (1x).
// scope = magnification the gun already has built in (1 = none). maxScope = biggest scope item it can carry.
export const WEAPONS = {
  pistol: { name: 'P92',    dmg: 24, rate: 0.17,  mag: 15, reload: 1.5, speed: 300, spread: 0.012, head: 2.0, auto: false, pellets: 1, range: 60,  recoil: 0.012, fov: 55, scope: 1, maxScope: 1,  tier: 0, color: 0x9a9a9a },
  shotgun:{ name: 'S12K',   dmg: 13, rate: 0.8,   mag: 5,  reload: 3.0, speed: 260, spread: 0.05,  head: 1.5, auto: false, pellets: 8, range: 35,  recoil: 0.03,  fov: 50, scope: 1, maxScope: 2,  tier: 1, color: 0xe08a2c },
  smg:    { name: 'UMP45',  dmg: 17, rate: 0.075, mag: 30, reload: 2.0, speed: 300, spread: 0.02,  head: 1.8, auto: true,  pellets: 1, range: 90,  recoil: 0.005, fov: 50, scope: 1, maxScope: 4,  tier: 1, color: 0x3fa7e0 },
  akm:    { name: 'AKM',    dmg: 30, rate: 0.11,  mag: 30, reload: 2.6, speed: 330, spread: 0.014, head: 2.1, auto: true,  pellets: 1, range: 180, recoil: 0.009, fov: 45, scope: 1, maxScope: 6,  tier: 2, color: 0xc0503a },
  m416:   { name: 'M416',   dmg: 22, rate: 0.09,  mag: 30, reload: 2.2, speed: 320, spread: 0.01,  head: 2.3, auto: true,  pellets: 1, range: 200, recoil: 0.004, fov: 45, scope: 1, maxScope: 8,  tier: 3, color: 0x5bd15b },
  dmr:    { name: 'Mini14', dmg: 48, rate: 0.33,  mag: 10, reload: 2.8, speed: 420, spread: 0.003, head: 2.3, auto: false, pellets: 1, range: 350, recoil: 0.012, fov: 30, scope: 3, maxScope: 8,  tier: 3, color: 0xa862e0 },
  kar98k: { name: 'Kar98k', dmg: 79, rate: 1.6,   mag: 5,  reload: 3.0, speed: 420, spread: 0.002, head: 2.5, auto: false, pellets: 1, range: 600, recoil: 0.02,  fov: 22, scope: 4, maxScope: 15, tier: 4, color: 0xf2c84b },
};
export type WeaponId = keyof typeof WEAPONS;

// ---------- scopes: pick them up like loot, they stay with you (bit = flag stored in Player.scopes) ----------
export const SCOPES = {
  scope2:  { name: '2x Scope',  mag: 2,  bit: 1,  color: 0x6ec8ff },
  scope3:  { name: '3x Scope',  mag: 3,  bit: 2,  color: 0x5fe0a8 },
  scope4:  { name: '4x Scope',  mag: 4,  bit: 4,  color: 0xffd24a },
  scope6:  { name: '6x Scope',  mag: 6,  bit: 8,  color: 0xff9a3c },
  scope8:  { name: '8x Scope',  mag: 8,  bit: 16, color: 0xff5c5c },
  scope15: { name: '15x Scope', mag: 15, bit: 32, color: 0xd070ff },
};
export type ScopeId = keyof typeof SCOPES;
export const SCOPE_IDS = Object.keys(SCOPES) as ScopeId[];
/** Vertical field of view (degrees) that gives `mag` times zoom compared with the normal 70 degree view. */
export const fovFor = (mag: number) => (2 * Math.atan(Math.tan((35 * Math.PI) / 180) / mag) * 180) / Math.PI;
/** Zoom levels this gun can use right now: its own built-in one, then every scope you own that is stronger and fits the gun. */
export function scopeList(w: WeaponId, owned: number): number[] {
  const W = WEAPONS[w], list = [W.scope];
  for (const id of SCOPE_IDS) { const s = SCOPES[id]; if ((owned & s.bit) && s.mag > W.scope && s.mag <= W.maxScope) list.push(s.mag); }
  return list;
}

export const VEHICLES = {
  jeep:  { name: 'Jeep',  hp: 450, max: 22, acc: 1.3, turn: 1.6, seats: 2 },
  buggy: { name: 'Buggy', hp: 300, max: 30, acc: 1.9, turn: 2.2, seats: 1 },
};
export type VehicleKind = keyof typeof VEHICLES;

export type LootKind = WeaponId | ScopeId | 'medkit' | 'armor' | 'helmet' | 'grenade';
export const LOOT_WEIGHTS: Record<LootKind, number> = {
  pistol: 8, shotgun: 12, smg: 16, akm: 12, m416: 11, dmr: 6, kar98k: 4, medkit: 14, armor: 8, helmet: 8, grenade: 10,
  scope2: 6, scope3: 5, scope4: 4, scope6: 3, scope8: 2, scope15: 1, // about 1 in 7 loot spawns is a scope
};
export const LOOT_NAMES: Record<string, string> = {
  medkit: 'Medkit', armor: 'Body Armor', helmet: 'Helmet', grenade: 'Frag Grenade',
  ...Object.fromEntries(SCOPE_IDS.map(id => [id, SCOPES[id].name])),
};

export const ZONE = [
  { wait: 60, shrink: 60, r: 230, dps: 1 }, { wait: 45, shrink: 45, r: 140, dps: 2 },
  { wait: 35, shrink: 40, r: 80, dps: 4 },  { wait: 25, shrink: 30, r: 40, dps: 7 },
  { wait: 20, shrink: 25, r: 15, dps: 12 }, { wait: 10, shrink: 20, r: 0, dps: 18 },
];

// ---------- terrain: rolling island + mountain ranges ----------
// [x, z, radius, height]
export const peaks: [number, number, number, number][] = [
  [-200, -170, 95, 60], [210, -190, 100, 68], [-230, 120, 80, 52],
  [120, 230, 90, 62], [10, -255, 65, 40], [255, 70, 75, 46],
];
export function heightAt(x: number, z: number) {
  const edge = Math.max(0, (Math.hypot(x, z) - 300) / 60);
  let h = Math.sin(x * 0.035) * Math.cos(z * 0.03) * 5 + Math.sin((x + z) * 0.012) * 4 + 5 - edge * edge * 14;
  for (const [px, pz, pr, ph] of peaks) {
    const d = Math.hypot(x - px, z - pz);
    if (d >= pr) continue;
    const t = 1 - d / pr, s = t * t * (3 - 2 * t);
    const ridge = 1 - Math.abs(Math.sin(x * 0.09 + z * 0.05) * Math.cos(z * 0.08 - x * 0.03));
    h += s * ph * (0.8 + 0.35 * ridge) + s * Math.sin(x * 0.21 + z * 0.17) * 2.2;
  }
  return h;
}

let seed = 1337;
const rnd = (a: number, b: number) => { seed = (seed * 16807) % 2147483647; return a + (seed / 2147483647) * (b - a); };

// ---------- towns, roads, houses ----------
export const towns: [number, number, number][] = [ // x, z, houses
  [0, 0, 8], [110, 90, 6], [-120, 70, 6], [-90, -110, 6], [120, -90, 6],
  [200, -10, 5], [-200, -20, 5], [-30, 190, 5], [40, -180, 5], [-170, 200, 5],
];
export const roads: [number, number][] = [[0, 1], [0, 2], [0, 3], [0, 4], [1, 5], [4, 5], [2, 6], [3, 6], [1, 7], [2, 9], [3, 8], [4, 8], [7, 9], [0, 7]];
const segDist = (px: number, pz: number, ax: number, az: number, bx: number, bz: number) => {
  const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
};
export const isRoad = (x: number, z: number) => roads.some(([a, b]) => segDist(x, z, towns[a][0], towns[a][1], towns[b][0], towns[b][1]) < 3.5);

export type Box = { x: number; z: number; w: number; d: number; y: number; h: number; b: number };
export type Building = { x: number; z: number; y: number; w: number; d: number };
export const buildings: Building[] = [];
export const walls: Box[] = [];
export const covers: { x: number; z: number; r: number; rock: boolean }[] = [];

for (const [cx, cz, n] of towns) {
  let placed = 0, tries = 0;
  while (placed < n && tries++ < 120) {
    const x = cx + rnd(-36, 36), z = cz + rnd(-36, 36), w = Math.round(rnd(10, 17)), d = Math.round(rnd(8, 13)), h = heightAt(x, z);
    if (h < 2 || Math.abs(heightAt(x + 8, z) - h) > 3 || Math.abs(heightAt(x, z + 8) - h) > 3) continue;
    if (buildings.some(b => Math.hypot(b.x - x, b.z - z) < 22)) continue;
    buildings.push({ x, z, y: h - 1.5, w, d }); placed++;
  }
}
buildings.forEach((b, bi) => {
  const add = (dx: number, dz: number, w: number, d: number, h = 4.7, up = 0) => walls.push({ x: b.x + dx, z: b.z + dz, w, d, y: b.y + up, h, b: bi });
  const seg = (b.w - 3) / 2, sc = 1.5 + seg / 2, sd = (b.d - 4) / 2, sdc = 2 + sd / 2;
  add(0, -b.d / 2, b.w, 0.4);                              // back wall
  add(-b.w / 2, 0, 0.4, b.d);                              // left wall
  add(-sc, b.d / 2, seg, 0.4); add(sc, b.d / 2, seg, 0.4); // front, with a door gap
  add(b.w / 2, -sdc, 0.4, sd); add(b.w / 2, sdc, 0.4, sd); // right side around the window
  add(b.w / 2, 0, 0.4, 4, 2.4); add(b.w / 2, 0, 0.4, 4, 1, 3.7);
  if (b.w >= 14) add(b.w * 0.1, -b.d / 2 + b.d * 0.3, 0.3, b.d * 0.6); // inner room divider
});
for (let i = 0; i < 1300; i++) {
  const x = rnd(-330, 330), z = rnd(-330, 330), h = heightAt(x, z), hi = h > 26, rock = hi ? rnd(0, 1) < 0.85 : i % 4 === 0;
  if (h < 1.2 || (!rock && h > 40) || isRoad(x, z) || buildings.some(b => Math.hypot(x - b.x, z - b.z) < 14)) continue;
  covers.push({ x, z, r: rock ? (hi ? rnd(1.6, 3.2) : 1.4) : 0.5, rock });
}

// ---------- spatial grid so collisions stay fast on the big map ----------
const CELL = 16, K = (cx: number, cz: number) => (cx + 80) * 200 + (cz + 80);
const NONE: any[] = [];
function put<T>(g: Map<number, T[]>, o: T, x0: number, x1: number, z0: number, z1: number) {
  for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) {
    const k = K(cx, cz); let a = g.get(k); if (!a) g.set(k, (a = [])); a.push(o);
  }
}
const wg = new Map<number, Box[]>(), cg = new Map<number, typeof covers>();
walls.forEach(w => put(wg, w, w.x - w.w / 2 - 2, w.x + w.w / 2 + 2, w.z - w.d / 2 - 2, w.z + w.d / 2 + 2));
covers.forEach(c => put(cg, c, c.x - c.r - 2, c.x + c.r + 2, c.z - c.r - 2, c.z + c.r + 2));
const at = <T>(g: Map<number, T[]>, x: number, z: number): T[] => g.get(K(Math.floor(x / CELL), Math.floor(z / CELL))) ?? NONE;

// ---------- movement ----------
export type Body = { x: number; y: number; z: number; vy: number };
export type Input = { seq: number; dt: number; mx: number; mz: number; yaw: number; sprint: boolean; jump: boolean; stance: number };
/** r = body radius; climb = max ground rise allowed for this move (stops walking up cliffs) */
export function blocked(x: number, z: number, y: number, r = 0.4, climb = Infinity) {
  const g = heightAt(x, z);
  if (g < 0 || g - y > climb) return true;
  for (const w of at(wg, x, z)) if (Math.abs(x - w.x) < w.w / 2 + r && Math.abs(z - w.z) < w.d / 2 + r && y + 1.6 > w.y && y + 0.3 < w.y + w.h) return true;
  return at(cg, x, z).some(c => Math.hypot(x - c.x, z - c.z) < c.r + r - 0.1);
}
export function step(p: Body, i: Input) {
  const alt0 = p.y - heightAt(p.x, p.z), fly = alt0 > 6; // high above ground = skydiving / parachute
  const speed = fly ? (alt0 > 45 ? 16 : 9) : i.stance === 2 ? 1.2 : i.stance === 1 ? 2.5 : i.sprint ? 7.5 : 4.5;
  const len = Math.max(1, Math.hypot(i.mx, i.mz)), s = Math.sin(i.yaw), c = Math.cos(i.yaw), k = (speed * i.dt) / len;
  const dx = (s * i.mz - c * i.mx) * k, dz = (c * i.mz + s * i.mx) * k, nx = p.x + dx, nz = p.z + dz;
  if (!blocked(nx, p.z, p.y, 0.4, Math.abs(dx) * 1.5)) p.x = nx;
  if (!blocked(p.x, nz, p.y, 0.4, Math.abs(dz) * 1.5)) p.z = nz;
  const ground = heightAt(p.x, p.z);
  if (i.jump && i.stance === 0 && p.y <= ground + 0.05) p.vy = 6;
  p.vy -= 18 * i.dt;
  if (p.y - ground > 6) p.vy = Math.max(p.vy, p.y - ground > 45 ? -40 : -7); // freefall, then parachute opens at 45 m
  p.y += p.vy * i.dt;
  if (p.y <= ground || (p.vy <= 0 && p.y - ground < 0.4)) { p.y = ground; p.vy = 0; }
}
export const EYE = [1.6, 1.05, 0.35];
export const solidAt = (x: number, y: number, z: number) =>
  y < heightAt(x, z) || at(wg, x, z).some(w => Math.abs(x - w.x) < w.w / 2 && Math.abs(z - w.z) < w.d / 2 && y > w.y && y < w.y + w.h) ||
  at(cg, x, z).some(c => Math.hypot(x - c.x, z - c.z) < c.r && y < heightAt(c.x, c.z) + (c.rock ? c.r * 0.9 : 4));

/** Where a bullet hit: kind (0 ground · 1 wall · 2 tree · 3 rock), point on the surface and its outward normal. Used for bullet marks. */
export function surfaceAt(x: number, y: number, z: number) {
  for (const w of at(wg, x, z)) {
    if (Math.abs(x - w.x) < w.w / 2 && Math.abs(z - w.z) < w.d / 2 && y > w.y && y < w.y + w.h) {
      const cy = w.y + w.h / 2, ex = Math.abs(x - w.x) / (w.w / 2), ez = Math.abs(z - w.z) / (w.d / 2), ey = Math.abs(y - cy) / (w.h / 2);
      if (ey > ex && ey > ez) { const s = y > cy ? 1 : -1; return { k: 1, x, y: cy + s * w.h / 2, z, nx: 0, ny: s, nz: 0 }; }
      if (ez >= ex) { const s = z > w.z ? 1 : -1; return { k: 1, x, y, z: w.z + s * w.d / 2, nx: 0, ny: 0, nz: s }; }
      const s = x > w.x ? 1 : -1; return { k: 1, x: w.x + s * w.w / 2, y, z, nx: s, ny: 0, nz: 0 };
    }
  }
  for (const c of at(cg, x, z)) {
    const g = heightAt(c.x, c.z), dx = x - c.x, dz = z - c.z, d = Math.hypot(dx, dz);
    if (d < c.r && y < g + (c.rock ? c.r * 0.9 : 4)) {
      if (!c.rock) { const nx = d > 0.01 ? dx / d : 1, nz = d > 0.01 ? dz / d : 0; return { k: 2, x: c.x + nx * 0.3, y, z: c.z + nz * 0.3, nx, ny: 0, nz }; }
      const cy = g + c.r * 0.3, l = Math.hypot(dx, y - cy, dz) || 1, nx = dx / l, ny = (y - cy) / l, nz = dz / l;
      return { k: 3, x: c.x + nx * c.r * 1.15, y: cy + ny * c.r * 0.72, z: c.z + nz * c.r * 1.15, nx, ny, nz };
    }
  }
  const h = heightAt(x, z), gx = (heightAt(x + 1, z) - heightAt(x - 1, z)) / 2, gz = (heightAt(x, z + 1) - heightAt(x, z - 1)) / 2, l = Math.hypot(gx, 1, gz);
  return { k: 0, x, y: h + 0.06, z, nx: -gx / l, ny: 1 / l, nz: -gz / l };
}
