// Code shared by client and server: map, weapons, movement.
export const HALF = 200, SLOTS = 16;
export const WEAPONS = {
  m416: { name: 'M416', dmg: 22, rate: 0.09, mag: 30, reload: 2.2, speed: 320, spread: 0.01, head: 2.3 },
  kar98k: { name: 'Kar98k', dmg: 79, rate: 1.6, mag: 5, reload: 3, speed: 420, spread: 0.002, head: 2.5 },
};
export type WeaponId = keyof typeof WEAPONS;
export const ZONE = [
  { wait: 45, shrink: 40, r: 110, dps: 1 }, { wait: 30, shrink: 30, r: 60, dps: 3 },
  { wait: 20, shrink: 25, r: 25, dps: 6 }, { wait: 15, shrink: 20, r: 8, dps: 10 },
  { wait: 10, shrink: 15, r: 0, dps: 15 },
];
export function heightAt(x: number, z: number) {
  const edge = Math.max(0, (Math.hypot(x, z) - 150) / 40);
  return Math.sin(x * 0.035) * Math.cos(z * 0.03) * 5 + Math.sin((x + z) * 0.012) * 4 + 5 - edge * edge * 14;
}
let seed = 1337;
const rnd = (a: number, b: number) => { seed = (seed * 16807) % 2147483647; return a + (seed / 2147483647) * (b - a); };
export type Box = { x: number; z: number; w: number; d: number; y: number; h: number };
export const walls: Box[] = [];
export const covers: { x: number; z: number; r: number; rock: boolean }[] = [];
const compounds = [[0, 0], [70, 60], [-80, 50], [-60, -75], [80, -60]];
for (const [cx, cz] of compounds) for (const [ox, oz] of [[-10, -8], [10, 8]]) {
  const x = cx + ox, z = cz + oz, y = heightAt(x, z) - 1.5;
  const add = (dx: number, dz: number, w: number, d: number, h = 4.7, up = 0) => walls.push({ x: x + dx, z: z + dz, w, d, y: y + up, h });
  add(0, -4, 10, 0.4);                              // back wall
  add(-5, 0, 0.4, 8);                               // left wall
  add(-3.25, 4, 3.5, 0.4); add(3.25, 4, 3.5, 0.4);  // front, with a door gap
  add(5, -3, 0.4, 2); add(5, 3, 0.4, 2);            // right side around the window
  add(5, 0, 0.4, 4, 2.4); add(5, 0, 0.4, 4, 1, 3.7);
}
for (let i = 0; i < 260; i++) {
  const x = rnd(-165, 165), z = rnd(-165, 165), rock = i % 4 === 0;
  if (heightAt(x, z) > 1 && !compounds.some(([a, b]) => Math.hypot(x - a, z - b) < 28)) covers.push({ x, z, r: rock ? 1.4 : 0.5, rock });
}
export type Body = { x: number; y: number; z: number; vy: number };
export type Input = { seq: number; dt: number; mx: number; mz: number; yaw: number; sprint: boolean; jump: boolean; stance: number };
function blocked(x: number, z: number, y: number) {
  if (heightAt(x, z) < 0) return true;
  for (const w of walls) if (Math.abs(x - w.x) < w.w / 2 + 0.4 && Math.abs(z - w.z) < w.d / 2 + 0.4 && y + 1.6 > w.y && y + 0.3 < w.y + w.h) return true;
  return covers.some(c => Math.hypot(x - c.x, z - c.z) < c.r + 0.3);
}
export function step(p: Body, i: Input) {
  const speed = i.stance === 2 ? 1.2 : i.stance === 1 ? 2.5 : i.sprint ? 7.5 : 4.5;
  const len = Math.max(1, Math.hypot(i.mx, i.mz)), s = Math.sin(i.yaw), c = Math.cos(i.yaw), k = (speed * i.dt) / len;
  const nx = p.x + (s * i.mz - c * i.mx) * k, nz = p.z + (c * i.mz + s * i.mx) * k;
  if (!blocked(nx, p.z, p.y)) p.x = nx;
  if (!blocked(p.x, nz, p.y)) p.z = nz;
  const ground = heightAt(p.x, p.z);
  if (i.jump && i.stance === 0 && p.y <= ground + 0.05) p.vy = 6;
  p.vy -= 18 * i.dt; p.y += p.vy * i.dt;
  if (p.y <= ground || (p.vy <= 0 && p.y - ground < 0.4)) { p.y = ground; p.vy = 0; }
}
export const EYE = [1.6, 1.05, 0.35];
export const solidAt = (x: number, y: number, z: number) =>
  y < heightAt(x, z) || walls.some(w => Math.abs(x - w.x) < w.w / 2 && Math.abs(z - w.z) < w.d / 2 && y > w.y && y < w.y + w.h) ||
  covers.some(c => Math.hypot(x - c.x, z - c.z) < c.r && y < heightAt(c.x, c.z) + (c.rock ? 1.3 : 4));
